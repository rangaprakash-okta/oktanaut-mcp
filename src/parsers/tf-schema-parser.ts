import { readdirSync, readFileSync, existsSync } from 'fs';
import { join } from 'path';
import type { DB } from '../db';
import { log } from '../log';
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import type { List } from 'mdast';

export interface TfSchemaParserResult {
  fieldsAdded: number;
  edgesAdded: number;
}

/**
 * Extract the text content of an mdast node (recursively).
 */
function nodeText(node: unknown): string {
  if (!node || typeof node !== 'object') return '';
  const n = node as Record<string, unknown>;
  if ((n.type === 'text' || n.type === 'inlineCode') && typeof n.value === 'string') return n.value;
  if (Array.isArray(n.children)) return n.children.map(nodeText).join('');
  return '';
}

/**
 * Parse Terraform provider doc files for nested schema sections and top-level fields.
 * Creates tf_field nodes with DOCUMENTED_BY edges to their doc file.
 *
 * Uses remark AST for heading/section parsing and regex for inline field extraction.
 */
export async function parseTerraformSchemas(
  db: DB,
  samplesDir: string
): Promise<TfSchemaParserResult> {
  let fieldsAdded = 0;
  let edgesAdded = 0;
  const tfProviderDir = join(samplesDir, 'terraform-provider-okta');

  if (!existsSync(tfProviderDir)) {
    return { fieldsAdded: 0, edgesAdded: 0 };
  }

  const docSubdirs = ['docs/resources', 'docs/data-sources'];

  // Snapshot existing tf_field node IDs for retraction after the parse
  const existingTfFields = new Set(
    db.queryAll<{ id: string }>(`SELECT id FROM nodes WHERE id LIKE ?`, [`tf_field:terraform-provider-okta:%`])
      .map(r => r.id)
  );
  const seenTfFields = new Set<string>();

  // Parser-owns-cleanup: clear tf_field chunks before re-inserting
  db.clearChunksByPrefix(`tf_field:terraform-provider-okta:`);

  for (const docSubdir of docSubdirs) {
    const docsPath = join(tfProviderDir, docSubdir);
    if (!existsSync(docsPath)) continue;

    let docFiles: string[];
    try {
      docFiles = readdirSync(docsPath).filter(f => f.endsWith('.md'));
    } catch {
      continue;
    }

    for (const docFile of docFiles) {
      const resourceName = 'okta_' + docFile.replace('.md', '');
      const docNodeId = `file:terraform-provider-okta/${docSubdir}/${docFile}`;
      const fullPath = join(docsPath, docFile);

      let content: string;
      try {
        content = readFileSync(fullPath, 'utf-8');
      } catch {
        continue;
      }

      // Parse markdown into AST
      const tree = unified().use(remarkParse).parse(content);

      // Collect all top-level children for sequential processing
      const children = tree.children;
      let currentBlock: string | null = null;
      let inTopLevel: 'required' | 'optional' | null = null;

      for (let i = 0; i < children.length; i++) {
        const node = children[i];

        // Process headings
        if (node.type === 'heading' && node.depth === 3) {
          const headingText = nodeText(node);

          // Detect nested schema headers: ### Nested Schema for `block_name`
          const nestedMatch = headingText.match(/Nested Schema for\s+`?(\w+)`?/);
          if (nestedMatch) {
            currentBlock = nestedMatch[1];
            inTopLevel = null;
            continue;
          }

          // Detect top-level Required/Optional sections
          const topLevelMatch = headingText.match(/^(Required|Optional)$/i);
          if (topLevelMatch) {
            currentBlock = null;
            inTopLevel = topLevelMatch[1].toLowerCase() as 'required' | 'optional';
            continue;
          }

          // Other H3 heading — reset context
          currentBlock = null;
          inTopLevel = null;
          continue;
        }

        // H2 resets context too
        if (node.type === 'heading' && node.depth === 2) {
          currentBlock = null;
          inTopLevel = null;
          continue;
        }

        // Process list items under current heading context
        if (node.type === 'list' && (currentBlock || inTopLevel)) {
          for (const item of (node as List).children) {
            if (item.type !== 'listItem') continue;

            // Extract field name from AST: first child paragraph should start with inlineCode
            const para = item.children?.[0];
            if (!para || para.type !== 'paragraph') continue;
            const paraWithChildren = para as { children?: unknown[] };
            const firstChild = paraWithChildren.children?.[0];
            if (!firstChild || typeof firstChild !== 'object' || !('type' in firstChild) || firstChild.type !== 'inlineCode') continue;

            const fieldNameNode = firstChild as { value?: string };
            const fieldName = fieldNameNode.value;
            if (!fieldName || typeof fieldName !== 'string' || !/^[\w-]+$/.test(fieldName)) continue;

            // Get the remaining text after the inlineCode to extract the type
            const restText = paraWithChildren.children?.slice(1).map(nodeText).join('') ?? '';
            const typeMatch = restText.match(/^\s*\(([^)]+)\)/);
            if (!typeMatch) continue;

            const typeInfo = typeMatch[1];

            const required = /required/i.test(typeInfo) || inTopLevel === 'required';
            const fieldType = typeInfo.replace(/,?\s*(Required|Optional)/i, '').trim();

            if (currentBlock) {
              const fieldNodeId = `tf_field:terraform-provider-okta:${resourceName}:${currentBlock}.${fieldName}`;

              db.upsertNode({
                id: fieldNodeId,
                type: 'tf_field',
                name: `${resourceName}.${currentBlock}.${fieldName}`,
                source: 'terraform',
                metadata: { resource: resourceName, parent_block: currentBlock, field_name: fieldName, type: fieldType, required },
                indexed_at: new Date().toISOString(),
              });
              fieldsAdded++;
              seenTfFields.add(fieldNodeId);

              db.upsertEdge({
                from_id: fieldNodeId,
                to_id: docNodeId,
                relationship: 'DOCUMENTED_BY',
                confidence: 1.0,
                source: 'terraform',
                metadata: { resource: resourceName, block: currentBlock, field: fieldName },
                detected_at: new Date().toISOString(),
              });
              edgesAdded++;

              db.insertChunk(fieldNodeId, `${resourceName} ${currentBlock} ${fieldName} ${fieldType} terraform`);
            } else if (inTopLevel) {
              const fieldNodeId = `tf_field:terraform-provider-okta:${resourceName}:${fieldName}`;

              db.upsertNode({
                id: fieldNodeId,
                type: 'tf_field',
                name: `${resourceName}.${fieldName}`,
                source: 'terraform',
                metadata: { resource: resourceName, field_name: fieldName, type: fieldType, required },
                indexed_at: new Date().toISOString(),
              });
              fieldsAdded++;
              seenTfFields.add(fieldNodeId);

              db.upsertEdge({
                from_id: fieldNodeId,
                to_id: docNodeId,
                relationship: 'DOCUMENTED_BY',
                confidence: 1.0,
                source: 'terraform',
                metadata: { resource: resourceName, field: fieldName },
                detected_at: new Date().toISOString(),
              });
              edgesAdded++;

              db.insertChunk(fieldNodeId, `${resourceName} ${fieldName} ${fieldType} terraform`);
            }
          }
        }
      }
    }
  }

  // Cascade-delete tf_field nodes that disappeared from docs (removed fields)
  const orphaned = [...existingTfFields].filter(id => !seenTfFields.has(id));
  if (orphaned.length > 0) db.deleteNodesCascadeBatch(orphaned);

  if (fieldsAdded > 0) log.info(`Parsed ${fieldsAdded} Terraform schema fields, ${edgesAdded} DOCUMENTED_BY edges`);
  return { fieldsAdded, edgesAdded };
}
