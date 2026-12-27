import { classifyInboundSms } from './consent';
import { OTP_REDACTED, redactOtpEmail, redactOtpMessage } from './otp-privacy';

describe('consent classification', () => {
  it.each([
    ['STOP', 'OPT_OUT'],
    ['  stop! please', 'OPT_OUT'],
    ['UNSUBSCRIBE now', 'OPT_OUT'],
    ['START', 'OPT_IN'],
    ['yes, continue', 'OPT_IN'],
    ['HELP', 'HELP'],
    ['your order 123', 'STANDARD'],
  ] as const)('classifies %s', (body, expected) => {
    expect(classifyInboundSms(body)).toBe(expected);
  });
});

describe('OTP privacy redaction', () => {
  it('redacts SMS history without changing ordinary messages', () => {
    expect(redactOtpMessage({ kind: 'OTP', body: 'secret' }).body).toBe(OTP_REDACTED);
    expect(redactOtpMessage({ kind: 'SMS', body: 'hello' }).body).toBe('hello');
  });

  it('redacts linked email content', () => {
    const row = redactOtpEmail({ otpChallengeId: 'challenge', text: 'secret', html: '<b>secret</b>' });
    expect(row.text).toBe(OTP_REDACTED);
    expect(row.html).toBeNull();
    expect(redactOtpEmail({ otpChallengeId: null, text: 'hello', html: '<b>hello</b>' }).text).toBe('hello');
  });
});
