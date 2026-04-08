import { expect, test, describe } from 'bun:test';
import { chunkContent, splitOnBoundaries, extractComments } from '../src/parsers/repo';

describe('AST-aware chunking', () => {

  describe('splitOnBoundaries — TypeScript', () => {
    test('splits at function boundaries', () => {
      const code = `
export function getToken(): string {
  return localStorage.getItem('token') || '';
}

export function setToken(token: string): void {
  localStorage.setItem('token', token);
}

export function clearToken(): void {
  localStorage.removeItem('token');
}`.trim();

      const chunks = splitOnBoundaries(code, 'src/auth.ts');
      expect(chunks.length).toBeGreaterThanOrEqual(3);
      // Each chunk should contain a complete function
      expect(chunks[0]).toContain('getToken');
      expect(chunks[1]).toContain('setToken');
      expect(chunks[2]).toContain('clearToken');
    });

    test('splits at class boundaries', () => {
      const code = `
export class TokenManager {
  private store: Map<string, string> = new Map();

  getToken(key: string): string | undefined {
    return this.store.get(key);
  }

  setToken(key: string, value: string): void {
    this.store.set(key, value);
  }
}

export interface TokenStore {
  get(key: string): string | undefined;
  set(key: string, value: string): void;
}`.trim();

      const chunks = splitOnBoundaries(code, 'src/store.ts');
      expect(chunks.length).toBeGreaterThanOrEqual(2);
      // Class should be one chunk (or split at method boundaries if too large)
      expect(chunks.some(c => c.includes('TokenManager'))).toBe(true);
      expect(chunks.some(c => c.includes('TokenStore'))).toBe(true);
    });

    test('splits at type/const export boundaries', () => {
      const code = `
export type AuthConfig = {
  clientId: string;
  issuer: string;
};

export const DEFAULT_CONFIG: AuthConfig = {
  clientId: '',
  issuer: 'https://dev-example.okta.com',
};

export type TokenResponse = {
  accessToken: string;
  expiresIn: number;
};`.trim();

      const chunks = splitOnBoundaries(code, 'src/types.ts');
      expect(chunks.length).toBeGreaterThanOrEqual(2);
      expect(chunks.some(c => c.includes('AuthConfig'))).toBe(true);
      expect(chunks.some(c => c.includes('DEFAULT_CONFIG'))).toBe(true);
    });

    test('keeps large function as one chunk up to 3000 chars', () => {
      // A realistic large function (~1500 chars)
      const longFunction = `export function processAuthResponse(response: Response): AuthResult {
  const data = response.json();
  if (!data.access_token) {
    throw new Error('Missing access_token in response');
  }
  if (!data.token_type || data.token_type !== 'Bearer') {
    throw new Error('Invalid token_type');
  }
  const decoded = decodeJwt(data.access_token);
  if (!decoded.iss || !decoded.sub) {
    throw new Error('Missing required JWT claims');
  }
  const expiration = new Date(decoded.exp * 1000);
  if (expiration < new Date()) {
    throw new Error('Token already expired');
  }
  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token || null,
    idToken: data.id_token || null,
    expiresAt: expiration,
    scope: data.scope?.split(' ') || [],
    tokenType: data.token_type,
  };
}`;
      const code = longFunction + '\n\nexport function otherFn() { return 1; }';
      const chunks = splitOnBoundaries(code, 'src/auth.ts');
      // Long function should be ONE chunk (under 3000 chars)
      expect(chunks[0]).toContain('processAuthResponse');
      expect(chunks[0]).toContain('return {');
      // otherFn should be a separate chunk
      expect(chunks.some(c => c.includes('otherFn'))).toBe(true);
    });
  });

  describe('splitOnBoundaries — Go', () => {
    test('splits at func boundaries', () => {
      const code = `
func GetUser(ctx context.Context, id string) (*User, error) {
	resp, err := c.requestExecutor.Do(ctx, "GET", "/api/v1/users/" + id)
	if err != nil {
		return nil, err
	}
	return parseUser(resp)
}

func ListUsers(ctx context.Context) ([]*User, error) {
	resp, err := c.requestExecutor.Do(ctx, "GET", "/api/v1/users")
	if err != nil {
		return nil, err
	}
	return parseUsers(resp)
}`.trim();

      const chunks = splitOnBoundaries(code, 'pkg/user.go');
      expect(chunks.length).toBeGreaterThanOrEqual(2);
      expect(chunks[0]).toContain('GetUser');
      expect(chunks[1]).toContain('ListUsers');
    });
  });

  describe('splitOnBoundaries — Python', () => {
    test('splits at def/class boundaries', () => {
      const code = `
class OktaClient:
    def __init__(self, config):
        self.config = config
        self.session = None

    def get_user(self, user_id):
        return self._request("GET", f"/api/v1/users/{user_id}")

def create_client(config):
    return OktaClient(config)`.trim();

      const chunks = splitOnBoundaries(code, 'okta/client.py');
      expect(chunks.length).toBeGreaterThanOrEqual(2);
      expect(chunks.some(c => c.includes('OktaClient'))).toBe(true);
      expect(chunks.some(c => c.includes('create_client'))).toBe(true);
    });
  });

  describe('splitOnBoundaries — Java', () => {
    test('splits at class/method boundaries', () => {
      const code = `
public class UserService {
    private final OktaClient client;

    public UserService(OktaClient client) {
        this.client = client;
    }

    public User getUser(String userId) {
        return client.get("/api/v1/users/" + userId, User.class);
    }
}

public interface UserRepository {
    User findById(String id);
    List<User> findAll();
}`.trim();

      const chunks = splitOnBoundaries(code, 'src/main/UserService.java');
      expect(chunks.length).toBeGreaterThanOrEqual(2);
      expect(chunks.some(c => c.includes('UserService'))).toBe(true);
      expect(chunks.some(c => c.includes('UserRepository'))).toBe(true);
    });
  });

  describe('splitOnBoundaries — Markdown', () => {
    test('splits at heading boundaries', () => {
      const code = `# Authentication Guide

This guide covers Okta authentication flows.

## OIDC Flow

The OIDC flow uses authorization code with PKCE.

### Step 1: Configure

Set up your application in the Okta admin console.

## SAML Flow

SAML uses assertions for authentication.`.trim();

      const chunks = splitOnBoundaries(code, 'docs/auth.md');
      expect(chunks.length).toBeGreaterThanOrEqual(2);
      // Should split at ## headings
      expect(chunks.some(c => c.includes('OIDC Flow'))).toBe(true);
      expect(chunks.some(c => c.includes('SAML Flow'))).toBe(true);
    });
  });

  describe('splitOnBoundaries — Fallback', () => {
    test('falls back to sliding window for unknown file types', () => {
      const longContent = 'a'.repeat(6000);
      const chunks = splitOnBoundaries(longContent, 'data.csv');
      expect(chunks.length).toBeGreaterThan(1);
    });

    test('handles empty content', () => {
      const chunks = splitOnBoundaries('', 'empty.ts');
      expect(chunks.length).toBe(0);
    });

    test('handles single-line file', () => {
      const chunks = splitOnBoundaries('export const x = 1;', 'one-liner.ts');
      expect(chunks.length).toBe(1);
    });
  });

  describe('chunkContent — context headers', () => {
    test('prepends repo context to first chunk', () => {
      const content = 'line 1\nline 2\nline 3';
      const chunks = chunkContent(content, 'okta-auth-js', 'src/token.ts');
      expect(chunks[0]).toContain('okta-auth-js');
      expect(chunks[0]).toContain('src/token.ts');
    });
  });

  describe('adversarial inputs', () => {
    test('handles minified JavaScript (no boundaries)', () => {
      const minified = 'var a=1;var b=2;function c(){return a+b}' + 'x'.repeat(2000);
      const chunks = splitOnBoundaries(minified, 'dist/bundle.js');
      // Should not produce one giant chunk
      for (const chunk of chunks) {
        expect(chunk.length).toBeLessThanOrEqual(3500); // allow some overhead
      }
    });

    test('handles file with only imports', () => {
      const imports = `import { a } from 'a';
import { b } from 'b';
import { c } from 'c';
import { d } from 'd';
import { e } from 'e';`;
      const chunks = chunkContent(imports);
      // Import-heavy chunks should be filtered
      expect(chunks.length).toBe(0);
    });

    test('handles binary-like content gracefully', () => {
      const binary = '\x00\x01\x02\x03'.repeat(100);
      const chunks = splitOnBoundaries(binary, 'data.bin');
      // Should not crash
      expect(Array.isArray(chunks)).toBe(true);
    });

    test('handles deeply nested code within size limits', () => {
      let code = '';
      for (let i = 0; i < 50; i++) {
        code += `  `.repeat(i) + `if (condition${i}) {\n`;
      }
      for (let i = 49; i >= 0; i--) {
        code += `  `.repeat(i) + `}\n`;
      }
      const chunks = splitOnBoundaries(code, 'deep.ts');
      for (const chunk of chunks) {
        expect(chunk.length).toBeLessThanOrEqual(3500);
      }
    });
  });
});
