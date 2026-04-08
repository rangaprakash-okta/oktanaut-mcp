import type { DB } from '../db';
import { platformName, platformNameLong } from './platform-utils';

export function seedAuthTypes(db: DB): void {
  const now = new Date().toISOString();

  // Upsert platform nodes
  db.upsertNode({
    id: 'platform:oie',
    type: 'auth_type',
    name: 'Okta Identity Engine (OIE)',
    source: 'seed',
    indexed_at: now,
  });
  db.clearChunksForNode('platform:oie');
  db.insertChunk('platform:oie', 'Okta Identity Engine OIE authentication platform');

  db.upsertNode({
    id: 'platform:classic',
    type: 'auth_type',
    name: 'Okta Classic Engine',
    source: 'seed',
    indexed_at: now,
  });
  db.clearChunksForNode('platform:classic');
  db.insertChunk('platform:classic', 'Okta Classic Engine authentication platform');

  // Auth type definitions with their platform compatibility
  const authTypes = [
    {
      id: 'auth:okta-password',
      name: 'Okta Password',
      worksIn: ['platform:oie', 'platform:classic'],
      confidence: 1.0,
    },
    {
      id: 'auth:okta-email',
      name: 'Okta Email',
      worksIn: ['platform:oie', 'platform:classic'],
      confidence: 1.0,
    },
    {
      id: 'auth:okta-verify-push',
      name: 'Okta Verify Push',
      worksIn: ['platform:oie'],
      confidence: 1.0,
    },
    {
      id: 'auth:okta-verify-totp',
      name: 'Okta Verify TOTP',
      worksIn: ['platform:oie'],
      confidence: 1.0,
    },
    {
      id: 'auth:google-authenticator',
      name: 'Google Authenticator',
      worksIn: ['platform:oie', 'platform:classic'],
      confidence: 1.0,
    },
    {
      id: 'auth:sms',
      name: 'SMS Authentication',
      worksIn: ['platform:oie', 'platform:classic'],
      confidence: 1.0,
    },
    {
      id: 'auth:voice',
      name: 'Voice Authentication',
      worksIn: ['platform:oie', 'platform:classic'],
      confidence: 1.0,
    },
    {
      id: 'auth:security-question',
      name: 'Security Question',
      worksIn: ['platform:oie', 'platform:classic'],
      confidence: 1.0,
    },
    {
      id: 'auth:webauthn',
      name: 'WebAuthn / FIDO2',
      worksIn: ['platform:oie'],
      confidence: 1.0,
    },
    {
      id: 'auth:custom-authenticator',
      name: 'Custom Authenticator (Devices SDK)',
      worksIn: ['platform:oie'],
      confidence: 0.95, // GA but limited adoption; API surface still evolving
    },
    {
      id: 'auth:smart-card',
      name: 'Smart Card (PIV)',
      worksIn: ['platform:oie'],
      confidence: 0.95, // GA but enterprise-only; sparse public documentation
    },
    {
      id: 'auth:on-prem-mfa',
      name: 'On-Premises MFA',
      worksIn: ['platform:classic'],
      confidence: 0.9, // Classic-only, maintenance mode; may be removed in future
    },
  ];

  // Upsert each auth type and create ONLY_WORKS_IN edges
  for (const authType of authTypes) {
    db.upsertNode({
      id: authType.id,
      type: 'auth_type',
      name: authType.name,
      source: 'seed',
      indexed_at: now,
    });
    const platforms = authType.worksIn.map(p => platformName(p)).join(' ');
    db.clearChunksForNode(authType.id);
    db.insertChunk(authType.id, `${authType.name} authentication method ${platforms}`);

    for (const platformId of authType.worksIn) {
      db.upsertEdge({
        from_id: authType.id,
        to_id: platformId,
        relationship: 'ONLY_WORKS_IN',
        confidence: authType.confidence,
        source: 'seed',
        metadata: {
          statement: `${authType.name} is supported in ${platformNameLong(platformId)}.`,
        },
        detected_at: now,
      });
    }
  }
}
