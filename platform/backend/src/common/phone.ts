/**
 * Canonical phone identity used by the platform and mirrored by Android.
 *
 * International input must be explicit (+ or 00), or use the full country-code
 * form. Bangladesh local numbers are accepted because they are the gateway's
 * primary deployment market. Other bare national numbers are rejected rather
 * than guessed.
 */
const E164 = /^\+[1-9]\d{7,14}$/;
const BD_LOCAL = /^01[3-9]\d{8}$/;
const BD_NATIONAL_WITHOUT_TRUNK_ZERO = /^1[3-9]\d{8}$/;

export function normalizePhone(raw: string): string | null {
  if (typeof raw !== 'string') return null;
  const value = raw.trim();
  if (!value || /[A-Za-z]/.test(value)) return null;
  if (!/^(?:\+|00)?[0-9\s().-]+$/.test(value)) return null;

  const digits = value.replace(/\D/g, '');
  if (!digits) return null;

  if (value.startsWith('+')) {
    const candidate = `+${digits}`;
    return E164.test(candidate) ? candidate : null;
  }

  if (value.startsWith('00')) {
    const candidate = `+${digits.slice(2)}`;
    return E164.test(candidate) ? candidate : null;
  }

  // Full international form without a plus, e.g. 8801711000101.
  if (digits.startsWith('880')) {
    const candidate = `+${digits}`;
    return E164.test(candidate) ? candidate : null;
  }

  // Bangladesh local and national forms, with the trunk zero removed.
  if (BD_LOCAL.test(digits)) return `+880${digits.slice(1)}`;
  if (BD_NATIONAL_WITHOUT_TRUNK_ZERO.test(digits)) return `+880${digits}`;

  return null;
}

export function isValidPhone(raw: string): boolean {
  return normalizePhone(raw) !== null;
}
