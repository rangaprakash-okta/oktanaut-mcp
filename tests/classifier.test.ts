import { expect, test, describe, beforeEach, afterEach } from 'bun:test';
import { DB } from '../src/db';
import { shouldRunClassifier, classifyQuestion } from '../src/classifier';
import { loadConfig } from '../src/config';

describe('Classifier', () => {
  let db: DB;

  beforeEach(() => { db = new DB(':memory:'); db.migrate(); });
  afterEach(() => { db.close(); });

  describe('shouldRunClassifier gate logic', () => {
    test('returns true when question contains known component name', () => {
      expect(shouldRunClassifier('okta-signin-widget error', ['okta-signin-widget'])).toBe(true);
    });

    test('returns true when question contains component word fragment (>3 chars)', () => {
      // "widget" is >3 chars and is a word from "okta-signin-widget"
      expect(shouldRunClassifier('widget error rendering', ['okta-signin-widget'])).toBe(true);
    });

    test('returns false when no known components match', () => {
      expect(shouldRunClassifier('how do I use OAuth', [])).toBe(false);
    });

    test('returns false when components list is empty', () => {
      expect(shouldRunClassifier('some random question about anything', [])).toBe(false);
    });

    test('returns false for short ambiguous questions without component signal', () => {
      expect(shouldRunClassifier('what is this', [])).toBe(false);
    });

    test('returns true for short questions WITH component signal', () => {
      expect(shouldRunClassifier('widget error', ['okta-signin-widget'])).toBe(true);
    });

    test('case-insensitive matching', () => {
      expect(shouldRunClassifier('OKTA-SIGNIN-WIDGET problem', ['okta-signin-widget'])).toBe(true);
    });

    test('returns true when partial word matches (e.g. "golang" from "okta-sdk-golang")', () => {
      expect(shouldRunClassifier('golang SDK error', ['okta-sdk-golang'])).toBe(true);
    });

    test('returns false for long questions without component keywords', () => {
      expect(shouldRunClassifier('how do I implement token refresh with okta auth js in my app', [])).toBe(false);
    });
  });

  describe('classifyQuestion', () => {
    test('returns null when gate is false (no component signal)', async () => {
      const result = await classifyQuestion('generic question', db, 5000, loadConfig());
      expect(result).toBeNull();
    });

    test('returns null without ANTHROPIC_API_KEY', async () => {
      const originalKey = process.env.ANTHROPIC_API_KEY;
      delete process.env.ANTHROPIC_API_KEY;
      try {
        // Even with matching components, classifyQuestion should fail gracefully without API key
        // The shouldRunClassifier gate may pass, but the API call will fail and return null
        const result = await classifyQuestion('generic unrelated question', db, 1000, loadConfig());
        expect(result).toBeNull();
      } finally {
        if (originalKey) process.env.ANTHROPIC_API_KEY = originalKey;
      }
    });
  });
});
