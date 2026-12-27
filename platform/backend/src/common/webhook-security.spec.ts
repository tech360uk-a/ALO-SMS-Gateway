import { isPublicIpAddress, parseSafeWebhookUrl } from './webhook-security';

describe('webhook destination safeguards', () => {
  it('accepts public HTTPS destinations and rejects local or credentialed URLs', () => {
    expect(parseSafeWebhookUrl('https://hooks.example.com/path').hostname).toBe('hooks.example.com');
    expect(() => parseSafeWebhookUrl('http://hooks.example.com')).toThrow();
    expect(() => parseSafeWebhookUrl('https://user:pass@hooks.example.com')).toThrow();
    expect(() => parseSafeWebhookUrl('https://localhost/hook')).toThrow();
    expect(() => parseSafeWebhookUrl('https://127.0.0.1/hook')).not.toThrow();
  });

  it('rejects private, loopback, link-local, multicast and mapped addresses', () => {
    for (const ip of [
      '127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.1.1',
      '169.254.169.254', '100.64.0.1', '224.0.0.1',
      '::1', 'fc00::1', 'fe80::1', 'ff02::1', '::ffff:127.0.0.1',
    ]) {
      expect(isPublicIpAddress(ip)).toBe(false);
    }
    expect(isPublicIpAddress('8.8.8.8')).toBe(true);
    expect(isPublicIpAddress('2606:4700:4700::1111')).toBe(true);
    expect(isPublicIpAddress('not-an-ip')).toBe(false);
  });
});
