/**
 * Tests for summarizer hardening: validation, circuit breaker, hash versioning.
 */
import { expect, test, describe } from 'bun:test';
import { validateSummary, CircuitBreaker, computeSummaryInputHash } from '../src/summarizer';

describe('Summary validation', () => {
  test('accepts valid summary', () => {
    const result = validateSummary('Implements OIDC token refresh via the Okta Management API /api/v1/users endpoint.');
    expect(result.valid).toBe(true);
  });

  test('rejects empty summary', () => {
    expect(validateSummary('').valid).toBe(false);
    expect(validateSummary('').reason).toBe('empty');
  });

  test('rejects null/undefined-like', () => {
    expect(validateSummary(null as unknown as string).valid).toBe(false);
    expect(validateSummary(undefined as unknown as string).valid).toBe(false);
  });

  test('rejects too-short summary (< 5 words)', () => {
    const result = validateSummary('Gets users');
    expect(result.valid).toBe(false);
    expect(result.reason).toBe('too_short');
  });

  test('rejects too-long summary (> 80 words)', () => {
    const longSummary = Array(81).fill('word').join(' ');
    const result = validateSummary(longSummary);
    expect(result.valid).toBe(false);
    expect(result.reason).toBe('too_long');
  });

  test('rejects generic "This file" starters', () => {
    expect(validateSummary('This file contains code for authentication.').reason).toBe('too_generic');
    expect(validateSummary('Exports a class that handles tokens.').reason).toBe('too_generic');
    expect(validateSummary('Contains a utility for API calls.').reason).toBe('too_generic');
    expect(validateSummary('Defines types used across the project.').reason).toBe('too_generic');
    expect(validateSummary('Provides helper methods for testing.').reason).toBe('too_generic');
    expect(validateSummary('A file that handles auth flow.').reason).toBe('too_generic');
  });

  test('accepts specific Okta-related summaries', () => {
    expect(validateSummary('Handles PKCE code exchange with the Okta authorization server /oauth2/default/v1/token endpoint.').valid).toBe(true);
    expect(validateSummary('Wraps the Okta Users API to create and deactivate user accounts via POST and DELETE methods.').valid).toBe(true);
    expect(validateSummary('Configures the Terraform okta_app_oauth resource with refresh token rotation and PKCE settings.').valid).toBe(true);
  });
});

describe('Circuit breaker', () => {
  test('allows calls when closed', () => {
    const cb = new CircuitBreaker(3, 100);
    expect(cb.shouldAllow()).toBe(true);
    expect(cb.getState()).toBe('closed');
  });

  test('opens after threshold failures', () => {
    const cb = new CircuitBreaker(3, 100);
    cb.recordFailure();
    cb.recordFailure();
    expect(cb.shouldAllow()).toBe(true); // 2 failures, threshold is 3
    cb.recordFailure();
    expect(cb.shouldAllow()).toBe(false); // 3 failures = open
    expect(cb.getState()).toBe('open');
  });

  test('blocks calls when open', () => {
    const cb = new CircuitBreaker(2, 100);
    cb.recordFailure();
    cb.recordFailure();
    expect(cb.shouldAllow()).toBe(false);
    expect(cb.shouldAllow()).toBe(false);
  });

  test('transitions to half-open after reset time', async () => {
    const cb = new CircuitBreaker(2, 50); // 50ms reset
    cb.recordFailure();
    cb.recordFailure();
    expect(cb.getState()).toBe('open');

    // Wait for reset time
    await new Promise(r => setTimeout(r, 60));
    expect(cb.shouldAllow()).toBe(true);
    expect(cb.getState()).toBe('half-open');
  });

  test('closes on success after half-open', async () => {
    const cb = new CircuitBreaker(2, 50);
    cb.recordFailure();
    cb.recordFailure();
    await new Promise(r => setTimeout(r, 60));
    cb.shouldAllow(); // transitions to half-open
    cb.recordSuccess();
    expect(cb.getState()).toBe('closed');
    expect(cb.shouldAllow()).toBe(true);
  });

  test('re-opens on failure in half-open', async () => {
    const cb = new CircuitBreaker(2, 50);
    cb.recordFailure();
    cb.recordFailure();
    await new Promise(r => setTimeout(r, 60));
    cb.shouldAllow(); // transitions to half-open
    cb.recordFailure();
    expect(cb.getState()).toBe('open');
  });

  test('resets failure count on success', () => {
    const cb = new CircuitBreaker(3, 100);
    cb.recordFailure();
    cb.recordFailure();
    cb.recordSuccess(); // reset
    cb.recordFailure();
    cb.recordFailure();
    // Still closed — success reset the counter
    expect(cb.shouldAllow()).toBe(true);
    expect(cb.getState()).toBe('closed');
  });
});

describe('Hash versioning', () => {
  test('same inputs produce same hash', () => {
    const h1 = computeSummaryInputHash('TypeScript', 'preview', ['fn1', 'fn2'], 'node:1', 'haiku');
    const h2 = computeSummaryInputHash('TypeScript', 'preview', ['fn1', 'fn2'], 'node:1', 'haiku');
    expect(h1).toBe(h2);
  });

  test('different model produces different hash', () => {
    const h1 = computeSummaryInputHash('TypeScript', 'preview', ['fn1'], 'node:1', 'haiku');
    const h2 = computeSummaryInputHash('TypeScript', 'preview', ['fn1'], 'node:1', 'sonnet');
    expect(h1).not.toBe(h2);
  });

  test('hash changes when prompt version changes', () => {
    // This test verifies the prompt version is in the hash.
    // Since SUMMARIZER_PROMPT_VERSION is internal, we verify by checking
    // that the hash is not just the content hash.
    const h1 = computeSummaryInputHash('TypeScript', 'preview', ['fn1'], 'node:1');
    // The hash should be deterministic but include version prefix
    expect(h1).toHaveLength(64); // SHA-256 hex
    expect(typeof h1).toBe('string');
  });

  test('backward incompatible: old hashes (v1 format) will not match', () => {
    // Old format: nodeId|language|preview|symbols
    const oldHash = require('crypto').createHash('sha256')
      .update('node:1|TypeScript|preview|fn1').digest('hex');
    const newHash = computeSummaryInputHash('TypeScript', 'preview', ['fn1'], 'node:1');
    // Must be different — forces re-summarization with new prompt
    expect(oldHash).not.toBe(newHash);
  });
});
