# Oktanaut Error Handling

Comprehensive guide for handling tool errors, timeouts, empty results, and recovery.

## Server Connection — Always Verify First

**Before reading any answer resources**, call `session_start()` to confirm the MCP server is connected. Then read `oktanaut://okta-answer-contract` as the canonical Okta answer contract. This prevents "Server not connected" errors on resource reads and removes the need for the host to stitch together enforcer, corroboration, investigation, and presentation manually.

| Situation | Action |
|---|---|
| `session_start()` succeeds | Server is live — read `oktanaut://okta-answer-contract`, then any contextual skill resources, then tools |
| `session_start()` fails | Server not ready — report to user: "Oktanaut is starting up. Try again in a moment." Do NOT attempt resource reads. |
| Resource read fails after successful `session_start()` | Unexpected — proceed without that resource, note it in the answer |

## Error vs UNKNOWN — The Critical Distinction

| Condition | Type | What happened | Action |
|---|---|---|---|
| MCP error code (e.g., -32603) | **Tool error** | Tool crashed or is unreachable | Hard stop per CLAUDE.md |
| Timeout (tool never responds) | **Tool error** | MCP server hung or network issue | Hard stop per CLAUDE.md |
| `undefined is not an object` | **Tool error** | MCP server internal crash | Hard stop per CLAUDE.md |
| "session not initialized" | **Tool error** | Hook failed, session not active | Call session_start(), then retry once |
| "Server not connected" on resource read | **Startup race** | Resource read before server connected | Call session_start() first, then retry the resource read |
| Tool returns success, 0 results | **UNKNOWN** | Data not in index | Continue routing sequence |
| Tool returns success, verdict=UNKNOWN | **UNKNOWN** | Feature not indexed | Continue routing sequence |

## Tool Error Handling

### Partial Tool Failure (graceful degradation)

When ONE tool fails but others succeed, attempt alternate tools before hard stop:

| Failed tool | Try instead | Rationale |
|---|---|---|
| `search()` errors | `traverse()` with a known endpoint/resource node, or `fetch_article()` with a known URL | Search index may be unavailable but graph traversal may work |
| `traverse()` errors | `search()` with broader terms | Graph traversal down but search index may work |
| `fetch_article()` errors | `search()` + `traverse()` results only | Web fetch down but local index may suffice |
| `get_breaking_changes()` errors | `search("SDK_NAME breaking change version")` | Breaking change index down but search may find changelog entries |

**Rules for partial degradation:**
- Try ONE alternate tool. If it also fails → hard stop.
- Never retry the same failed tool (except session_start recovery below).
- Note the degradation in your answer: "Note: search was unavailable; answer sourced from traversal only."
- All other rules (no training knowledge, no inference from thin air) still apply.

### Full Tool Failure (hard stop)

**When ALL tools fail, or alternate tool also fails:**

1. STOP the Okta-related question immediately
2. Report the exact error to the user:
   ```
   Oktanaut encountered an error and cannot answer this question.
   Error: [exact error message]
   ```
3. Suggest recovery options:
   - "Check if the Oktanaut MCP server is running"
   - "Restart the MCP server and retry"
   - "Try a different question to test if tools are working"
4. Do NOT:
   - Fall back to web searches
   - Use training knowledge for Okta facts
   - Infer or guess the answer
   - Retry the same tool call automatically (except session_start recovery below)

## Session Initialization Recovery

If a tool returns "session not initialized":

1. Call `mcp__oktanaut__session_start()` immediately
2. If session_start succeeds → retry the original tool call once
3. If session_start fails → hard stop, report to user
4. If retry after session_start also fails → hard stop, report to user

This is the ONLY automatic retry allowed.

## UNKNOWN Result Handling

When tools succeed but return no data:

### Step 1 — Broaden the query
```
BEFORE: search("skipIdpFactorVerificationBtn custom domain crash IE11")
AFTER:  search("skipIdpFactorVerificationBtn")  +  search("custom domain SIW")
```
Use shorter, code-level tokens. Split compound queries into separate calls.

### Step 2 — Traverse parent concept
If search returns UNKNOWN for a field/feature, traverse its parent resource:
```
search("newFeatureField") → UNKNOWN
traverse("endpoint:GET /api/v1/apps/{id}") → may reveal the field as a connected node
```

### Step 3 — Fetch article
If search + traverse both return UNKNOWN, try fetching a relevant Okta doc:
```
fetch_article("https://developer.okta.com/docs/reference/api/apps/")
```

### Step 3.5 — Partial Coverage (results exist but thin)

When tools return some results but they're low-confidence, shallow, or tangential (e.g., sitemap pages, alias files, general docs pages):

**Frame constructively — never dismiss what was found:**

| Bad (negative) | Good (constructive) |
|---|---|
| "The search returned mostly sitemaps, not substantive content" | "Found initial references. Let me search with more specific terms to build on these." |
| "Results were thin and not very useful" | "Retrieved partial coverage. Refining the search to get deeper results." |
| "Only returned alias files" | "Found related entries. Searching for the specific feature documentation." |
| "The traverse only returned sitemaps" | "Found 3 connected nodes. Let me follow these connections to the implementation details." |

**Rules for partial coverage narration:**
1. Acknowledge what WAS found (even if partial)
2. State the next action as a natural progression, not a recovery
3. Never characterize tool results as disappointing, thin, weak, or unhelpful
4. Frame each step as building on the previous — "Found X, now searching for Y" not "X wasn't enough, trying Y"

### Step 4 — Terminal UNKNOWN
If ALL tools return UNKNOWN:
- State: "This feature/topic is not documented in Oktanaut's knowledge base."
- Offer manual alternatives:
  - "Check the OpenAPI spec directly at developer.okta.com"
  - "Inspect the SDK source on GitHub for the model/method"
  - "Test against a dev tenant to verify behavior"
- Do NOT guess, infer, or use training knowledge

## Hard Stop Scope & Recovery

**Hard stop means:** Do NOT continue with the specific Okta question that triggered the error.

**Does NOT mean:**
- Stop the conversation entirely
- Block all future Okta questions
- Refuse to help with non-Okta questions

**Recovery paths after a hard stop:**

| User action | Response |
|---|---|
| "I restarted the MCP server, try again" | Retry the question (call tools fresh) |
| "Different question: How do I configure X?" | Proceed normally — tools may work for this question |
| "Can you try a simpler search?" | Retry with different/simpler terms |
| "Just skip Oktanaut and answer" | Refuse for Okta-specific claims. Can help with general debugging principles only. |

## Stale Data Warning

If the system reminder shows the index was last synced >7 days ago:
- Warn: "Oktanaut index was last updated [X days ago]. Results may not reflect the latest API changes."
- Continue answering but include the caveat on any version-specific claims.

## Error Message Routing — Avoid Loops

If an error message itself contains Okta trigger terms:

- **User's error** (e.g., "I get an Okta 401 error") → route to Oktanaut normally
- **System error** (e.g., "mcp__oktanaut__search returned MCP error -32603") → do NOT re-route to Oktanaut
- **Rule:** Errors FROM Oktanaut tools never trigger re-routing TO Oktanaut tools. Go straight to hard-stop notification.
