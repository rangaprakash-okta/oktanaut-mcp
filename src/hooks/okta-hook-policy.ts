import {
  OKTA_ANSWER_CLOSING_INVITE,
  OKTA_ANSWER_INTERNAL_TERMS,
} from '../okta-answer-contract';

const OKTA_ANSWER_TRIGGER_PATTERNS = [
  /\bokta\b/i,
  /\bokta[_-][a-z0-9]/i,
  /\bterraform-provider-okta\b/i,
  /\bssws\b/i,
  /\be000\d{4}\b/i,
  /\bidentity engine\b/i,
  /\bworkforce identity\b/i,
  /\blogin_hint\b/i,
  /\bacr_values\b/i,
  /\blocales?\b/i,
  /\bclient[ _-]?id\b/i,
  /\bsign[- ]in widget\b/i,
  /\boauth\b/i,
  /\boidc\b/i,
  /\bsaml\b/i,
  /\bbrand(?:ing|s)?\b/i,
  /\bcustom domain\b/i,
] as const;

const NON_PRODUCT_PATTERNS = [
  /\boktanaut\b/i,
  /\bclaude code\b/i,
  /\bhook(?:s)?\b/i,
  /\brepo(?:sitory)?\b/i,
  /\bcode ?base\b/i,
  /\bbranch\b/i,
  /\bcommit\b/i,
  /\bpush\b/i,
  /\bmerge\b/i,
  /\bsetup(?:\.ts)?\b/i,
  /\btest(?:s)?\b/i,
  /\bfile(?:s)?\b/i,
  /\bpath\b/i,
  /\/Users\//,
  /\bsrc\/[a-z0-9/_-]+\.[a-z]+/i,
  /\btests?\/[a-z0-9/_-]+\.[a-z]+/i,
  /\brouter\b/i,
  /\bwifi\b/i,
  /\bopenwrt\b/i,
  /\bfirmware\b/i,
  /\bnetwork(?:ing)?\b/i,
] as const;

const UNKNOWN_PATTERNS = [
  /\bunknown\b/i,
  /\bcannot confirm\b/i,
  /\bdon't have a grounded source\b/i,
  /\bno grounded source\b/i,
] as const;

const CLARIFYING_PATTERNS = [
  /\bwhat do you need from this case\b/i,
  /\bwhich engine\b/i,
  /\bcan you clarify\b/i,
  /\bwhat are you trying to\b/i,
  /\bwhat do you want\b/i,
  /\bdo you want a customer reply\b/i,
  /\boktanaut is starting up\b/i,
  /\btry again in a moment\b/i,
] as const;

export interface OktaStopGuardInput {
  lastAssistantMessage?: string | null;
}

export interface OktaStopGuardResult {
  decision: 'approve' | 'block';
  reason?: string;
  violations: string[];
}

export function isLikelyOktaAnswer(message: string): boolean {
  if (!message.trim()) return false;

  const hasOktaTrigger = OKTA_ANSWER_TRIGGER_PATTERNS.some((pattern) => pattern.test(message));
  if (!hasOktaTrigger) return false;

  return !NON_PRODUCT_PATTERNS.some((pattern) => pattern.test(message));
}

function splitAnswerFooter(message: string): { body: string; footer: string | null } {
  const lines = message.replaceAll('\r\n', '\n').split('\n');
  const separatorIndex = lines.findIndex((line) => line.trim() === '---');
  if (separatorIndex === -1) {
    return { body: message.trim(), footer: null };
  }

  return {
    body: lines.slice(0, separatorIndex).join('\n').trim(),
    footer: lines.slice(separatorIndex + 1).join('\n').trim(),
  };
}

function countWords(text: string): number {
  return text
    .replace(/[`*_>#-]/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean).length;
}

function isClarifyingOrRecoveryMessage(message: string): boolean {
  if (CLARIFYING_PATTERNS.some((pattern) => pattern.test(message))) {
    return true;
  }

  const compact = message.trim();
  return !compact.includes('---') && compact.includes('?') && countWords(compact) <= 80;
}

export function evaluateOktaStopGuard({
  lastAssistantMessage,
}: OktaStopGuardInput): OktaStopGuardResult {
  const message = (lastAssistantMessage ?? '').trim();
  if (!message) {
    return { decision: 'approve', violations: [] };
  }

  if (isClarifyingOrRecoveryMessage(message)) {
    return { decision: 'approve', violations: [] };
  }

  if (!isLikelyOktaAnswer(message)) {
    return { decision: 'approve', violations: [] };
  }

  const { body, footer } = splitAnswerFooter(message);
  const violations: string[] = [];

  if (!footer) {
    violations.push('Missing metadata footer separator (---).');
  } else if (!/^Sources:/im.test(footer)) {
    violations.push('Missing Sources footer.');
  }

  if (!/\bWhat to Do\b/i.test(body) && countWords(body) > 80) {
    violations.push('Missing What to Do section.');
  }

  if (UNKNOWN_PATTERNS.some((pattern) => pattern.test(message)) && !/\bKnown Gaps\b/i.test(body)) {
    violations.push('Missing Known Gaps section for UNKNOWN content.');
  }

  const internalTermsInBody = OKTA_ANSWER_INTERNAL_TERMS.filter((term) => (
    new RegExp(`\\b${term}\\b`, 'i').test(body)
  ));
  if (internalTermsInBody.length > 0) {
    violations.push(`Internal terms leaked into the main body: ${internalTermsInBody.join(', ')}.`);
  }

  if (!message.includes(OKTA_ANSWER_CLOSING_INVITE)) {
    violations.push('Missing cite-my-reasons closing.');
  }

  if (violations.length === 0) {
    return { decision: 'approve', violations: [] };
  }

  return {
    decision: 'block',
    reason: violations.join(' '),
    violations,
  };
}
