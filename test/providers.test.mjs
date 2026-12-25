// Contract §4 GET /providers: the 16 platforms load and report missing keys.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { FakePlatform } from './helpers/fake-platform.mjs';
import { startEngine } from './helpers/engine.mjs';

const GRID = [
  'x', 'linkedin', 'linkedin-page', 'reddit', 'instagram', 'instagram-standalone', 'facebook', 'threads',
  'youtube', 'gmb', 'pinterest', 'discord', 'telegram', 'wordpress', 'skool', 'tumblr',
];

const running = [];
after(async () => {
  for (const s of running) await s.stop();
});

async function providers(env) {
  const fake = await new FakePlatform().start();
  const bdb = await startEngine(fake, { env });
  running.push(bdb, fake);
  const r = await bdb.call('GET', '/providers');
  assert.equal(r.status, 200);
  return r.body.providers;
}

test('lists the 16 grid platforms in Postiz grid order, with their connect kind', async () => {
  const list = await providers({});
  assert.deepEqual(list.map((p) => p.identifier), GRID);
  const kinds = Object.fromEntries(list.map((p) => [p.identifier, p.kind]));
  assert.equal(kinds.telegram, 'bot');
  assert.equal(kinds.wordpress, 'form');
  assert.equal(kinds.skool, 'cookie');
  for (const id of GRID.filter((i) => !['telegram', 'wordpress', 'skool'].includes(i))) assert.equal(kinds[id], 'oauth', id);

  const byId = Object.fromEntries(list.map((p) => [p.identifier, p]));
  assert.equal(byId.facebook.name, 'Facebook Page');
  assert.equal(byId.facebook.isBetweenSteps, true);
  assert.equal(byId.youtube.isBetweenSteps, true);
  assert.equal(byId.x.isBetweenSteps, false);
  assert.equal(byId.threads.refreshCron, true);
  assert.equal(byId.facebook.refreshCron, false);
  assert.deepEqual(byId.wordpress.customFields.map((f) => f.key), ['domain', 'username', 'password']);
  assert.equal(byId.wordpress.customFields[2].type, 'password');
  assert.equal(byId.facebook.customFields, null);
});

test('readiness follows the App keys passed as env; Google keys serve YouTube and GMB', async () => {
  const list = await providers({
    FACEBOOK_APP_ID: 'a', FACEBOOK_APP_SECRET: 'b', YOUTUBE_CLIENT_ID: 'c', YOUTUBE_CLIENT_SECRET: 'd',
    TELEGRAM_TOKEN: '1:x', REDDIT_CLIENT_ID: 'only-id',
  });
  const byId = Object.fromEntries(list.map((p) => [p.identifier, p]));
  for (const id of ['facebook', 'instagram', 'youtube', 'gmb', 'telegram', 'wordpress', 'skool']) {
    assert.equal(byId[id].ready, true, id);
    assert.deepEqual(byId[id].missingEnv, [], id);
  }
  assert.equal(byId.reddit.ready, false);
  assert.deepEqual(byId.reddit.missingEnv, ['REDDIT_CLIENT_SECRET']);
  assert.deepEqual(byId.discord.missingEnv, ['DISCORD_CLIENT_ID', 'DISCORD_CLIENT_SECRET', 'DISCORD_BOT_TOKEN_ID']);
  assert.deepEqual(byId.x.missingEnv, ['X_API_KEY', 'X_API_SECRET']);
});

test('an OAuth platform with keys but no public address is not ready', async () => {
  const list = await providers({ FACEBOOK_APP_ID: 'a', FACEBOOK_APP_SECRET: 'b', FRONTEND_URL: undefined });
  const fb = list.find((p) => p.identifier === 'facebook');
  assert.equal(fb.ready, false);
  assert.deepEqual(fb.missingEnv, ['FRONTEND_URL']);
  assert.equal(list.find((p) => p.identifier === 'wordpress').ready, true);
});
