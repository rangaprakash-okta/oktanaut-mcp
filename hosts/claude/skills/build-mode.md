# Oktanaut Build Mode

## When to Use
User wants to implement an Okta auth flow, integration, or feature.

## Core Rule

Search first. Traverse only when you need connected evidence that search did not already make clear.

## Step 0: Admin Console Prerequisites (MANDATORY)
Before searching for SDK methods or endpoints, check whether the feature requires Admin Console setup.

search("{feature_name} admin console", { node_types: ["help_doc"] })
search("{feature_name} grant type", { node_types: ["help_doc"] })

If results reference Admin Console configuration (grant types, app settings, policy toggles):
→ Include the Admin Console step as step 1 in "What to Do"
→ The SDK/API approach is step 2 (programmatic alternative)
→ State: "Without this, the API/SDK will silently omit [feature] from responses"

If no admin setup found after 2 targeted queries: proceed to Step 1.

## Step 1: Find the Auth Pattern and Primary Docs
search(goal_keywords, { node_types: ["auth_pattern"] })
→ Find the closest auth_pattern node and the strongest direct evidence first

## Step 1.5: Platform Constraint Check (MANDATORY)
Before proceeding, identify the user's platform and check for incompatibilities.
Pass platform= to ALL tool calls from this point forward.

If Classic Engine detected (authn API, signInWithCredentials, stateToken, sign-on policy):
  search("Classic limitation", { platform: "classic", node_types: ["auth_pattern"] })
  traverse("platform:classic", { relationship: "INCOMPATIBLE_WITH", direction: "in" })
  → List all features INCOMPATIBLE with Classic that relate to the user's goal
  → If the goal requires an incompatible feature: state limitation + recommend OIE
  → ALSO provide the Classic-compatible alternative (what IS possible)

NOTE: "OCI" is a product, NOT an engine. If user only says "OCI" without engine
signals, ask which engine they're on before assuming Classic.

If Identity Engine detected (IDX, interaction code, passwordless, authenticator enrollment):
  traverse("platform:oie", { relationship: "ONLY_WORKS_IN", direction: "in" })
  → Confirm the desired features work in OIE

If platform unclear: ask the user before proceeding.

## Step 2: Check OIE vs Classic
Use targeted traverse only if search did not already make the platform requirement clear.

traverse(pattern_id, "ONLY_WORKS_IN", { platform: detected_platform })
→ Confirm whether OIE or Classic is required

## Step 3: Required Endpoints
Use targeted traverse from the chosen pattern when endpoint relationships are needed.

traverse(pattern_id, "REQUIRES")
→ List all endpoints the pattern requires

## Step 4: SDK Methods
For each required endpoint:
traverse(endpoint_id, "IMPLEMENTED_BY", { filter_metadata: { language: user_language } })
→ Find language-specific SDK methods

## Step 4.5: Resolve Latest SDK Version (MANDATORY for install/upgrade recommendations)

When the answer will include an install command, CDN URL, or version-pinned dependency:

get_breaking_changes(sdk_name)
→ The results are sorted by version DESC. The first version entry is the latest indexed.
→ If no results: search("{sdk_name} CHANGELOG") to find the CHANGELOG node and extract the latest version header.

Rules:
- Always cite the resolved version in install commands: `npm install @okta/okta-auth-js@{version}`
- CDN URLs must use the resolved version, not the version from a cached guide
- If the latest indexed version is older than 90 days (check indexed_at), add a Known Gap:
  "Latest indexed version is v{X}. A newer release may exist — verify at the SDK's GitHub releases page."
- Surface any BREAKS edges between the user's current version (if stated) and the latest

## Step 5: Sample Files
traverse(pattern_id, "DEMONSTRATED_BY", { filter_metadata: { framework: user_framework } })
→ Find the most relevant sample to start from

## Step 5.5: Knowledge Articles (LAST RESORT — local-first)
fetch_article() is only justified when ALL of these are true for a specific sub-issue:
1. 2+ targeted local queries (search with different tokens) returned 0 relevant results for that sub-issue
2. The sub-issue is still UNKNOWN after traverse() from related nodes
3. A specific URL is known that likely contains the answer

OR: the user explicitly provided a URL to check.

Do NOT call fetch_article() alongside or before exhausting local search and traverse.
Every crawled article is already indexed — search() will find it faster without truncation risk.

The gate is per-sub-issue exhaustion, not a global UNKNOWN count. Even one UNKNOWN sub-issue
can justify a fetch — but only after local tools returned nothing for that specific sub-issue.

If fetch is needed: fetch_article(relevant_docs_url)
→ Cite confidence: 0.85 for web-sourced facts

## Step 6: Surface Gaps
- List any PARITY_GAP edges found
- List any BREAKS edges for the selected SDK + version
- List UNDOCUMENTED behaviors
- If direct search evidence already answers the question, do NOT add extra traverse calls

## Step 7: Format Using Intent-Adaptive Structure

Use classifier's `intent` field from `session_start()` or route:

For **implement** intent (most common):
1. **Statement** (bold): auth flow name + OIE/Classic
   - source: [pattern node], confirmed
2. **Why this pattern** (2 bullets max)
3. **Required endpoints** (max 3)
4. **What to do** (required): Admin Console prerequisite (if any) as step 1 → implementation steps → sample to clone
5. **Known gaps** (if any): PARITY_GAP, UNDOCUMENTED, BREAKS

Source citations appear **before** the answer body. See **presentation.md**.
