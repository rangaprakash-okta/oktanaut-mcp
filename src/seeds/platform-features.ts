import type { DB, RelationshipType } from '../db';
import { platformName } from './platform-utils';

interface PlatformFeature {
  id: string;
  name: string;
  worksIn: string[];
  confidence: number;
  statement: string;
  classicAlternative?: string;
}

interface ConstraintFact {
  from_id: string;
  to_id: string;
  relationship: RelationshipType;
  confidence: number;
  statement: string;
}

export function seedPlatformFeatures(db: DB): void {
  const now = new Date().toISOString();

  // ── Auth Flow Features ──────────────────────────────────────────────
  const features: PlatformFeature[] = [
    // OIE-only auth flows
    {
      id: 'feature:passwordless-auth',
      name: 'Passwordless Authentication',
      worksIn: ['platform:oie'],
      confidence: 1.0,
      statement: 'Passwordless authentication (login without a password) requires OIE. Classic Engine always requires password as primary authentication.',
      classicAlternative: 'Use password + optional SMS/email MFA as second factor.',
    },
    {
      id: 'feature:factor-first-auth',
      name: 'Factor-First Authentication',
      worksIn: ['platform:oie'],
      confidence: 1.0,
      statement: 'Factor-first authentication (user chooses which factor to authenticate with) requires OIE. Classic Engine always requires password first.',
      classicAlternative: 'Use password as primary auth, then MFA as second factor. User cannot choose between password or MFA.',
    },
    {
      id: 'feature:device-trust',
      name: 'Device Trust (OIE)',
      worksIn: ['platform:oie'],
      confidence: 0.95,
      statement: 'OIE device trust integrates with authenticator enrollment policies for device-level assurance.',
    },
    {
      id: 'feature:adaptive-mfa',
      name: 'Adaptive MFA (Risk-Based)',
      worksIn: ['platform:oie'],
      confidence: 0.95,
      statement: 'Adaptive MFA with risk-based authentication policies requires OIE authentication policies.',
    },
    {
      id: 'feature:factor-mode-1fa',
      name: 'Single Factor Mode (factor_mode=1FA)',
      worksIn: ['platform:oie'],
      confidence: 1.0,
      statement: 'factor_mode=1FA allows users to authenticate with any single factor (e.g., email only, phone only). This is an OIE authentication policy setting. Classic Engine only supports okta_password=REQUIRED.',
      classicAlternative: 'Not possible on Classic. Password is always required as primary factor.',
    },

    // Classic + OIE auth flows
    {
      id: 'feature:authn-primary-auth',
      name: 'Primary Authentication (/api/v1/authn)',
      worksIn: ['platform:oie', 'platform:classic'],
      confidence: 1.0,
      statement: 'Primary authentication via /api/v1/authn validates username and password. Available on both Classic and OIE (Classic compatibility mode).',
    },
    {
      id: 'feature:authn-mfa',
      name: 'Authn MFA States (MFA_ENROLL, MFA_REQUIRED, MFA_CHALLENGE)',
      worksIn: ['platform:oie', 'platform:classic'],
      confidence: 1.0,
      statement: 'The authn API MFA states (MFA_ENROLL, MFA_REQUIRED, MFA_CHALLENGE) work on both Classic and OIE. On Classic, MFA is always additive — password is required first, then MFA as a second step. MFA cannot replace password on Classic.',
    },
    {
      id: 'feature:session-token-exchange',
      name: 'Session Token to Auth Code Flow',
      worksIn: ['platform:oie', 'platform:classic'],
      confidence: 1.0,
      statement: 'Exchanging a sessionToken from /api/v1/authn for tokens via /authorize works on both Classic and OIE.',
    },
    {
      id: 'feature:org-mfa',
      name: 'Org-Level MFA',
      worksIn: ['platform:oie', 'platform:classic'],
      confidence: 1.0,
      statement: 'Org-level MFA (Org MFA) with sign-on policies is available on both Classic and OIE.',
    },

    // ── API Features ────────────────────────────────────────────────────
    {
      id: 'feature:authn-api',
      name: '/api/v1/authn API',
      worksIn: ['platform:oie', 'platform:classic'],
      confidence: 1.0,
      statement: 'The /api/v1/authn API is available on both Classic and OIE (Classic compatibility mode). On OIE, new apps should use the IDX API instead.',
    },
    {
      id: 'feature:idx-api',
      name: 'IDX API (/idp/idx/*)',
      worksIn: ['platform:oie'],
      confidence: 1.0,
      statement: 'The IDX API (Interaction Code flow) is OIE-only. It supports dynamic authentication policies including passwordless and factor-first flows.',
      classicAlternative: 'Use /api/v1/authn for primary auth + MFA. Does not support passwordless or factor-first.',
    },
    {
      id: 'feature:sessions-api',
      name: '/api/v1/sessions API',
      worksIn: ['platform:oie', 'platform:classic'],
      confidence: 1.0,
      statement: 'The /api/v1/sessions API is available on both Classic and OIE.',
    },

    // ── SDK Features ────────────────────────────────────────────────────
    {
      id: 'feature:auth-js-authn',
      name: 'okta-auth-js authn methods (signInWithCredentials)',
      worksIn: ['platform:oie', 'platform:classic'],
      confidence: 1.0,
      statement: 'okta-auth-js signInWithCredentials() wraps /api/v1/authn. Works on both Classic and OIE. Returns transaction with MFA states.',
    },
    {
      id: 'feature:auth-js-idx',
      name: 'okta-auth-js IDX methods (idx.authenticate, idx.proceed)',
      worksIn: ['platform:oie'],
      confidence: 1.0,
      statement: 'okta-auth-js idx.authenticate() and idx.proceed() use the IDX API. OIE-only. Supports dynamic policies, passwordless, and factor-first auth.',
      classicAlternative: 'Use signInWithCredentials() for Classic authn flow (password + MFA).',
    },
    {
      id: 'feature:auth-js-signInWithRedirect',
      name: 'okta-auth-js signInWithRedirect (sessionToken)',
      worksIn: ['platform:oie', 'platform:classic'],
      confidence: 1.0,
      statement: 'okta-auth-js signInWithRedirect({sessionToken}) exchanges a sessionToken for tokens via /authorize. Works on both Classic and OIE.',
    },

    // ── Policy Features ─────────────────────────────────────────────────
    {
      id: 'feature:mfa-enrollment-policy',
      name: 'MFA Enrollment Policy',
      worksIn: ['platform:oie', 'platform:classic'],
      confidence: 1.0,
      statement: 'MFA Enrollment Policy (factor enrollment rules) is available on both Classic and OIE. On OIE, this is renamed to Authenticator Enrollment Policy.',
    },
    {
      id: 'feature:sign-on-policy',
      name: 'Sign-On Policy',
      worksIn: ['platform:oie', 'platform:classic'],
      confidence: 1.0,
      statement: 'Sign-On Policy (global session policy) is available on both Classic and OIE.',
    },
    {
      id: 'feature:authenticator-enrollment-policy',
      name: 'Authenticator Enrollment Policy',
      worksIn: ['platform:oie'],
      confidence: 1.0,
      statement: 'Authenticator Enrollment Policy is the OIE replacement for MFA Enrollment Policy. Supports authenticator-level controls and factor_mode settings.',
      classicAlternative: 'Use MFA Enrollment Policy on Classic.',
    },
    {
      id: 'feature:authentication-policy',
      name: 'Authentication Policy (App-Level)',
      worksIn: ['platform:oie'],
      confidence: 1.0,
      statement: 'App-level Authentication Policy (per-app sign-on rules with authenticator requirements) is OIE-only.',
      classicAlternative: 'Use App Sign-On Policy on Classic (less granular).',
    },

    // ── UI Features ─────────────────────────────────────────────────────
    {
      id: 'feature:widget-classic',
      name: 'Sign-In Widget (Classic Mode)',
      worksIn: ['platform:oie', 'platform:classic'],
      confidence: 1.0,
      statement: 'The Okta Sign-In Widget in Classic mode renders the authn-based login flow. Works on both Classic and OIE.',
    },
    {
      id: 'feature:widget-oie',
      name: 'Sign-In Widget (OIE Interaction Code)',
      worksIn: ['platform:oie'],
      confidence: 1.0,
      statement: 'The Okta Sign-In Widget with Interaction Code grant is OIE-only. Supports dynamic authenticator selection and passwordless flows.',
      classicAlternative: 'Use the Sign-In Widget in Classic mode.',
    },

    // ── Enrollment Features ─────────────────────────────────────────────
    {
      id: 'feature:authn-factor-enroll',
      name: 'Factor Enrollment via authn API (MFA_ENROLL state)',
      worksIn: ['platform:oie', 'platform:classic'],
      confidence: 1.0,
      statement: 'Factor enrollment via the authn API MFA_ENROLL transaction state works on both Classic and OIE. Users can enroll SMS, TOTP, push, and other factors.',
    },
    {
      id: 'feature:authn-factor-skip',
      name: 'Skip Factor Enrollment (authn skip())',
      worksIn: ['platform:oie', 'platform:classic'],
      confidence: 1.0,
      statement: 'The skip() method on authn MFA_ENROLL transactions allows users to skip optional factor enrollment. Available on both Classic and OIE. This only skips enrollment — it does NOT allow skipping password at login.',
    },
    {
      id: 'feature:authn-factor-verify',
      name: 'Factor Verification via authn API (MFA_REQUIRED state)',
      worksIn: ['platform:oie', 'platform:classic'],
      confidence: 1.0,
      statement: 'Factor verification via the authn API MFA_REQUIRED and MFA_CHALLENGE states works on both Classic and OIE. On Classic, this is always a second step after password.',
    },

    // ── MyAccount API ──────────────────────────────────────────────────
    {
      id: 'feature:myaccount-api',
      name: 'MyAccount API (/idp/myaccount)',
      worksIn: ['platform:oie'],
      confidence: 1.0,
      statement: 'The MyAccount API (/idp/myaccount) is OIE-only. It lets end users manage their own authenticators, email, phone, and profile. On Classic, use /api/v1/users/{userId}/factors for admin-managed factor operations.',
      classicAlternative: 'Use /api/v1/users/{userId}/factors (admin API) or /api/v1/authn MFA_ENROLL state for user-driven enrollment.',
    },

    // ── Self-Registration / Enrollment ────────────────────────────────
    {
      id: 'feature:ssr-factor-enrollment-oie',
      name: 'Self-Registration Authenticator Enrollment (OIE)',
      worksIn: ['platform:oie'],
      confidence: 1.0,
      statement: 'On OIE, self-service registration uses the Profile Enrollment Policy combined with the Authenticator Enrollment Policy. Authenticators enrolled during registration are durably persisted to the user profile and visible via /idp/myaccount/authenticators and GET /api/v1/users/{userId}/factors.',
      classicAlternative: 'On Classic, self-service registration uses the MFA Enrollment Policy. Factor enrollment during registration goes through the authn API MFA_ENROLL state — factors must be fully activated within the transaction to persist.',
    },
    {
      id: 'feature:ssr-factor-enrollment-classic',
      name: 'Self-Registration Factor Enrollment (Classic)',
      worksIn: ['platform:classic'],
      confidence: 1.0,
      statement: 'On Classic, self-service registration factor enrollment goes through the authn API MFA_ENROLL state. If the custom sign-in page does not complete factor activation (enroll + activate + verify) within the authn transaction, the factor is NOT persisted to the user profile. This causes the identity endpoint to show only "password" for self-registered users while admin-created users show all factors.',
    },
    {
      id: 'feature:admin-factor-enrollment',
      name: 'Admin-Created User Factor Enrollment',
      worksIn: ['platform:oie', 'platform:classic'],
      confidence: 1.0,
      statement: 'When an admin creates a user and enrolls factors via the Admin Console or Management API (POST /api/v1/users/{userId}/factors), the factors are written directly to the user profile and persist immediately. This is a different code path from self-registration factor enrollment via the authn API.',
    },

    // ── Platform Direction ────────────────────────────────────────────
    {
      id: 'feature:oie-recommended',
      name: 'OIE Is the Recommended Platform',
      worksIn: ['platform:oie'],
      confidence: 1.0,
      statement: 'Okta Identity Engine (OIE) is the current and recommended platform. Classic Engine is legacy and being deprecated. All new features are OIE-only. When engine is unclear, assume OIE first.',
    },
    {
      id: 'feature:classic-deprecated',
      name: 'Classic Engine Is Legacy',
      worksIn: ['platform:classic'],
      confidence: 1.0,
      statement: 'Classic Engine is legacy and being gradually deprecated. New features are not added to Classic. Customers should migrate to OIE for full capability. Migration guide: https://developer.okta.com/docs/guides/oie-upgrade-overview/',
    },

    // ── Removed in OIE ──────────────────────────────────────────────────
    {
      id: 'feature:security-image',
      name: 'Security Image (SIW)',
      worksIn: ['platform:classic'],
      confidence: 1.0,
      statement: 'Security Image is a Classic-only Sign-In Widget feature. It is not part of the OIE Sign-In Widget.',
    },
    {
      id: 'feature:remember-me',
      name: 'Remember Me Checkbox (SIW)',
      worksIn: ['platform:classic'],
      confidence: 1.0,
      statement: 'The Remember Me checkbox exists in the Classic Sign-In Widget. In OIE, it is replaced by Keep Me Signed In.',
    },

    // ── New in OIE ──────────────────────────────────────────────────────
    {
      id: 'feature:keep-me-signed-in',
      name: 'Keep Me Signed In (SIW)',
      worksIn: ['platform:oie'],
      confidence: 1.0,
      statement: 'Keep Me Signed In replaces the Classic Remember Me checkbox in the OIE Sign-In Widget.',
      classicAlternative: 'Use Remember Me checkbox on Classic SIW.',
    },
    {
      id: 'feature:progressive-profiling',
      name: 'Progressive Profiling',
      worksIn: ['platform:oie'],
      confidence: 1.0,
      statement: 'Progressive profiling (collecting user attributes incrementally during login) requires OIE.',
      classicAlternative: 'Not available on Classic. Collect all attributes at registration time.',
    },
    {
      id: 'feature:captcha-siw',
      name: 'CAPTCHA in Sign-In Widget',
      worksIn: ['platform:oie'],
      confidence: 1.0,
      statement: 'CAPTCHA (hCAPTCHA and reCAPTCHA v2) in the Sign-In Widget for registration, sign-in, and account recovery is OIE-only.',
      classicAlternative: 'Not available in Classic SIW.',
    },
    {
      id: 'feature:email-magic-links',
      name: 'Email Magic Links',
      worksIn: ['platform:oie'],
      confidence: 1.0,
      statement: 'Email Magic Links (passwordless login via email link) require OIE.',
      classicAlternative: 'Not available on Classic. Use password + email OTP as second factor.',
    },
    {
      id: 'feature:profile-enrollment',
      name: 'Profile Enrollment Policy',
      worksIn: ['platform:oie'],
      confidence: 1.0,
      statement: 'Profile Enrollment Policy is the OIE replacement for self-service registration. It is a first-class pipeline concept with progressive attribute collection.',
      classicAlternative: 'Use self-service registration (limited EA) on Classic.',
    },
  ];

  // Upsert each feature and create ONLY_WORKS_IN edges
  for (const feature of features) {
    db.upsertNode({
      id: feature.id,
      type: 'auth_pattern',
      name: feature.name,
      source: 'seed',
      indexed_at: now,
      metadata: feature.classicAlternative
        ? { classicAlternative: feature.classicAlternative }
        : undefined,
    });

    const platforms = feature.worksIn
      .map(p => platformName(p))
      .join(' + ');
    db.clearChunksForNode(feature.id);
    db.insertChunk(feature.id, `${feature.name} ${platforms} ${feature.statement}`);

    for (const platformId of feature.worksIn) {
      db.upsertEdge({
        from_id: feature.id,
        to_id: platformId,
        relationship: 'ONLY_WORKS_IN',
        confidence: feature.confidence,
        source: 'seed',
        metadata: { statement: feature.statement },
        detected_at: now,
      });
    }
  }

  // ── Constraint Facts ────────────────────────────────────────────────
  const constraints: ConstraintFact[] = [
    {
      from_id: 'feature:passwordless-auth',
      to_id: 'platform:classic',
      relationship: 'INCOMPATIBLE_WITH',
      confidence: 1.0,
      statement: 'Passwordless authentication is INCOMPATIBLE with Classic Engine. Classic always requires password as primary authentication.',
    },
    {
      from_id: 'feature:factor-first-auth',
      to_id: 'platform:classic',
      relationship: 'INCOMPATIBLE_WITH',
      confidence: 1.0,
      statement: 'Factor-first authentication (choosing between password or another factor) is INCOMPATIBLE with Classic Engine. Classic always requires password first.',
    },
    {
      from_id: 'feature:factor-mode-1fa',
      to_id: 'platform:classic',
      relationship: 'INCOMPATIBLE_WITH',
      confidence: 1.0,
      statement: 'factor_mode=1FA (single-factor authentication) is INCOMPATIBLE with Classic Engine. Classic only supports okta_password=REQUIRED.',
    },
    {
      from_id: 'feature:authn-primary-auth',
      to_id: 'feature:authn-mfa',
      relationship: 'REQUIRES',
      confidence: 1.0,
      statement: 'On Classic Engine, MFA via the authn API always REQUIRES primary authentication (password) first. MFA is additive, not alternative.',
    },
    {
      from_id: 'feature:idx-api',
      to_id: 'platform:classic',
      relationship: 'INCOMPATIBLE_WITH',
      confidence: 1.0,
      statement: 'The IDX API is INCOMPATIBLE with Classic Engine. Classic must use /api/v1/authn.',
    },
    {
      from_id: 'feature:auth-js-idx',
      to_id: 'platform:classic',
      relationship: 'INCOMPATIBLE_WITH',
      confidence: 1.0,
      statement: 'okta-auth-js idx.authenticate() and idx.proceed() are INCOMPATIBLE with Classic Engine. Use signInWithCredentials() on Classic.',
    },
    {
      from_id: 'feature:authentication-policy',
      to_id: 'platform:classic',
      relationship: 'INCOMPATIBLE_WITH',
      confidence: 1.0,
      statement: 'App-level Authentication Policy is INCOMPATIBLE with Classic Engine. Use App Sign-On Policy on Classic.',
    },
    {
      from_id: 'feature:security-image',
      to_id: 'platform:oie',
      relationship: 'INCOMPATIBLE_WITH',
      confidence: 1.0,
      statement: 'Security Image is not available in the OIE Sign-In Widget.',
    },
    {
      from_id: 'feature:remember-me',
      to_id: 'feature:keep-me-signed-in',
      relationship: 'REPLACED_BY',
      confidence: 1.0,
      statement: 'Remember Me checkbox was replaced by Keep Me Signed In in OIE.',
    },
    {
      from_id: 'feature:progressive-profiling',
      to_id: 'platform:classic',
      relationship: 'INCOMPATIBLE_WITH',
      confidence: 1.0,
      statement: 'Progressive profiling is not available on Classic Engine.',
    },
    {
      from_id: 'feature:captcha-siw',
      to_id: 'platform:classic',
      relationship: 'INCOMPATIBLE_WITH',
      confidence: 1.0,
      statement: 'CAPTCHA in Sign-In Widget is not available on Classic Engine.',
    },
    {
      from_id: 'feature:email-magic-links',
      to_id: 'platform:classic',
      relationship: 'INCOMPATIBLE_WITH',
      confidence: 1.0,
      statement: 'Email Magic Links are not available on Classic Engine.',
    },
    {
      from_id: 'feature:profile-enrollment',
      to_id: 'platform:classic',
      relationship: 'INCOMPATIBLE_WITH',
      confidence: 1.0,
      statement: 'Profile Enrollment Policy is not available on Classic Engine. Use self-service registration.',
    },
    {
      from_id: 'feature:myaccount-api',
      to_id: 'platform:classic',
      relationship: 'INCOMPATIBLE_WITH',
      confidence: 1.0,
      statement: 'The MyAccount API (/idp/myaccount) is not available on Classic Engine. Use /api/v1/users/{userId}/factors for factor management.',
    },
    {
      from_id: 'feature:ssr-factor-enrollment-oie',
      to_id: 'platform:classic',
      relationship: 'INCOMPATIBLE_WITH',
      confidence: 1.0,
      statement: 'OIE self-registration authenticator enrollment (via Profile Enrollment + Authenticator Enrollment policies) is not available on Classic.',
    },
    {
      from_id: 'feature:ssr-factor-enrollment-classic',
      to_id: 'platform:oie',
      relationship: 'INCOMPATIBLE_WITH',
      confidence: 1.0,
      statement: 'Classic authn MFA_ENROLL-based self-registration enrollment is not used on OIE. OIE uses Profile Enrollment Policy + Authenticator Enrollment Policy instead.',
    },
  ];

  for (const constraint of constraints) {
    db.upsertEdge({
      from_id: constraint.from_id,
      to_id: constraint.to_id,
      relationship: constraint.relationship,
      confidence: constraint.confidence,
      source: 'seed',
      metadata: { statement: constraint.statement },
      detected_at: now,
    });
  }
}
