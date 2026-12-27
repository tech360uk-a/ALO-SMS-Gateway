export const OTP_REDACTED = '[REDACTED]';
export const OTP_DELIVERY_PLACEHOLDER =
  'Verification code queued in the restricted OTP delivery workflow.';

/** General SMS history must never return an OTP delivery body. */
export function redactOtpMessage<T extends { kind?: string | null; body?: string | null }>(
  row: T,
): T {
  if (row.kind !== 'OTP') return row;
  return { ...row, body: OTP_REDACTED } as T;
}

/** General email history must never return an OTP delivery body. */
export function redactOtpEmail<
  T extends { otpChallengeId?: string | null; text?: string | null; html?: string | null },
>(row: T): T {
  if (!row.otpChallengeId) return row;
  return { ...row, text: OTP_REDACTED, html: null } as T;
}
