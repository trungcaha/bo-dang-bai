// TEST HARNESS ONLY: starts the built Bo dang bai (dist/server.js) the
// way MUSE does (node + env vars), with netshim preloaded so every platform
// call lands on the FakePlatform of the test.
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';

const root = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
// BDB_TEST_BUNDLE runs the suite against a packaged copy (build/bo-dang-bai/dist/server.js).
export const BUNDLE = process.env.BDB_TEST_BUNDLE || join(root, 'dist', 'server.js');
const NETSHIM = join(root, 'test', 'helpers', 'netshim.cjs');

export const TUNNEL_HEADERS = ['CF-Connecting-IP', 'CF-Ray', 'X-Forwarded-For', 'X-Forwarded-Host', 'X-Real-IP', 'Forwarded'];

async function freePort() {
  const srv = net.createServer();
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const { port } = srv.address();
  await new Promise((r) => srv.close(r));
  return port;
}

/**
 * opts.env: extra env (app keys...). FRONTEND_URL defaults to the engine's own
 * loopback URL so /media links handed to the fake platform can be fetched.
 * Pass FRONTEND_URL: '' to start without a public address.
 */
export async function startEngine(fake, opts = {}) {
  const port = await freePort();
  const url = `http://127.0.0.1:${port}`;
  const mediaRoot = opts.mediaRoot || mkdtempSync(join(tmpdir(), 'bdb-media-'));
  const key = randomBytes(16).toString('hex');
  const healthToken = randomBytes(12).toString('hex');
  const env = {
    SystemRoot: process.env.SystemRoot || '',
    PATH: process.env.PATH || '',
    TEMP: process.env.TEMP || '',
    TMP: process.env.TMP || '',
    FAKE_PORT: String(fake.port),
    DISABLE_SSRF_PROTECTION: 'true', // the fake platform lives on 127.0.0.1
    BDB_PORT: String(port),
    BDB_SESSION_KEY: key,
    BDB_HEALTH_TOKEN: healthToken,
    BDB_MEDIA_ROOT: mediaRoot,
    BDB_SHOP_NAME: 'Tiệm Giọt Lành',
    BDB_CONTACT_EMAIL: 'lienhe@giotlanh.example',
    BDB_POLL_MS: '5',
    FRONTEND_URL: url,
    ...(opts.env || {}),
  };
  for (const [k, v] of Object.entries(env)) if (v === undefined) delete env[k];

  const proc = spawn(process.execPath, ['-r', NETSHIM, BUNDLE], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  proc.stdout.on('data', (d) => (output += d));
  proc.stderr.on('data', (d) => (output += d));
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`engine did not start:\n${output}`)), 15000);
    proc.stdout.on('data', () => {
      if (output.includes('BDB_READY')) {
        clearTimeout(timer);
        resolve();
      }
    });
    proc.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`engine exited ${code}:\n${output}`));
    });
  });

  const engine = {
    url,
    port,
    key,
    healthToken,
    mediaRoot,
    proc,
    get output() {
      return output;
    },
    /** Control call with the session key. Returns {status, body, headers}. */
    async call(method, path, body, headers = {}) {
      const r = await fetch(url + path, {
        method,
        headers: { 'content-type': 'application/json', 'X-Bdb-Session': key, ...headers },
        body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
      });
      const text = await r.text();
      let parsed = text;
      try {
        parsed = JSON.parse(text);
      } catch {}
      return { status: r.status, body: parsed, headers: r.headers };
    },
    async get(path, headers = {}) {
      const r = await fetch(url + path, { headers });
      return { status: r.status, headers: r.headers, buffer: Buffer.from(await r.arrayBuffer()) };
    },
    async stop() {
      proc.removeAllListeners('exit');
      proc.kill();
      await new Promise((r) => (proc.exitCode !== null ? r() : proc.once('exit', r)));
      if (!opts.mediaRoot) rmSync(mediaRoot, { recursive: true, force: true });
    },
  };
  return engine;
}
