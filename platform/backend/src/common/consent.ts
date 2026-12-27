export type InboundConsentClassification = 'OPT_OUT' | 'OPT_IN' | 'HELP' | 'STANDARD';

export const OPT_OUT_KEYWORDS = new Set([
  'STOP', 'STOPALL', 'UNSUBSCRIBE', 'CANCEL', 'END', 'QUIT',
]);
export const OPT_IN_KEYWORDS = new Set([
  'START', 'YES', 'UNSTOP', 'SUBSCRIBE',
]);
export const HELP_KEYWORDS = new Set(['HELP', 'INFO']);

/** Classify the first keyword, ignoring case, whitespace, and punctuation. */
export function classifyInboundSms(body: string): InboundConsentClassification {
  const tokens = String(body ?? '')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  const first = tokens[0] ?? '';
  const compact = tokens.join('');
  if (OPT_OUT_KEYWORDS.has(first) || OPT_OUT_KEYWORDS.has(compact)) return 'OPT_OUT';
  if (OPT_IN_KEYWORDS.has(first) || OPT_IN_KEYWORDS.has(compact)) return 'OPT_IN';
  if (HELP_KEYWORDS.has(first) || HELP_KEYWORDS.has(compact)) return 'HELP';
  return 'STANDARD';
}
