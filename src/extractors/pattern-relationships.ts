import Anthropic from '@anthropic-ai/sdk';
import { type DB, VALID_RELATIONSHIP_TYPES } from '../db';
import { modelFor, estimateCost, logUsage } from '../llm';
import type { OktanautConfig } from '../config';
import { loadConfig, errorMessage } from '../config';
import { log } from '../log';

// Lazy client — created on first use after ensureApiKey() has run
let _lazyClient: Anthropic | null = null;
function getClient(): Anthropic {
  if (!_lazyClient) _lazyClient = new Anthropic({ baseURL: process.env.ANTHROPIC_BASE_URL });
  return _lazyClient;
}

export async function extractEdgesFromPatternMarkdown(
  markdown: string,
  url: string,
  db: DB,
  config?: OktanautConfig
): Promise<{ edgesExtracted: number }> {
  if (!markdown || markdown.trim().length < 200) {
    return { edgesExtracted: 0 };
  }

  // LLM extraction only on concept and reference pages — these contain cross-SDK
  // relationship statements ("X requires Y", "A replaces B"). Guide pages are
  // procedural how-to content; they're FTS-indexed by the crawler but don't warrant
  // LLM edge extraction (~$5.62 saved on a full developer.okta.com crawl).
  const isPatternPage = url.includes('/docs/concepts/') ||
    url.includes('/docs/reference/');
  if (!isPatternPage) {
    return { edgesExtracted: 0 };
  }

  try {
    const activeConfig = config ?? loadConfig();
    const model = modelFor(activeConfig, 'extract-patterns');
    const response = await getClient().messages.create({
      model,
      temperature: 0,
      max_tokens: 400,  // concept pages yield ≤3 edges; 400 tokens is sufficient
      tools: [{
        name: 'extract_pattern_edges',
        description: 'Extract architectural pattern relationships from documentation',
        input_schema: {
          type: 'object' as const,
          properties: {
            edges: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  from_pattern: { type: 'string' },
                  to_pattern: { type: 'string' },
                  relationship: {
                    type: 'string',
                    enum: ['RECOMMENDED_FOR', 'PREFERRED_OVER', 'REQUIRES', 'INCOMPATIBLE_WITH', 'REPLACED_BY', 'SUPPORTED_IN']
                  },
                  confidence: { type: 'number', minimum: 0, maximum: 1 },
                  evidence: { type: 'string' },
                },
                required: ['from_pattern', 'to_pattern', 'relationship', 'confidence', 'evidence'],
              },
            },
          },
          required: ['edges'],
        },
      }],
      tool_choice: { type: 'tool' as const, name: 'extract_pattern_edges' },
      messages: [{
        role: 'user',
        content: `Extract architectural pattern relationships from this Okta documentation page.

URL: ${url}
Content (first 3000 chars):
${markdown.substring(0, 3000)}

Only extract relationships explicitly stated. Confidence >= 0.7 only.
Use SUPPORTED_IN when a page declares its scope (e.g., "used for X, Y, Z") — the from_pattern is the feature/language documented on the page, and each to_pattern is a context where it is supported.`,
      }],
    });

    const toolUse = response.content.find(b => b.type === 'tool_use');
    if (!toolUse || toolUse.type !== 'tool_use') return { edgesExtracted: 0 };

    const result = toolUse.input as { edges: Array<{ from_pattern: string; to_pattern: string; relationship: string; confidence: number; evidence: string }> };
    const edges = result.edges.filter(e => {
      if (!VALID_RELATIONSHIP_TYPES.has(e.relationship)) {
        log.warn(`Rejected LLM pattern edge with unknown relationship type: "${e.relationship}" (${e.from_pattern}→${e.to_pattern})`);
        return false;
      }
      return e.confidence >= 0.7;
    });

    logUsage(db, 'extract-patterns', model, response.usage.input_tokens, response.usage.output_tokens,
      estimateCost(response.usage.input_tokens, response.usage.output_tokens, model));

    // Retract stale web-extracted edges for this URL before inserting new ones.
    // Without this, relationships that disappear from the page survive indefinitely.
    db.deleteEdgesBySourceUrl('web-extracted', url);

    for (const edge of edges) {
      // Upsert pattern nodes
      const fromId = `pattern:${edge.from_pattern.toLowerCase().replace(/\s+/g, '-')}`;
      const toId = `pattern:${edge.to_pattern.toLowerCase().replace(/\s+/g, '-')}`;

      db.upsertNode({
        id: fromId,
        type: 'auth_pattern',
        name: edge.from_pattern,
        source: 'web-extracted',
        url,
        indexed_at: new Date().toISOString()
      });
      db.upsertNode({
        id: toId,
        type: 'auth_pattern',
        name: edge.to_pattern,
        source: 'web-extracted',
        url,
        indexed_at: new Date().toISOString()
      });

      db.upsertEdge({
        from_id: fromId,
        to_id: toId,
        relationship: edge.relationship as import('../db').RelationshipType,
        confidence: edge.confidence,
        source: 'web-extracted',
        metadata: { statement: edge.evidence, detected_in: 'web-doc', url },
        detected_at: new Date().toISOString(),
      });
    }

    return { edgesExtracted: edges.length };
  } catch (err: unknown) {
    log.warn('Pattern edge extraction failed', `${url}: ${errorMessage(err)}`);
    return { edgesExtracted: 0 };
  }
}
