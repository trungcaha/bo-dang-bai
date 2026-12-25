// Launch settings (contract §1). MUSE passes everything as env vars and
// restarts the engine whenever one of them changes.
import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';

export type Config = {
  port: number;
  sessionKey: string;
  healthToken: string;
  mediaRoot: string;
  shopName: string;
  contactEmail: string;
  publicUrl: string;
  pollMs: number;
  stateTtlMs: number;
  mediaTtlMs: number;
  postTimeoutMs: number;
};

export function readConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const mediaRoot = env.BDB_MEDIA_ROOT ? resolve(env.BDB_MEDIA_ROOT) : '';
  return {
    port: Number(env.BDB_PORT ?? 5310),
    sessionKey: env.BDB_SESSION_KEY || randomBytes(24).toString('hex'),
    healthToken: env.BDB_HEALTH_TOKEN || randomBytes(16).toString('hex'),
    mediaRoot,
    shopName: env.BDB_SHOP_NAME || '',
    contactEmail: env.BDB_CONTACT_EMAIL || '',
    publicUrl: (env.FRONTEND_URL || '').replace(/\/+$/, ''),
    // Tuning knobs, not part of the contract (tests shorten them).
    pollMs: Number(env.BDB_POLL_MS || 10_000),
    stateTtlMs: Number(env.BDB_STATE_TTL_MS || 60 * 60 * 1000),
    mediaTtlMs: Number(env.BDB_MEDIA_TTL_MS || 24 * 60 * 60 * 1000),
    postTimeoutMs: Number(env.BDB_POST_TIMEOUT_MS || 25 * 60 * 1000),
  };
}
