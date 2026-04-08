import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'fs';
import { join } from 'path';
import { GUIDE_RESOURCE_TEXT } from '../src/mcp-contract';
import {
  buildOktaAnswerContractText,
  buildStopHookPrompt,
  CONTEXTUAL_OKTA_SKILL_RESOURCES,
  CRITICAL_OKTA_SKILL_RESOURCES,
  OKTA_ANSWER_CLOSING_INVITE,
  OKTA_ANSWER_CONTRACT_URI,
  OKTA_ANSWER_FORMAT_RULES,
  OKTA_ANSWER_INTERNAL_TERMS,
  OKTA_ANSWER_PRODUCT_GOALS,
  OKTA_ANSWER_REQUIRED_SECTIONS,
} from '../src/okta-answer-contract';
import { generateClaudeMdContent } from '../src/skills-loader';

const PROJECT_ROOT = join(import.meta.dir, '..');

function readProjectFile(relativePath: string): string {
  return readFileSync(join(PROJECT_ROOT, relativePath), 'utf-8');
}

describe('Okta answer contract parity', () => {
  test('canonical contract encodes product goals, sections, rules, and resource inventories', () => {
    const text = buildOktaAnswerContractText();

    for (const goal of OKTA_ANSWER_PRODUCT_GOALS) {
      expect(text).toContain(goal.name);
      expect(text).toContain(goal.outcome);
    }

    for (const section of OKTA_ANSWER_REQUIRED_SECTIONS) {
      expect(text).toContain(section.label);
      expect(text).toContain(section.rule);
    }

    for (const rule of OKTA_ANSWER_FORMAT_RULES) {
      expect(text).toContain(rule);
    }

    for (const resource of CRITICAL_OKTA_SKILL_RESOURCES) {
      expect(text).toContain(resource.uri);
    }

    for (const resource of CONTEXTUAL_OKTA_SKILL_RESOURCES) {
      expect(text).toContain(resource.uri);
    }

    expect(text).toContain(OKTA_ANSWER_CLOSING_INVITE);
  });

  test('stop hook prompt enforces the same product contract', () => {
    const prompt = buildStopHookPrompt();

    expect(prompt).toContain(OKTA_ANSWER_CONTRACT_URI);

    for (const goal of OKTA_ANSWER_PRODUCT_GOALS) {
      expect(prompt).toContain(goal.name.toLowerCase());
    }

    expect(prompt).toContain('What to Do');
    expect(prompt).toContain('Known Gaps');
    expect(prompt).toContain('metadata footer below ---');
    expect(prompt).toContain('cite-my-reasons');

    for (const term of OKTA_ANSWER_INTERNAL_TERMS) {
      expect(prompt).toContain(term);
    }
  });

  test('host entrypoints all route through the canonical contract', () => {
    const claudeMd = generateClaudeMdContent('test-version', '<!-- oktanaut:test ');
    const filesThatMustPointAtTheContract = [
      'CLAUDE.md',
      'agents/oktana.md',
      'hosts/claude/skills/routing.md',
      'hosts/claude/skills/error-handling.md',
      'scripts/hooks/okta-context-inject.sh',
      'scripts/hooks/okta-precompact.sh',
    ];

    expect(claudeMd).toContain(OKTA_ANSWER_CONTRACT_URI);
    expect(GUIDE_RESOURCE_TEXT).toContain(OKTA_ANSWER_CONTRACT_URI);

    for (const relativePath of filesThatMustPointAtTheContract) {
      expect(readProjectFile(relativePath)).toContain(OKTA_ANSWER_CONTRACT_URI);
    }
  });

  test('presentation skill files still match the product contract', () => {
    const statementFormat = readProjectFile('hosts/claude/skills/presentation/statement-format.md');
    const citationFormat = readProjectFile('hosts/claude/skills/presentation/citation-format.md');
    const brevity = readProjectFile('hosts/claude/skills/presentation/brevity.md');

    expect(statementFormat).toContain('[4] What to Do');
    expect(statementFormat).toContain('[5] Known Gaps');
    expect(statementFormat).toContain(OKTA_ANSWER_CLOSING_INVITE);

    expect(citationFormat).toContain('Above the `---` line');
    expect(citationFormat).toContain('Below the `---` line');
    expect(citationFormat).toContain('Sources:');

    expect(brevity).toContain('Max **200 words**');
    expect(brevity).toContain('What to Do');
    expect(brevity).toContain('Known Gaps');
    expect(brevity).toContain('cite-my-reasons invite');
  });
});
