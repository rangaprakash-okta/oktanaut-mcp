import { describe, expect, test } from 'bun:test';
import {
  evaluateOktaStopGuard,
  isLikelyOktaAnswer,
} from '../src/hooks/okta-hook-policy';
import { OKTA_ANSWER_CLOSING_INVITE } from '../src/okta-answer-contract';

describe('okta hook policy', () => {
  test('detects product answers and ignores repo answers', () => {
    expect(isLikelyOktaAnswer('Okta hosted sign-in widget branding cannot be changed per request.')).toBe(true);
    expect(isLikelyOktaAnswer('I fixed the Stop hook in Oktanaut and updated src/setup.ts.')).toBe(false);
  });

  test('stop guard approves when the turn is not an Okta answer', () => {
    const result = evaluateOktaStopGuard({
      lastAssistantMessage: 'Plain coding answer.',
    });

    expect(result).toEqual({ decision: 'approve', violations: [] });
  });

  test('stop guard blocks missing answer-contract sections for Okta answers', () => {
    const result = evaluateOktaStopGuard({
      lastAssistantMessage: '**Yes.** Okta behavior here is confirmed, but this answer leaks graph internals and omits the footer.',
    });

    expect(result.decision).toBe('block');
    expect(result.violations).toContain('Missing metadata footer separator (---).');
    expect(result.violations).toContain('Internal terms leaked into the main body: graph.');
    expect(result.violations).toContain('Missing cite-my-reasons closing.');
  });

  test('stop guard allows short clarifying questions', () => {
    const result = evaluateOktaStopGuard({
      lastAssistantMessage: 'Which engine is this org using, Classic Engine or Identity Engine?',
    });

    expect(result.decision).toBe('approve');
  });

  test('stop guard approves a structured Okta answer', () => {
    const answer = [
      '**Yes.** Okta supports behavior hints here, not runtime visual branding overrides.',
      '',
      '## Key Facts',
      '- `login_hint` can prefill the identifier.',
      '',
      '## What to Do',
      '1. Pre-assign brands by client or domain.',
      '',
      '---',
      'Sources:',
      '- https://developer.okta.com/docs/example',
      '',
      `*${OKTA_ANSWER_CLOSING_INVITE}*`,
    ].join('\n');

    const result = evaluateOktaStopGuard({
      lastAssistantMessage: answer,
    });

    expect(result.decision).toBe('approve');
  });
});
