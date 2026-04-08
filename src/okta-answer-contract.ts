export const OKTA_ANSWER_CONTRACT_URI = 'oktanaut://okta-answer-contract';

export const OKTA_ANSWER_CONTRACT_TITLE = 'Oktanaut Okta Answer Contract';

export const OKTA_ANSWER_CLOSING_INVITE =
  'Want to know why I suggested this? Ask me to **cite my reasons**.';

export const OKTA_ANSWER_PRODUCT_GOALS = [
  {
    name: 'Copy-paste-safe body',
    outcome: 'The main answer body stays safe to paste into Salesforce, Jira, Slack, or email.',
  },
  {
    name: 'Actionable recommendation',
    outcome: 'Every answer includes What to Do with concrete next steps.',
  },
  {
    name: 'Explicit uncertainty',
    outcome: 'Unknown or partial coverage is surfaced in Known Gaps instead of guessed.',
  },
] as const;

export const OKTA_ANSWER_REQUIRED_SECTIONS = [
  {
    label: 'Statement',
    rule: 'one bold answer sentence plus plain prose summary',
  },
  {
    label: 'Key Facts',
    rule: '2-4 clean bullets with no inline citations',
  },
  {
    label: 'Derived conclusions table',
    rule: 'only when 2+ derivations exist',
  },
  {
    label: 'What to Do',
    rule: 'always present, numbered, concrete next steps',
  },
  {
    label: 'Known Gaps',
    rule: 'required when any UNKNOWN claims remain',
  },
  {
    label: 'Metadata footer',
    rule: 'below the --- separator',
  },
] as const;

export const OKTA_ANSWER_INTERNAL_TERMS = [
  'graph',
  'index',
  'node',
  'edge',
  'traverse',
] as const;

export const OKTA_ANSWER_FORMAT_RULES = [
  'Keep the main answer body under 200 words when possible.',
  'Put source URLs in the metadata footer, not in the main body.',
  `Keep ${OKTA_ANSWER_INTERNAL_TERMS.join('/')} terminology out of the copy-paste-safe body.`,
  `End with: *${OKTA_ANSWER_CLOSING_INVITE}*`,
] as const;

export const CRITICAL_OKTA_SKILL_RESOURCES = [
  {
    uri: 'oktanaut://skill/investigation',
    name: 'Investigation',
    purpose: 'Evidence-first research and recommendation discipline',
  },
  {
    uri: 'oktanaut://skill/corroboration',
    name: 'Corroboration',
    purpose: 'Confidence-to-assertion mapping and inference boundaries',
  },
  {
    uri: 'oktanaut://skill/enforcer',
    name: 'Enforcer',
    purpose: 'Binary claim-validation gate before an answer is ready',
  },
  {
    uri: 'oktanaut://skill/presentation',
    name: 'Presentation',
    purpose: 'Answer structure, brevity, footer, and copy-paste safety',
  },
] as const;

export const CONTEXTUAL_OKTA_SKILL_RESOURCES = [
  {
    uri: 'oktanaut://skill/debug-mode',
    when: 'Error / regression / unexpected behavior',
  },
  {
    uri: 'oktanaut://skill/build-mode',
    when: 'Building / implementing',
  },
  {
    uri: 'oktanaut://skill/implementation-review',
    when: 'Architecture or implementation review',
  },
  {
    uri: 'oktanaut://skill/error-handling',
    when: 'Tool errors, startup races, or UNKNOWN recovery',
  },
  {
    uri: 'oktanaut://skill/edge-cases',
    when: 'Ambiguous, mixed, or follow-up questions',
  },
] as const;

export function buildOktaAnswerContractText(): string {
  return `# ${OKTA_ANSWER_CONTRACT_TITLE}

## When This Applies
Read this resource immediately after \`session_start()\` for every Okta answer. This is the canonical single entrypoint for Claude Code and other hosts. It replaces the old split-brain model where investigation, corroboration, enforcer, and presentation had to be stitched together manually.

## Product Goals
These product goals are non-negotiable. Every host and every answer-layer entrypoint should preserve them.

| Goal | Outcome |
|---|---|
${OKTA_ANSWER_PRODUCT_GOALS.map((goal) => `| ${goal.name} | ${goal.outcome} |`).join('\n')}

## Session Gate
1. Call \`session_start()\` first.
2. If \`session_start()\` fails, do not read further resources. Report the startup issue to the user.
3. If it succeeds, keep this contract in scope until the answer is complete.

## Backing Critical Resources
This contract is backed by the detailed skill resources below. Read them when you need the full rule text, but do not treat any one of them as a substitute for the contract itself.

| Resource | Purpose |
|---|---|
${CRITICAL_OKTA_SKILL_RESOURCES.map((resource) => `| \`${resource.uri}\` | ${resource.purpose} |`).join('\n')}

## Validation Contract
- No Okta fact without Oktanaut tool grounding.
- Training knowledge is forbidden for Okta-specific claims.
- Confidence wording must match evidence: >=0.9 = CONFIRMED, 0.75-0.89 = PROBABLE, <0.75 = UNDOCUMENTED, 0 results = UNKNOWN.
- UNKNOWN must be stated explicitly. Never guess past a miss.
- The enforcer gate is binary: if a claim, format, or grounding rule fails, the answer is not ready.

## Output Contract
Every fresh Okta answer must preserve this structure:

${OKTA_ANSWER_REQUIRED_SECTIONS.map((section, index) => `${index + 1}. **${section.label}** — ${section.rule}`).join('\n')}

Hard format rules:
${OKTA_ANSWER_FORMAT_RULES.map((rule) => `- ${rule}`).join('\n')}

## Contextual Extensions
Read these only when the question shape demands them:

| Question shape | Resource |
|---|---|
${CONTEXTUAL_OKTA_SKILL_RESOURCES.map((resource) => `| ${resource.when} | \`${resource.uri}\` |`).join('\n')}
`;
}

export function buildStopHookPrompt(): string {
  return [
    `If this session included any Okta content, review the final answer against ${OKTA_ANSWER_CONTRACT_URI} (${OKTA_ANSWER_CONTRACT_TITLE}).`,
    `The product goals are: ${OKTA_ANSWER_PRODUCT_GOALS.map((goal) => goal.name.toLowerCase()).join(', ')}.`,
    'Approve only when ALL of these are true:',
    '(1) every factual Okta claim is grounded in oktanaut tool output, not training knowledge alone;',
    '(2) confidence wording matches the evidence: >=0.9=CONFIRMED, 0.75-0.89=PROBABLE, <0.75=UNDOCUMENTED, 0 results=UNKNOWN;',
    '(3) UNKNOWN is stated explicitly when tools returned no result;',
    '(4) the answer preserves the presentation contract: Statement, Key Facts, What to Do, metadata footer below ---, and the cite-my-reasons closing;',
    '(5) Known Gaps appears when UNKNOWN claims exist, and a derived table appears when 2+ derivations are stated;',
    `(6) the copy-paste-safe body does not use internal terms like ${OKTA_ANSWER_INTERNAL_TERMS.join(', ')}.`,
    'Return "approve" if compliant or if no Okta content was answered.',
    'Return "block" with named contract violations and the missing or malformed section otherwise.',
  ].join(' ');
}
