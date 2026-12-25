// Contract §4: /auth-url -> login callback on the public address -> /auth-result.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { FakePlatform } from './helpers/fake-platform.mjs';
import { startEngine } from './helpers/engine.mjs';

const PUBLIC = 'https://dang.shop-khach.example';
const FB_SCOPES = ['pages_show_list', 'business_management', 'pages_manage_posts', 'pages_manage_engagement', 'pages_read_engagement', 'read_insights'];
const GRAPH = 'graph.facebook.com';

let fake, bdb;
before(async () => {
  fake = await new FakePlatform().start();
  bdb = await startEngine(fake, {
    env: {
      FRONTEND_URL: PUBLIC,
      FACEBOOK_APP_ID: 'fb-app',
      FACEBOOK_APP_SECRET: 'fb-secret',
      X_API_KEY: 'x-key',
      X_API_SECRET: 'x-secret',
      BDB_STATE_TTL_MS: '1500',
    },
  });
});
after(async () => {
  await bdb?.stop();
  await fake?.stop();
});
beforeEach(() => {
  fake.routes = [];
  fake.requests = [];
  fake.json(GRAPH, 'GET', '/v25.0/oauth/access_token', { access_token: 'FB_USER_TOKEN', expires_in: 5184000 });
  fake.json(GRAPH, 'GET', '/v25.0/me/permissions', { data: FB_SCOPES.map((permission) => ({ permission, status: 'granted' })) });
  fake.json(GRAPH, 'GET', '/v25.0/me', { id: 'fb-user-1', name: 'Chủ shop', picture: { data: { url: 'https://cdn.fb/p.png' } } });
});

/** The customer's browser coming back through the tunnel. */
const callback = (provider, query) =>
  fetch(`${bdb.url}/integrations/social/${provider}?${new URLSearchParams(query)}`, {
    headers: { 'CF-Connecting-IP': '198.51.100.7', 'X-Forwarded-For': '198.51.100.7' },
  });

test('auth-url points the platform back to the public address and returns state + codeVerifier', async () => {
  const r = await bdb.call('POST', '/auth-url', { provider: 'facebook' });
  assert.equal(r.status, 200);
  const u = new URL(r.body.url);
  assert.equal(u.host, 'www.facebook.com');
  assert.equal(u.searchParams.get('redirect_uri'), `${PUBLIC}/integrations/social/facebook`);
  assert.equal(u.searchParams.get('client_id'), 'fb-app');
  assert.equal(u.searchParams.get('state'), r.body.state);
  assert.ok(r.body.state.length >= 6);
  assert.ok(r.body.codeVerifier);
});

test('every OAuth platform of the grid builds its login link to the public address', async () => {
  const keys = {
    LINKEDIN_CLIENT_ID: 'k', LINKEDIN_CLIENT_SECRET: 'k', REDDIT_CLIENT_ID: 'k', REDDIT_CLIENT_SECRET: 'k',
    INSTAGRAM_APP_ID: 'k', INSTAGRAM_APP_SECRET: 'k', THREADS_APP_ID: 'k', THREADS_APP_SECRET: 'k',
    YOUTUBE_CLIENT_ID: 'k', YOUTUBE_CLIENT_SECRET: 'k', PINTEREST_CLIENT_ID: 'k', PINTEREST_CLIENT_SECRET: 'k',
    DISCORD_CLIENT_ID: 'k', DISCORD_CLIENT_SECRET: 'k', DISCORD_BOT_TOKEN_ID: 'k', TUMBLR_CLIENT_ID: 'k', TUMBLR_CLIENT_SECRET: 'k',
    FACEBOOK_APP_ID: 'k', FACEBOOK_APP_SECRET: 'k',
  };
  const all = await startEngine(fake, { env: { FRONTEND_URL: PUBLIC, ...keys } });
  try {
    const ids = ['linkedin', 'linkedin-page', 'reddit', 'instagram', 'instagram-standalone', 'facebook', 'threads', 'youtube', 'gmb', 'pinterest', 'discord', 'tumblr'];
    for (const id of ids) {
      const r = await all.call('POST', '/auth-url', { provider: id });
      assert.equal(r.status, 200, `${id}: ${JSON.stringify(r.body)}`);
      assert.ok(decodeURIComponent(r.body.url).includes(`${PUBLIC}/integrations/social/${id}`), `${id}: ${r.body.url}`);
      assert.ok(r.body.state, id);
    }
    assert.equal(fake.requests.length, 0);
  } finally {
    await all.stop();
  }
});

test('auth-url errors: missing keys, unknown provider, non-OAuth platform, no provider', async () => {
  let r = await bdb.call('POST', '/auth-url', { provider: 'reddit' });
  assert.equal(r.status, 409);
  assert.equal(r.body.error.kind, 'missing-app');
  assert.deepEqual(r.body.error.missingEnv, ['REDDIT_CLIENT_ID', 'REDDIT_CLIENT_SECRET']);

  r = await bdb.call('POST', '/auth-url', { provider: 'tiktok' });
  assert.equal(r.body.error.kind, 'not-found');
  r = await bdb.call('POST', '/auth-url', { provider: 'wordpress' });
  assert.equal(r.body.error.kind, 'invalid-request');
  r = await bdb.call('POST', '/auth-url', {});
  assert.equal(r.body.error.kind, 'invalid-request');
});

test('login callback authenticates and hands the token to MUSE once via auth-result', async () => {
  const { body: issued } = await bdb.call('POST', '/auth-url', { provider: 'facebook' });
  assert.deepEqual((await bdb.call('GET', `/auth-result?state=${issued.state}`)).body, { status: 'pending' });

  const page = await callback('facebook', { code: 'CODE-1', state: issued.state });
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.match(page.headers.get('content-type'), /text\/html/);
  assert.doesNotMatch(html, /FB_USER_TOKEN/);

  const exchange = fake.calls(GRAPH, '/v25.0/oauth/access_token')[0];
  assert.equal(exchange.query.get('code'), 'CODE-1');
  assert.equal(exchange.query.get('redirect_uri'), `${PUBLIC}/integrations/social/facebook`);

  const r = await bdb.call('GET', `/auth-result?state=${issued.state}`);
  assert.equal(r.body.status, 'done');
  assert.equal(r.body.provider, 'facebook');
  assert.equal(r.body.token.id, 'fb-user-1');
  assert.equal(r.body.token.name, 'Chủ shop');
  assert.equal(r.body.token.accessToken, 'FB_USER_TOKEN');
  assert.equal(r.body.token.picture, 'https://cdn.fb/p.png');

  const again = await bdb.call('GET', `/auth-result?state=${issued.state}`);
  assert.equal(again.body.error.kind, 'not-found');
});

for (const [name, mk] of [
  ['unknown state', async () => ({ provider: 'facebook', state: 'khong-do-bdb-phat' })],
  ['state issued for another platform', async () => {
    const { body } = await bdb.call('POST', '/auth-url', { provider: 'facebook' });
    return { provider: 'x', state: body.state, xFlavor: true };
  }],
  ['state already used', async () => {
    const { body } = await bdb.call('POST', '/auth-url', { provider: 'facebook' });
    assert.equal((await callback('facebook', { code: 'c', state: body.state })).status, 200);
    fake.requests = [];
    return { provider: 'facebook', state: body.state };
  }],
  ['expired state', async () => {
    const { body } = await bdb.call('POST', '/auth-url', { provider: 'facebook' });
    await new Promise((r) => setTimeout(r, 1700));
    return { provider: 'facebook', state: body.state };
  }],
]) {
  test(`login callback rejects ${name} without calling the platform`, async () => {
    const c = await mk();
    const q = c.xFlavor ? { oauth_token: c.state, oauth_verifier: 'v' } : { code: 'c', state: c.state };
    const r = await callback(c.provider, q);
    assert.equal(r.status, 400);
    assert.match(r.headers.get('content-type'), /text\/html/);
    assert.equal(fake.requests.length, 0);
  });
}

test('a platform refusal during login reaches MUSE as an error result', async () => {
  fake.json(GRAPH, 'GET', '/v25.0/me/permissions', { data: [{ permission: 'pages_show_list', status: 'granted' }] });
  const { body: issued } = await bdb.call('POST', '/auth-url', { provider: 'facebook' });
  assert.equal((await callback('facebook', { code: 'c', state: issued.state })).status, 200);
  const r = await bdb.call('GET', `/auth-result?state=${issued.state}`);
  assert.equal(r.body.status, 'error');
  assert.equal(r.body.provider, 'facebook');
  assert.equal(r.body.error.kind, 'bad-body');
  assert.match(r.body.error.message, /scopes/);
});

test('the customer cancelling on the platform reaches MUSE as an error result', async () => {
  const { body: issued } = await bdb.call('POST', '/auth-url', { provider: 'facebook' });
  const page = await callback('facebook', { error: 'access_denied', error_description: 'Permissions error', state: issued.state });
  assert.equal(page.status, 200);
  const r = await bdb.call('GET', `/auth-result?state=${issued.state}`);
  assert.equal(r.body.status, 'error');
  assert.match(r.body.error.message, /Permissions error/);
  assert.equal(fake.requests.length, 0);
});

test('auth-result for a state the engine never issued is not-found', async () => {
  const r = await bdb.call('GET', '/auth-result?state=la');
  assert.equal(r.status, 404);
  assert.equal(r.body.error.kind, 'not-found');
});

test('X (OAuth 1.0a) comes back with oauth_token/oauth_verifier', async () => {
  for (const host of ['api.x.com', 'api.twitter.com']) {
    fake.on(host, 'POST', '/oauth/request_token', () => ({
      raw: 'oauth_token=REQ_TOKEN&oauth_token_secret=REQ_SECRET&oauth_callback_confirmed=true',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
    }));
    fake.on(host, 'POST', '/oauth/access_token', () => ({
      raw: 'oauth_token=USER_TOKEN&oauth_token_secret=USER_SECRET&user_id=42&screen_name=shop',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
    }));
    fake.json(host, 'GET', '/2/users/me', { data: { id: '42', name: 'Shop', username: 'shop', profile_image_url: 'https://pbs/x.png', verified: false } });
  }
  const { body: issued } = await bdb.call('POST', '/auth-url', { provider: 'x' });
  assert.equal(issued.state, 'REQ_TOKEN');
  const requestToken = fake.requests.find((r) => r.path === '/oauth/request_token');
  const sent = decodeURIComponent(requestToken.query.toString() + ' ' + requestToken.body.toString());
  assert.ok(sent.includes(`oauth_callback=${PUBLIC}/integrations/social/x`), sent);

  assert.equal((await callback('x', { oauth_token: 'REQ_TOKEN', oauth_verifier: 'VERIFIER' })).status, 200);
  const r = await bdb.call('GET', `/auth-result?state=REQ_TOKEN`);
  assert.equal(r.body.status, 'done', JSON.stringify(r.body));
  assert.equal(r.body.token.accessToken, 'USER_TOKEN:USER_SECRET');
  assert.equal(r.body.token.username, 'shop');
});
