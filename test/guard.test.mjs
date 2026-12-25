// Contract §1, §2: loopback only, /health is public, control routes need the
// session key and refuse anything that came through a tunnel.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { networkInterfaces } from 'node:os';
import { FakePlatform } from './helpers/fake-platform.mjs';
import { startEngine, TUNNEL_HEADERS } from './helpers/engine.mjs';

let fake, bdb;
before(async () => {
  fake = await new FakePlatform().start();
  bdb = await startEngine(fake);
});
after(async () => {
  await bdb?.stop();
  await fake?.stop();
});

test('health is public, even through a tunnel, and returns the launch health token', async () => {
  const r = await fetch(bdb.url + '/health', { headers: { 'CF-Connecting-IP': '1.2.3.4' } });
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { ok: true, service: 'bo-dang-bai', contract: 1, healthToken: bdb.healthToken });
});

test('listens on loopback only', async (t) => {
  const lan = Object.values(networkInterfaces())
    .flat()
    .find((i) => i && i.family === 'IPv4' && !i.internal);
  if (!lan) return t.skip('no LAN address on this machine');
  await assert.rejects(fetch(`http://${lan.address}:${bdb.port}/health`, { signal: AbortSignal.timeout(3000) }));
});

test('control route without or with a wrong session key is forbidden', async () => {
  for (const headers of [{}, { 'X-Bdb-Session': 'sai' }]) {
    const r = await fetch(bdb.url + '/providers', { headers });
    assert.equal(r.status, 403);
    assert.equal((await r.json()).error.kind, 'forbidden');
  }
});

for (const name of TUNNEL_HEADERS) {
  test(`control route carrying ${name} is forbidden even with the right session key`, async () => {
    const r = await bdb.call('GET', '/providers', undefined, { [name]: '198.51.100.7' });
    assert.equal(r.status, 403);
    assert.equal(r.body.error.kind, 'forbidden');
  });
}

test('unknown control path is not-found', async () => {
  const r = await bdb.call('GET', '/khong-co');
  assert.equal(r.status, 404);
  assert.equal(r.body.error.kind, 'not-found');
});

test('broken JSON body is invalid-request', async () => {
  const r = await bdb.call('POST', '/auth-url', '{khong phai json');
  assert.equal(r.status, 400);
  assert.equal(r.body.error.kind, 'invalid-request');
});
