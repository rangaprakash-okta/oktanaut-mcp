# Oktanaut Implementation Review

## When to Use
Customer shares a design document, Postman collection, API call sequence, architecture diagram,
or asks "review my implementation" / "check my design" / "is this correct?" for an Okta integration.

This skill is fundamentally different from build-mode (greenfield implementation) and debug-mode
(fixing broken behavior). Implementation review evaluates an EXISTING design against Okta's
documented deployment models and API contracts.

## Phase 0: Deployment Model Gate (BEFORE any API-level review)

Before reviewing a single API call, identify which Okta deployment model the customer is using.
This is the most important step. If the customer is on the wrong path, correcting individual
API calls wastes everyone's time.

### The Four Deployment Models (from developer.okta.com/docs/concepts/redirect-vs-embedded/)

| Model | Description | When to use |
|-------|-------------|-------------|
| **Redirect (Okta-hosted widget)** | Redirect to Okta for auth, redirect back | Recommended default. Most secure, fastest to implement. |
| **Embedded Sign-In Widget** | Self-host the Okta widget in your app | Need customization beyond CSS/JS on redirect |
| **Embedded SDK** | Use IDX SDKs (okta-idx-dotnet, okta-idx-java, okta-idx-swift, okta-auth-js) | Need full control of UX, willing to use Okta SDK |
| **Direct Authentication** | OAuth 2.0 direct grants (/token, /primary-authenticate) | Mobile apps, browserless, high-trust, no SSO needed |

### Decision Tree

```
Customer's implementation approach
  |
  +-- Uses raw HTTP calls to /idp/idx/* endpoints?
  |     |
  |     +-- YES --> RED FLAG: IDX is designed for SDK consumption.
  |     |   The /idp/idx/* endpoints are the backend for Okta's IDX SDKs.
  |     |   They are NOT documented as a public API for raw HTTP consumption.
  |     |
  |     |   Evidence:
  |     |   - redirect-vs-embedded: "Embedded: APIs" row shows N/A for Identity Engine
  |     |   - The IDX API reference is sparse/undocumented compared to Management API
  |     |   - All Okta guides show IDX via SDK abstractions, never raw HTTP
  |     |   - interaction-code concept: describes flow "facilitated by the client" via SDK
  |     |
  |     |   Recommendation path:
  |     |   1. Can Direct Auth satisfy the requirement? (check authenticator support)
  |     |   2. If not, recommend the appropriate IDX SDK
  |     |   3. Only if neither works, provide corrected raw IDX calls with caveats
  |     |
  |     +-- NO --> Continue to Phase 1
  |
  +-- Uses Direct Auth grants (urn:okta:params:oauth:grant-type:*)?
  |     +-- YES --> Correct path for mobile/browserless. Verify grant types + authenticators.
  |
  +-- Uses an Okta SDK (okta-auth-js, okta-idx-*, okta-react-native)?
  |     +-- YES --> Correct path. Review SDK usage against docs.
  |
  +-- Uses Sign-In Widget (embedded or redirect)?
        +-- YES --> Correct path. Review widget config.
```

### Direct Auth Authenticator Coverage (check before recommending)

Direct Authentication supports a LIMITED set of authenticators. Before recommending Direct Auth,
verify the customer's required authenticators are supported:

| Authenticator | Direct Auth Support | Grant Type |
|---------------|-------------------|------------|
| Google Authenticator (TOTP) | YES | `urn:okta:params:oauth:grant-type:otp` |
| Okta Verify (TOTP) | YES | `urn:okta:params:oauth:grant-type:otp` |
| Okta Verify (Push) | YES | `urn:okta:params:oauth:grant-type:oob` |
| Phone (SMS) | YES | `urn:okta:params:oauth:grant-type:oob` |
| Phone (Voice) | YES | `urn:okta:params:oauth:grant-type:oob` |
| Email (OTP) | UNKNOWN | Verify at: developer.okta.com/docs/guides/configure-direct-auth-grants/ |
| Email (Magic Link) | NO | Magic links require browser context, incompatible with Direct Auth |
| WebAuthn/FIDO2 | NO | Requires browser APIs |
| Security Question | NO | |

If the customer needs an unsupported authenticator, Direct Auth alone won't work.
Document the gap and recommend a hybrid approach or SDK path.

Source: https://developer.okta.com/docs/guides/configure-direct-auth-grants/main/
Source: https://developer.okta.com/docs/concepts/direct-authentication/

## Phase 1: Architectural Recommendation

After identifying the deployment model mismatch (if any), provide a clear recommendation:

**Template:**
```
Your design uses [what they're doing].
Okta's recommended path for [their use case] is [recommended model].
Reason: [grounded reason from docs].

[If Direct Auth]: This reduces your [flow] from [N] API calls to [M].
[If SDK]: The SDK handles [state management / polling / remediation] automatically.
[If limitation]: [authenticator X] is not supported via Direct Auth -- [alternative].
```

### Occam's Razor Rule

If the review surfaces 3+ fundamental errors in API calls, the simplest explanation is
"wrong approach" -- not "3 mistakes." Surface the architectural recommendation FIRST,
then optionally list the specific issues as supporting evidence.

## Phase 2: API-Level Review (only if architecture is correct)

If the customer IS on a documented deployment model, review their API calls:

### For Direct Auth implementations:
1. Verify grant_type values against documented grants
2. Verify endpoint paths (/oauth2/v1/token, /oauth2/v1/primary-authenticate)
3. Check authenticator + channel_hint combinations
4. Verify scope and client configuration

### For SDK implementations:
1. Verify SDK version compatibility
2. Check method signatures against SDK source
3. Verify configuration (issuer, clientId, scopes, redirectUri)
4. Check for deprecated methods: `get_breaking_changes(sdk_name)`

### For raw IDX implementations (last resort):
1. **SDK source is the API contract** -- verify endpoint paths, request bodies, and
   methodType values against the IDX SDK source code (okta-idx-dotnet, okta-idx-java,
   okta-auth-js), NOT against guides or documentation
2. Guides show SDK abstractions; the SDK source shows the actual HTTP calls
3. Check for missing steps (polling, PKCE params, state management)
4. Surface the "IDX is for SDK consumption" caveat prominently

### Verification Priority

| Source | Priority | Use for |
|--------|----------|---------|
| IDX SDK source code (e.g., IdxClient.cs) | 1 (highest) | Verifying raw API request shapes, methodType values, endpoint paths |
| Okta Management/OAuth OpenAPI spec | 2 | Verifying token endpoint, Direct Auth grants |
| Sign-in widget mock data | 3 | Verifying IDX response shapes, contextualData fields |
| Developer guides (developer.okta.com) | 4 | Understanding flows, configuration steps |
| Help docs (help.okta.com) | 5 | Admin console configuration |

## Phase 3: Format Output

Use the standard presentation.md format with these additions:

### Statement
Lead with the deployment model assessment, not individual API corrections.

**Good:** "Your design makes raw HTTP calls to IDX endpoints, which are designed for SDK consumption.
For passwordless mobile auth with SMS and email, Okta recommends Direct Authentication for SMS
and an IDX SDK for email flows."

**Bad:** "Here are 7 issues in your API calls: 1. methodType should be email..."

### What to Do (required, most important section)
1. Architectural change (if needed) -- the primary recommendation
2. Specific migration steps -- how to switch to the recommended path
3. API corrections (if staying on current path) -- only if architecture is correct

### Caveats Section (new, required for implementation reviews)
Surface any limitations of the recommended approach:
- Unsupported authenticators in Direct Auth
- Magic link same-device constraint
- SDK platform support gaps
- Features requiring specific OIE configuration

## Anti-Patterns (reject these)

| Pattern | Why it's wrong | Do this instead |
|---------|---------------|-----------------|
| Correcting 7 raw IDX API calls | If 7 calls are wrong, the approach is wrong | Surface architectural mismatch first |
| Recommending SDK without checking platform | SDK may not support customer's platform | Verify SDK + platform compatibility |
| Citing guides for raw API validation | Guides show SDK abstractions | Check SDK source code for API contracts |
| Stating methodType values from training knowledge | IDX API is not fully documented publicly | Verify against SDK source (e.g., IdxClient.cs) |
| Ignoring Direct Auth for mobile use cases | Direct Auth is explicitly recommended for mobile | Always check Direct Auth first for mobile |
| Reviewing API calls before questioning architecture | Wastes time on the wrong path | Deployment model gate FIRST |

## Enforcer Integration

This skill adds a new check to Phase 0 of the enforcer:

```
Phase 0 (extended for implementation review):
[ ] Deployment model identified?
[ ] Customer's approach maps to a documented model? YES / NO / PARTIAL
[ ] If NO: architectural recommendation surfaced BEFORE API corrections?
[ ] If YES: API review uses SDK source as primary verification source?
[ ] Direct Auth checked for mobile/browserless use cases?
```
