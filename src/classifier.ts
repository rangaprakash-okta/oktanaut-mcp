import Anthropic from '@anthropic-ai/sdk';
import { z } from 'zod';
import type { DB } from './db';
import { modelFor, estimateCost, logUsage } from './llm';
import { COMPONENT_CACHE_TTL_MS, errorMessage } from './config';
import type { OktanautConfig } from './config';
import { log } from './log';
import { OktanautError, describeError } from './errors';

// Lazy client — created on first use after ensureApiKey() has run
let _client: Anthropic | null = null;
function getClient(): Anthropic {
  if (!_client) _client = new Anthropic({ baseURL: process.env.ANTHROPIC_BASE_URL });
  return _client;
}

// Cache component names — avoids full table scan on every query
let componentNamesCache: { names: string[]; cachedAt: number } | null = null;

export function getCachedComponentNames(db: DB): string[] {
  const now = Date.now();
  if (componentNamesCache && (now - componentNamesCache.cachedAt) < COMPONENT_CACHE_TTL_MS) {
    return componentNamesCache.names;
  }
  const names = db.getComponentNames();
  componentNamesCache = { names, cachedAt: now };
  return names;
}

/** Reset the component name cache — for test isolation only */
export function _resetComponentCache(): void {
  componentNamesCache = null;
}

export interface ClassifierResult {
  components: string[];
  intent: 'debug' | 'implement' | 'select' | 'compare' | 'browse';
  confidence: number;
}

export function shouldRunClassifier(question: string, knownComponents: string[]): boolean {
  // Only run if there's actual component signal — don't pay LLM cost for generic questions
  const questionLower = question.toLowerCase();
  return knownComponents.some(c => {
    const componentLower = c.toLowerCase();
    if (questionLower.includes(componentLower)) return true;
    const componentWords = componentLower.split(/[-_]/);
    return componentWords.some(word => word.length > 3 && questionLower.includes(word));
  });
}

export interface MockAnthropicClient {
  messages: {
    create: (params: Parameters<typeof Anthropic.prototype.messages.create>[0]) => Promise<unknown>;
  };
}

const CLASSIFIER_RESPONSE_SCHEMA = z.object({
  usage: z.object({
    input_tokens: z.number().int().nonnegative(),
    output_tokens: z.number().int().nonnegative(),
  }).passthrough(),
  content: z.array(z.object({
    type: z.string(),
    input: z.unknown().optional(),
  }).passthrough()),
}).passthrough();

const CLASSIFIER_TOOL_INPUT_SCHEMA = z.object({
  components: z.array(z.string()),
  intent: z.enum(['debug', 'implement', 'select', 'compare', 'browse']),
  confidence: z.number().min(0).max(1),
}).passthrough();

function classifyClassifierFailure(err: unknown): OktanautError {
  const errMsg = errorMessage(err);

  if (errMsg === 'classifier timeout') {
    return new OktanautError(
      'UPSTREAM_TIMEOUT',
      'Classifier timed out',
      {
        publicMessage: 'Classifier timed out.',
        verdict: 'TIMEOUT',
        cause: err,
      },
    );
  }

  return new OktanautError(
    'UPSTREAM_FAILURE',
    `Classifier request failed: ${errMsg}`,
    {
      publicMessage: 'Classifier unavailable.',
      cause: err,
    },
  );
}

export async function classifyQuestion(
  question: string,
  db: DB,
  timeoutMs: number = 5000,
  config: OktanautConfig,
  _client?: MockAnthropicClient
): Promise<ClassifierResult | null> {
  const allComponents = getCachedComponentNames(db);

  if (!shouldRunClassifier(question, allComponents)) {
    return null;
  }

  // Fuzzy match top 20 components most likely relevant to this question
  const questionLower = question.toLowerCase();
  const topComponents = allComponents
    .filter(c => questionLower.includes(c.toLowerCase().split('-')[0]) || questionLower.includes(c.toLowerCase()))
    .slice(0, 20);

  if (topComponents.length === 0) {
    return null;  // no component signal — classifier can't help here
  }

  const anthropic = _client ?? getClient();
  const model = modelFor(config, 'classify');
  const classifyPromise = anthropic.messages.create({
    model,
    temperature: 0,
    max_tokens: 200,
    tools: [{
      name: 'classify_question',
      description: 'Classify a developer question about Okta SDKs',
      input_schema: {
        type: 'object' as const,
        properties: {
          components: {
            type: 'array',
            items: { type: 'string' },
            description: 'SDK/component names from the provided list that this question is about. Empty array if none clearly match.',
          },
          intent: {
            type: 'string',
            enum: ['debug', 'implement', 'select', 'compare', 'browse'],
            description: 'debug=troubleshooting error/unexpected behavior, implement=building a feature, select=choosing between options, compare=comparing approaches, browse=exploring docs',
          },
          confidence: {
            type: 'number',
            minimum: 0,
            maximum: 1,
            description: 'How confident you are in the component identification (0.0=uncertain, 1.0=very certain)',
          },
        },
        required: ['components', 'intent', 'confidence'],
      },
    }],
    tool_choice: { type: 'tool' as const, name: 'classify_question' },
    messages: [{
      role: 'user',
      content: `Classify this developer question about Okta SDKs.

<user_question>
${question.replace(/[\r\n]/g, ' ').slice(0, 500)}
</user_question>

Available SDK components (ONLY use names from this list):
${topComponents.join(', ')}

Return which component(s) this question is about (empty array if unclear), the intent type, and your confidence.`,
    }],
  });

  classifyPromise.catch(() => {});

  try {
    const response = await Promise.race([
      classifyPromise,
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('classifier timeout')), timeoutMs)),
    ]);

    const parsedResponse = CLASSIFIER_RESPONSE_SCHEMA.safeParse(response);
    if (!parsedResponse.success) {
      log.warn(
        'Classifier returned invalid response envelope',
        describeError(new OktanautError('INVALID_UPSTREAM_RESPONSE', 'Classifier response envelope was invalid', {
          details: {
            issues: parsedResponse.error.issues.map((issue) => ({
              path: issue.path.join('.'),
              message: issue.message,
            })),
          },
        })),
      );
      return null;
    }

    const typedResponse = parsedResponse.data;
    logUsage(db, 'classify', model, typedResponse.usage.input_tokens, typedResponse.usage.output_tokens,
      estimateCost(typedResponse.usage.input_tokens, typedResponse.usage.output_tokens, model));

    const toolUse = typedResponse.content.find((b) => b.type === 'tool_use');
    if (!toolUse || toolUse.type !== 'tool_use') return null;

    const parsedToolInput = CLASSIFIER_TOOL_INPUT_SCHEMA.safeParse(toolUse.input);
    if (!parsedToolInput.success) {
      log.warn(
        'Classifier returned invalid tool payload',
        describeError(new OktanautError('INVALID_UPSTREAM_RESPONSE', 'Classifier tool payload was invalid', {
          details: {
            issues: parsedToolInput.error.issues.map((issue) => ({
              path: issue.path.join('.'),
              message: issue.message,
            })),
          },
        })),
      );
      return null;
    }

    const result = parsedToolInput.data;

    // Validate: only return components that are actually in our known list
    const validComponents = result.components.filter(c =>
      allComponents.some(known => known.toLowerCase() === c.toLowerCase())
    );

    return {
      components: validComponents,
      intent: result.intent as ClassifierResult['intent'],
      confidence: result.confidence,
    };
  } catch (err: unknown) {
    const classifierError = classifyClassifierFailure(err);
    if (classifierError.code !== 'UPSTREAM_TIMEOUT') {
      log.warn('Classifier error (graceful fallback)', describeError(classifierError));
    }
    return null;
  }
}
