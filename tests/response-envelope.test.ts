import { describe, expect, test } from 'bun:test';
import { OktanautError } from '../src/errors';
import {
  buildJsonTextResponse,
  buildLoadingEnvelope,
  buildToolErrorEnvelope,
} from '../src/response-envelope';

describe('response envelopes', () => {
  test('loading envelope is machine-readable and backward-compatible', () => {
    const payload = buildLoadingEnvelope(2000);

    expect(payload.status).toBe('loading');
    expect(payload.verdict).toBe('TIMEOUT');
    expect(payload.code).toBe('SERVER_INITIALIZING');
    expect(payload.retryable).toBe(true);
    expect(payload.retry_after_ms).toBe(2000);
    expect(payload.message.length).toBeGreaterThan(0);
  });

  test('generic tool error envelope falls back to internal error code', () => {
    const payload = buildToolErrorEnvelope(new Error('boom'));

    expect(payload.error).toBe('boom');
    expect(payload.verdict).toBe('UNKNOWN');
    expect(payload.code).toBe('INTERNAL_ERROR');
    expect(payload.retryable).toBe(false);
  });

  test('timeout oktanaut error becomes retryable outward error', () => {
    const payload = buildToolErrorEnvelope(new OktanautError(
      'UPSTREAM_TIMEOUT',
      'fetch timed out',
      { publicMessage: 'Request timed out.', verdict: 'TIMEOUT' },
    ));

    expect(payload.error).toBe('Request timed out.');
    expect(payload.verdict).toBe('TIMEOUT');
    expect(payload.code).toBe('UPSTREAM_TIMEOUT');
    expect(payload.retryable).toBe(true);
  });

  test('json text response preserves plain strings', () => {
    const response = buildJsonTextResponse('plain text');

    expect(response.content[0].text).toBe('plain text');
    expect(response.isError).toBeUndefined();
  });
});
