import { Agent, Dispatcher, buildConnector } from 'undici';
import axios, { AxiosInstance } from 'axios';
import dns from 'node:dns';
import net from 'node:net';
import http from 'node:http';
import https from 'node:https';
import { isBlockedIp } from './webhook.url.validator';

function normalizeHostname(raw: string): string {
  let host = String(raw || '').trim();
  if (host.startsWith('[') && host.endsWith(']')) {
    host = host.slice(1, -1);
  }
  const zoneIdx = host.indexOf('%');
  if (zoneIdx !== -1) {
    host = host.slice(0, zoneIdx);
  }
  return host.toLowerCase();
}

function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split('.');
  if (parts.length !== 4) return true;
  const nums = parts.map((p) => (/^\d+$/.test(p) ? Number(p) : -1));
  if (nums.some((n) => n < 0 || n > 255)) return true;
  const [a, b, c] = nums;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true; // 192.0.0.0/24, 192.0.2.0/24
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15
  if (a === 198 && b === 51 && c === 100) return true; // 198.51.100.0/24
  if (a === 203 && b === 0 && c === 113) return true; // 203.0.113.0/24
  if (a >= 224) return true; // multicast + reserved + broadcast
  return false;
}

function parseIpv6Groups(ip: string): number[] | null {
  let working = ip;
  const lastColon = working.lastIndexOf(':');
  if (lastColon !== -1 && working.slice(lastColon + 1).includes('.')) {
    const v4Part = working.slice(lastColon + 1);
    const octets = v4Part.split('.');
    if (octets.length !== 4) return null;
    const nums = octets.map((o) => (/^\d+$/.test(o) ? Number(o) : -1));
    if (nums.some((n) => n < 0 || n > 255)) return null;
    const hi = ((nums[0] << 8) | nums[1]).toString(16);
    const lo = ((nums[2] << 8) | nums[3]).toString(16);
    working = `${working.slice(0, lastColon)}:${hi}:${lo}`;
  }

  const dblParts = working.split('::');
  if (dblParts.length > 2) return null;

  const parseSide = (side: string): number[] | null => {
    if (!side) return [];
    const tokens = side.split(':');
    const out: number[] = [];
    for (const tok of tokens) {
      if (!/^[0-9a-f]{1,4}$/i.test(tok)) return null;
      out.push(parseInt(tok, 16));
    }
    return out;
  };

  if (dblParts.length === 1) {
    const full = parseSide(dblParts[0]);
    return full && full.length === 8 ? full : null;
  }

  const left = parseSide(dblParts[0]);
  const right = parseSide(dblParts[1]);
  if (!left || !right || left.length + right.length >= 8) return null;
  const zeros = new Array(8 - left.length - right.length).fill(0);
  return [...left, ...zeros, ...right];
}

function wordsToIpv4(hi: number, lo: number): string {
  return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
}

export function isPrivateIp(rawHost: string): boolean {
  const host = normalizeHostname(rawHost);
  if (!host) return true;
  if (host === 'localhost' || host.endsWith('.localhost')) return true;

  const family = net.isIP(host);
  if (family === 4) {
    return isPrivateIpv4(host) || isBlockedIp(host);
  }
  if (family === 6) {
    const g = parseIpv6Groups(host);
    if (!g) return true;
    if (g.every((v) => v === 0)) return true; // ::/128
    if (g.slice(0, 7).every((v) => v === 0) && g[7] === 1) return true; // ::1/128
    if ((g[0] & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local
    if ((g[0] & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
    if ((g[0] & 0xffc0) === 0xfec0) return true; // fec0::/10 site-local
    if ((g[0] & 0xff00) === 0xff00) return true; // ff00::/8 multicast
    if (g[0] === 0x2001 && g[1] === 0x0db8) return true; // 2001:db8::/32
    if (g[0] === 0x0100 && g[1] === 0 && g[2] === 0 && g[3] === 0) return true; // 100::/64

    // IPv4-mapped ::ffff:0:0/96 (both ::ffff:127.0.0.1 and URL-normalized ::ffff:7f00:1)
    if (
      g[0] === 0 &&
      g[1] === 0 &&
      g[2] === 0 &&
      g[3] === 0 &&
      g[4] === 0 &&
      g[5] === 0xffff
    ) {
      return isPrivateIpv4(wordsToIpv4(g[6], g[7]));
    }
    // IPv4-compatible ::w.x.y.z
    if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0) {
      return isPrivateIpv4(wordsToIpv4(g[6], g[7]));
    }
    // IPv4-translated ::ffff:0:w.x.y.z
    if (
      g[0] === 0 &&
      g[1] === 0 &&
      g[2] === 0 &&
      g[3] === 0 &&
      g[4] === 0xffff &&
      g[5] === 0
    ) {
      return isPrivateIpv4(wordsToIpv4(g[6], g[7]));
    }
    // NAT64 64:ff9b::/96 & 64:ff9b:1::/48
    if (g[0] === 0x0064 && g[1] === 0xff9b) {
      return isPrivateIpv4(wordsToIpv4(g[6], g[7]));
    }
    // 6to4 2002::/16
    if (g[0] === 0x2002) {
      return isPrivateIpv4(wordsToIpv4(g[1], g[2]));
    }

    return isBlockedIp(host);
  }

  return false;
}

function assertSafeTargetHost(rawHost: string): void {
  const host = normalizeHostname(rawHost);
  if (!host || host === 'localhost' || host.endsWith('.localhost')) {
    throw new Error(`Blocked SSRF target host: ${rawHost}`);
  }
  if (net.isIP(host) !== 0 && isPrivateIp(host)) {
    throw new Error(`Blocked private IP: ${host}`);
  }
}

function assertSafeUrl(rawUrl: string | URL, baseUrl?: string | URL): URL {
  const parsed =
    rawUrl instanceof URL
      ? rawUrl
      : baseUrl
      ? new URL(String(rawUrl), baseUrl)
      : new URL(String(rawUrl));
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Blocked non-HTTP protocol: ${parsed.protocol}`);
  }
  assertSafeTargetHost(parsed.hostname);
  return parsed;
}

// Pins DNS resolution: every resolved IP is checked with `isPrivateIp` and
// the caller connects to that same set. Closes the TOCTOU window
// `isSafePublicHttpsUrl` alone leaves open (see GHSA-f7jj-p389-4w45).
function ssrfSafeLookup(
  hostname: string,
  options: any,
  callback: (
    err: NodeJS.ErrnoException | null,
    address: any,
    family?: number
  ) => void
) {
  const cleanHost = normalizeHostname(hostname);
  if (cleanHost === 'localhost' || cleanHost.endsWith('.localhost')) {
    return callback(new Error('Blocked localhost'), '', 0);
  }
  const literalFamily = net.isIP(cleanHost);
  if (literalFamily !== 0) {
    if (isPrivateIp(cleanHost)) {
      return callback(new Error('Blocked IP'), '', 0);
    }
    return options && (options as any).all
      ? callback(null, [{ address: cleanHost, family: literalFamily }] as any, literalFamily)
      : callback(null, cleanHost, literalFamily);
  }

  dns.lookup(cleanHost, options, (err, address: any, family: any) => {
    if (err) return callback(err, '', 0);
    if (Array.isArray(address)) {
      for (const entry of address) {
        if (isPrivateIp(entry.address)) {
          return callback(new Error('Blocked IP'), '', 0);
        }
      }
      return callback(null, address as any, 0);
    }
    if (isPrivateIp(address)) {
      return callback(new Error('Blocked IP'), '', 0);
    }
    callback(null, address, family);
  });
}

const baseConnector = buildConnector({ lookup: ssrfSafeLookup });

class SsrfSafeAgent extends Agent {
  constructor() {
    super({
      maxRedirections: 0,
      connect: (opts, cb) => {
        try {
          assertSafeTargetHost(opts.hostname);
        } catch (err) {
          cb(err as Error, null);
          return;
        }
        baseConnector(opts, cb);
      },
    });
  }

  override dispatch(
    options: Dispatcher.DispatchOptions,
    handler: Dispatcher.DispatchHandlers
  ): boolean {
    let originUrl: URL;
    try {
      originUrl = assertSafeUrl(options.origin as string | URL);
    } catch (err) {
      if (typeof handler.onError === 'function') {
        handler.onError(err as Error);
        return false;
      }
      throw err;
    }

    const wrappedHandler: Dispatcher.DispatchHandlers = {
      ...handler,
      onHeaders(statusCode, rawHeaders, resume, statusText) {
        if (statusCode >= 300 && statusCode < 400 && Array.isArray(rawHeaders)) {
          for (let i = 0; i < rawHeaders.length - 1; i += 2) {
            const key = Buffer.isBuffer(rawHeaders[i])
              ? rawHeaders[i].toString('latin1')
              : String(rawHeaders[i]);
            if (key.toLowerCase() === 'location') {
              const loc = Buffer.isBuffer(rawHeaders[i + 1])
                ? rawHeaders[i + 1].toString('utf8')
                : String(rawHeaders[i + 1]);
              assertSafeUrl(loc, originUrl);
            }
          }
        }
        return handler.onHeaders
          ? handler.onHeaders(statusCode, rawHeaders, resume, statusText)
          : true;
      },
    };

    return super.dispatch(options, wrappedHandler);
  }
}

export const ssrfSafeDispatcher: Agent = new SsrfSafeAgent();

class SsrfSafeHttpAgent extends http.Agent {
  override createConnection(
    options: http.ClientRequestArgs,
    callback?: (err: Error | null, stream: net.Socket) => void
  ): net.Socket {
    const rawHost = String(options.hostname || options.host || '');
    const cleanHost = normalizeHostname(
      rawHost.startsWith('[') ? rawHost.replace(/\]:\d+$/, ']') : rawHost.split(':')[0]
    );
    if (
      !cleanHost ||
      cleanHost === 'localhost' ||
      cleanHost.endsWith('.localhost') ||
      (net.isIP(cleanHost) !== 0 && isPrivateIp(cleanHost))
    ) {
      const err = new Error(`Blocked private IP: ${cleanHost || rawHost}`);
      if (callback) {
        process.nextTick(() => callback(err, undefined as any));
        const dummy = new net.Socket();
        process.nextTick(() => dummy.destroy(err));
        return dummy;
      }
      throw err;
    }
    return super.createConnection(
      { ...(options as any), lookup: ssrfSafeLookup },
      callback as any
    );
  }
}

class SsrfSafeHttpsAgent extends https.Agent {
  override createConnection(
    options: http.ClientRequestArgs,
    callback?: (err: Error | null, stream: net.Socket) => void
  ): net.Socket {
    const rawHost = String(options.hostname || options.host || '');
    const cleanHost = normalizeHostname(
      rawHost.startsWith('[') ? rawHost.replace(/\]:\d+$/, ']') : rawHost.split(':')[0]
    );
    if (
      !cleanHost ||
      cleanHost === 'localhost' ||
      cleanHost.endsWith('.localhost') ||
      (net.isIP(cleanHost) !== 0 && isPrivateIp(cleanHost))
    ) {
      const err = new Error(`Blocked private IP: ${cleanHost || rawHost}`);
      if (callback) {
        process.nextTick(() => callback(err, undefined as any));
        const dummy = new net.Socket();
        process.nextTick(() => dummy.destroy(err));
        return dummy;
      }
      throw err;
    }
    return super.createConnection(
      { ...(options as any), lookup: ssrfSafeLookup },
      callback as any
    );
  }
}

// axios can't use an undici dispatcher, so custom http(s) agents + request and
// redirect hooks enforce identical literal-IP, DNS-pinning, and hop checks.
const ssrfSafeAxios = axios.create({
  httpAgent: new SsrfSafeHttpAgent({ lookup: ssrfSafeLookup } as http.AgentOptions),
  httpsAgent: new SsrfSafeHttpsAgent({
    lookup: ssrfSafeLookup,
  } as https.AgentOptions),
  maxRedirects: 5,
  beforeRedirect: (options: Record<string, any>) => {
    const proto = String(options.protocol || '');
    if (proto && proto !== 'http:' && proto !== 'https:') {
      throw new Error(`Blocked redirect protocol: ${proto}`);
    }
    assertSafeTargetHost(String(options.hostname || options.host || ''));
  },
});

ssrfSafeAxios.interceptors.request.use((config) => {
  const fullUrl = config.baseURL
    ? new URL(config.url || '', config.baseURL)
    : new URL(String(config.url || ''));
  assertSafeUrl(fullUrl);
  return config;
});

// Self-hosters legitimately connect Postiz to WordPress/Mastodon/Lemmy/Listmonk
// instances that live on a private network (e.g. the same Docker network or VPC).
// Setting DISABLE_SSRF_PROTECTION=true opts those deployments out of the IP
// guard. It stays ON by default so the hosted product is protected.
export function getSsrfSafeDispatcher(): Agent | undefined {
  return process.env.DISABLE_SSRF_PROTECTION === 'true'
    ? undefined
    : ssrfSafeDispatcher;
}

export function getSsrfSafeAxios(): AxiosInstance {
  return process.env.DISABLE_SSRF_PROTECTION === 'true' ? axios : ssrfSafeAxios;
}
