import { lookup } from 'dns';
import { BlockList, isIP } from 'net';
import { request as httpsRequest } from 'https';
import { URL } from 'url';

const blockedIpv4 = new BlockList();
const blockedIpv6 = new BlockList();
// IPv4 non-public/reserved ranges, including carrier NAT and documentation.
for (const [network, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10],
  ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16],
  ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24],
  ['224.0.0.0', 4], ['240.0.0.0', 4],
] as const) blockedIpv4.addSubnet(network, prefix, 'ipv4');
// IPv6 loopback, unique-local, link-local, multicast, documentation and
// transition/mapping ranges which could conceal a non-public destination.
for (const [network, prefix] of [
  ['::', 128], ['::1', 128], ['::ffff:0:0', 96], ['64:ff9b::', 96],
  ['64:ff9b:1::', 48], ['100::', 64], ['2001:db8::', 32],
  ['fc00::', 7], ['fe80::', 10], ['ff00::', 8],
] as const) blockedIpv6.addSubnet(network, prefix, 'ipv6');

export function isPublicIpAddress(address: string): boolean {
  const family = isIP(address);
  if (!family) return false;
  return family === 4
    ? !blockedIpv4.check(address, 'ipv4')
    : !blockedIpv6.check(address, 'ipv6');
}

export function parseSafeWebhookUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error('Invalid webhook URL');
  }
  if (
    url.protocol !== 'https:' ||
    url.username || url.password ||
    !url.hostname ||
    url.hostname.toLowerCase() === 'localhost' ||
    url.hostname.endsWith('.localhost') ||
    url.hostname === '0.0.0.0' ||
    url.hostname === '::1'
  ) {
    throw new Error('Webhook URL must be HTTPS and must not use credentials or a local hostname');
  }
  return url;
}

export async function assertPublicWebhookUrl(raw: string): Promise<URL> {
  const url = parseSafeWebhookUrl(raw);
  const hostname = url.hostname.replace(/^\[|\]$/g, '');
  if (isIP(hostname)) {
    if (!isPublicIpAddress(hostname)) throw new Error('Webhook target is not a public address');
    return url;
  }
  const addresses = await new Promise<string[]>((resolve, reject) => {
    lookup(hostname, { all: true, verbatim: true }, (err, result) => {
      if (err) reject(err);
      else resolve(result.map((entry) => entry.address));
    });
  });
  if (!addresses.length || addresses.some((address) => !isPublicIpAddress(address))) {
    throw new Error('Webhook hostname resolves to a non-public or ambiguous address');
  }
  return url;
}

export interface WebhookResponse {
  status: number;
  body: string;
}

/**
 * HTTPS request with a validating lookup callback. The callback runs for the
 * actual socket connection, closing the DNS-rebinding gap between validation
 * and fetch. Redirects are deliberately not followed.
 */
export function requestPublicWebhook(
  rawUrl: string,
  init: { body: string; headers: Record<string, string>; timeoutMs?: number },
): Promise<WebhookResponse> {
  return new Promise((resolve, reject) => {
    let url: URL;
    try {
      url = parseSafeWebhookUrl(rawUrl);
    } catch (err) {
      reject(err);
      return;
    }
    const timeoutMs = Math.min(Math.max(init.timeoutMs ?? 10_000, 1_000), 30_000);
    let settled = false;
    const fail = (err: Error) => {
      if (!settled) {
        settled = true;
        reject(err);
      }
    };
    const req = httpsRequest(
      url,
      {
        method: 'POST',
        headers: { ...init.headers, 'content-length': String(Buffer.byteLength(init.body)) },
        rejectUnauthorized: true,
        servername: url.hostname.replace(/^\[|\]$/g, ''),
        lookup: (hostname, options, callback) => {
          lookup(hostname, { ...options, all: true, verbatim: true }, (err, addresses) => {
            if (err) {
              callback(err, '', 0);
              return;
            }
            const safe = addresses.filter((entry) => isPublicIpAddress(entry.address));
            if (!safe.length || safe.length !== addresses.length) {
              callback(new Error('Webhook DNS returned a non-public address'), '', 0);
              return;
            }
            if (options.all) callback(null, safe);
            else callback(null, safe[0].address, safe[0].family);
          });
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > 64 * 1024) {
            res.destroy(new Error('Webhook response body too large'));
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => {
          if (settled) return;
          settled = true;
          resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') });
        });
        res.on('error', fail);
      },
    );
    req.setTimeout(timeoutMs, () => req.destroy(new Error('Webhook request timed out')));
    req.on('error', fail);
    req.end(init.body);
  });
}
