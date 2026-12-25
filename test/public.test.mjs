// Contract §2.1 and §6: what the public address exposes, and nothing more.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { FakePlatform } from './helpers/fake-platform.mjs';
import { startEngine } from './helpers/engine.mjs';

const TUNNEL = { 'CF-Connecting-IP': '203.0.113.9', 'X-Forwarded-For': '203.0.113.9' };
let fake, bdb;
before(async () => {
  fake = await new FakePlatform().start();
  bdb = await startEngine(fake, {
    env: {
      BDB_SHOP_NAME: 'Tiệm <Giọt> Lành',
      BDB_CONTACT_EMAIL: 'lienhe@giotlanh.example',
      FACEBOOK_APP_ID: 'fb-app',
      FACEBOOK_APP_SECRET: 'fb-secret',
    },
  });
});
after(async () => {
  await bdb?.stop();
  await fake?.stop();
});

for (const path of ['/privacy', '/terms', '/data-deletion']) {
  test(`${path} is public HTML carrying the shop name (escaped) and contact email`, async () => {
    const r = await fetch(bdb.url + path, { headers: TUNNEL });
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-type'), /text\/html; charset=utf-8/);
    const html = await r.text();
    assert.ok(html.includes('Tiệm &lt;Giọt&gt; Lành'));
    assert.ok(!html.includes('<Giọt>'));
    assert.ok(html.includes('lienhe@giotlanh.example'));
  });
}

test('a wrong media code, a traversal attempt or no code at all is 404', async () => {
  for (const p of ['/media/', '/media/ma-sai', '/media/ma-sai.mp4', '/media/..%2F..%2Fsecret.mp4']) {
    const r = await fetch(bdb.url + p, { headers: TUNNEL });
    assert.equal(r.status, 404, p);
  }
  // encoded dot segments are either an unknown code or fall to the control guard
  assert.ok([403, 404].includes((await fetch(bdb.url + '/media/%2e%2e/secret', { headers: TUNNEL })).status));
});

test('public routes do not accept writes and do not leak control routes', async () => {
  const r = await fetch(bdb.url + '/privacy', { method: 'POST', headers: TUNNEL });
  assert.equal(r.status, 403);
  const c = await fetch(bdb.url + '/auth-result?state=x', { headers: TUNNEL });
  assert.equal(c.status, 403);
});

async function lockMediaForReadError(filePath) {
  if (process.platform !== 'win32') {
    chmodSync(filePath, 0o000);
    return async () => chmodSync(filePath, 0o600);
  }
  const ps = spawn(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      "$p = $env:LOCK_FILE; $fs = [System.IO.File]::Open($p, 'Open', 'ReadWrite', 'ReadWrite'); $fs.Lock(0, 64); [Console]::Out.WriteLine('LOCKED'); [Console]::Out.Flush(); [Console]::In.ReadLine() | Out-Null; $fs.Unlock(0, 64); $fs.Close()",
    ],
    { env: { ...process.env, LOCK_FILE: filePath }, stdio: ['pipe', 'pipe', 'pipe'] }
  );
  await new Promise((resolve, reject) => {
    let out = '';
    ps.stdout.on('data', (d) => {
      out += d;
      if (out.includes('LOCKED')) resolve();
    });
    ps.once('exit', (c) => reject(new Error(`locker exited early (${c}): ${out}`)));
  });
  return async () => {
    ps.stdin.end('\n');
    await new Promise((r) => (ps.exitCode !== null ? r() : ps.once('exit', r)));
  };
}

test('a ReadStream error while serving /media/<code> (full or ranged) never crashes the engine', async () => {
  const broken = join(bdb.mediaRoot, 'loi-doc.mp4');
  writeFileSync(broken, Buffer.alloc(256, 0x41));
  let unlock = null;
  fake.routes = [];
  fake.on('graph.facebook.com', 'POST', '/v25.0/page-1/video_stories', (req) => {
    if (req.query.get('upload_phase') === 'start') {
      return { json: { video_id: 'vid-err', upload_url: 'https://rupload.facebook.com/video-upload/v25.0/vid-err' } };
    }
    return { json: { success: true, post_id: 'story-err' } };
  });
  fake.on('rupload.facebook.com', 'POST', '/video-upload/v25.0/vid-err', async (req) => {
    const mediaUrl = req.headers.file_url;
    unlock = await lockMediaForReadError(broken);
    try {
      await fetch(mediaUrl, { headers: TUNNEL }).then((r) => r.arrayBuffer()).catch(() => {});
      await fetch(mediaUrl, { headers: { ...TUNNEL, Range: 'bytes=0-31' } }).then((r) => r.arrayBuffer()).catch(() => {});
    } finally {
      await unlock();
      unlock = null;
    }
    return { json: { success: true } };
  });
  fake.on('graph.facebook.com', 'GET', '/v25.0/vid-err', () => ({ json: { status: { video_status: 'ready' } } }));

  try {
    const r = await bdb.call('POST', '/post', {
      provider: 'facebook',
      integration: { id: 'page-1', accessToken: 'PAGE_TOKEN', profile: 'shop1' },
      post: { message: '', settings: { post_type: 'story' }, media: [{ type: 'video', path: broken }] },
    });
    assert.equal(r.status, 200);
    assert.equal(bdb.proc.exitCode, null);
    const health = await fetch(bdb.url + '/health');
    assert.equal(health.status, 200);
    assert.equal((await health.json()).ok, true);
  } finally {
    if (unlock) await unlock();
  }
});
