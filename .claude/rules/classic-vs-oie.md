# Classic vs OIE Reference

Behavioral differences between Okta Classic Engine and OIE (Identity Engine).
Use these for context when answering questions. Check the knowledge graph first
(seeded public facts), then supplement with these details when relevant.

---

## Authentication Pipeline Architecture

### Stateful vs Stateless
- **Classic:** Stateless primary authentication with optional plaintext `fromUri`
  parameter. State tokens track MFA context only.
- **OIE:** Stateful  - every auth request gets a state token. Requires upfront
  resource specification (app intent links). State tokens carry the full auth
  context through the pipeline.

### Session Grant Timing
- **Classic:** Session granted after Org Sign-On Policy (OSoP) satisfaction.
  MFA policy failures can still result in a session being granted (known behavior).
- **OIE:** Session granted only after combined policy satisfaction (OSoP + app
  authentication policy + supplemental assurance). Stricter model prevents
  session leakage.

### Policy Evaluation Model
- **Classic:** Per-user global permissions evaluated. Global "Okta Sign-On Policy"
  + per-app sign-on policy (primarily for MFA prompting).
- **OIE:** Per-app permission evaluation. Per-app "Authentication Policy" with
  authenticator requirements + supplemental assurance signals + "Global Session
  Policy" (rebranded Okta Sign-On Policy). Requires careful synchronization of
  policies across related apps.

---

## Scope & Token Handling

### Scope Evaluation Frequency
- **Classic:** Scope evaluation happens once at `/authorize`. Policy eval result
  stored on the HTTP request, then read at token generation.
- **OIE:** Scope evaluation happens twice  - once at `/authorize` and again at
  token generation. Policy eval result stored in state token (not HTTP request).
  Skipped scopes properly removed from state token after consent.

---

## System Log Event Differences

### user.session.start Failure Reasons
- **Classic:** Returns `reason = "login denied"` for Org Sign-On Policy denials.
  Returns `reason = "VERIFICATION_ERROR"` for unknown user / invalid password.
- **OIE:** Returns `reason = "INVALID_CREDENTIAL"` for most failure cases,
  including policy denials (inconsistent  - under review internally). Proposed
  fix to return "login denied" when OSoP fails to achieve partial parity.

### MFA Failure Events
- **Classic:** Invalid OTP with App Sign-On Policy requiring MFA fires `SUCCESS`
  with session granted (possible bug  - session granted before MFA satisfied).
- **OIE:** Same scenario fires `FAILURE` with `reason = INVALID_CREDENTIAL`.
  Stricter  - no session leakage on MFA failure.

---

## Sign-In Widget Customization

### OktaUtil.getRequestContext()
- **Classic:** Returns full `authentication` object containing `clientId`, `name`,
  `label`, `type`, plus request details (`scope`, `response_type`, `state`,
  `redirect_uri`, `response_mode`) and issuer info.
- **OIE (current):** Returns minimal `app` object only: `{ name, label, id }`.
  The `authentication` property is omitted for OAuth2 app responses. It is only
  enabled for consent remediation flows currently.

---

## Email & Template Differences

### Template Engine
- **Classic:** Expression Language (EL) templates for email customization.
- **OIE:** Velocity Templating Language (VTL) with enhanced macros
  (`if/elseif/else`, `foreach`, all User profile attributes).

### App Context in Emails
- **OIE-only:** App context variables available in email templates:
  `$app.name`, `$app.label`, `$app.id`. This works because the OIE state token
  provides app context at email send-time. Classic has no equivalent  - the
  authentication pipeline doesn't carry app context to the email renderer.

### Migration Path
- Auto-migration converts EL customizations to Velocity while preserving content.
- OIE orgs that toggle the feature off/on may lose intermediate customizations
  if Velocity templates already exist.

---

## Developer Experience

### SDK & API Recommendations
- **Classic:** Minimal SDK support. Sign-In Widget embedding heavily used.
  `/api/v1/authn` is the primary auth API (barely documented).
- **OIE:** Rich native language SDKs (Java, .NET, Go, Python, Swift). DirectAuth
  APIs documented. Okta-Hosted Login page recommended over self-hosted SIW.

### Customization Model
- **Classic:** Visual customization via self-hosting SIW and direct code changes.
- **OIE:** Basic theming out-of-box + CSS/JS customization of Okta-Hosted Login
  with custom domain.

---

## Strategic Direction

- New features are released OIE-only. Classic Engine is in maintenance mode.
- All new Okta organizations created after March 1, 2022 default to OIE.
- Customers on Classic are encouraged to migrate.
