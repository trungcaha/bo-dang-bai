// Contract §4: /authenticate (form, bot, cookie), /pages + /page-info, /refresh.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { FakePlatform } from './helpers/fake-platform.mjs';
import { startEngine } from './helpers/engine.mjs';

const GRAPH = 'graph.facebook.com';
const TG = 'api.telegram.org';
let fake, bdb;
before(async () => {
  fake = await new FakePlatform().start();
  bdb = await startEngine(fake, {
    env: {
      FACEBOOK_APP_ID: 'fb-app', FACEBOOK_APP_SECRET: 'fb-secret',
      YOUTUBE_CLIENT_ID: 'g-client', YOUTUBE_CLIENT_SECRET: 'g-secret',
      TELEGRAM_TOKEN: '123456:BOT',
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
});

test('WordPress: form fields log in and become the channel token', async () => {
  fake.on('blog.example', 'GET', '/wp-json/wp/v2/users/me', (req) => {
    assert.equal(req.headers.authorization, 'Basic ' + Buffer.from('admin:app pass').toString('base64'));
    return { json: { id: 7, name: 'Blog Shop', avatar_urls: { 48: 'https://gr/48.png', 96: 'https://gr/96.png' } } };
  });
  const r = await bdb.call('POST', '/authenticate', {
    provider: 'wordpress',
    fields: { domain: 'https://blog.example/', username: 'admin', password: 'app pass' },
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.name, 'Blog Shop');
  assert.equal(r.body.picture, 'https://gr/96.png');
  assert.equal(r.body.username, 'admin');
  assert.ok(r.body.accessToken);
  assert.ok(r.body.id.endsWith('_7'));
});

test('WordPress: missing field or refused login is bad-body', async () => {
  let r = await bdb.call('POST', '/authenticate', { provider: 'wordpress', fields: { domain: 'https://blog.example', username: 'admin' } });
  assert.equal(r.status, 422);
  assert.equal(r.body.error.kind, 'bad-body');
  assert.equal(fake.requests.length, 0);

  fake.json('blog.example', 'GET', '/wp-json/wp/v2/users/me', { code: 'rest_forbidden' }, 401);
  r = await bdb.call('POST', '/authenticate', { provider: 'wordpress', fields: { domain: 'https://blog.example', username: 'a', password: 'b' } });
  assert.equal(r.body.error.kind, 'bad-body');
  assert.match(r.body.error.message, /WordPress rejected the login/);
});

test('/authenticate is not for OAuth platforms', async () => {
  const r = await bdb.call('POST', '/authenticate', { provider: 'facebook', fields: {} });
  assert.equal(r.body.error.kind, 'invalid-request');
});

function telegramFake(updates) {
  fake.on(TG, null, /^\/bot123456:BOT\//, (req) => {
    const method = req.path.split('/').pop();
    const ok = (result) => ({ json: { ok: true, result } });
    if (method === 'getUpdates') return ok(updates);
    if (method === 'getMe') return ok({ id: 99, is_bot: true, username: 'shop_bot' });
    if (method === 'getChatMember') return ok({ status: 'administrator', can_delete_messages: true });
    if (method === 'deleteMessage') return ok(true);
    if (method === 'sendMessage') return ok({ message_id: 77, chat: { id: -100123 }, date: 0 });
    if (method === 'getChat') return ok({ id: -100123, title: 'Kênh Shop', username: 'kenhshop', type: 'channel' });
    return { status: 400, json: { ok: false, description: 'unhandled ' + method } };
  });
}

test('Telegram: the code the customer sent to the bot finds the channel', async () => {
  telegramFake([{ update_id: 5, channel_post: { text: '/connect MA123', message_id: 9, chat: { id: -100123 } } }]);
  const r = await bdb.call('POST', '/authenticate', { provider: 'telegram', fields: { code: 'MA123' } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.id, 'kenhshop');
  assert.equal(r.body.name, 'Kênh Shop');
  assert.equal(r.body.accessToken, '-100123');
});

test('Telegram: a code the bot never saw is bad-body', async () => {
  telegramFake([{ update_id: 5, channel_post: { text: '/connect KHAC', message_id: 9, chat: { id: -100123 } } }]);
  const r = await bdb.call('POST', '/authenticate', { provider: 'telegram', fields: { code: 'MA123' } });
  assert.equal(r.body.error.kind, 'bad-body');
  assert.match(r.body.error.message, /\/connect MA123/);
});

test('Skool: browser cookies become the channel token', async () => {
  fake.on('api2.skool.com', 'GET', '/self', (req) => {
    assert.equal(req.headers.cookie, 'auth_token=AT; client_id=CID');
    return { json: { id: 'sk-1', first_name: 'Lan', last_name: 'Ngo', name: 'lan-ngo', metadata: { picture_profile: 'https://sk/p.png' } } };
  });
  const r = await bdb.call('POST', '/authenticate', { provider: 'skool', fields: { client_id: 'CID', auth_token: 'AT' } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.id, 'sk-1');
  assert.equal(r.body.name, 'Lan Ngo');
  assert.ok(r.body.accessToken && !r.body.accessToken.includes('AT'));

  const missing = await bdb.call('POST', '/authenticate', { provider: 'skool', fields: { client_id: 'CID' } });
  assert.equal(missing.body.error.kind, 'bad-body');
});

function facebookPages() {
  const pages = [
    { id: 'page-1', name: 'Shop 1', username: 'shop1', access_token: 'PAGE_TOKEN_1', picture: { data: { url: 'https://fb/1.png' } } },
    { id: 'page-2', name: 'Shop 2', username: 'shop2', access_token: 'PAGE_TOKEN_2', picture: { data: { url: 'https://fb/2.png' } } },
  ];
  fake.json(GRAPH, 'GET', '/v25.0/me/accounts', { data: pages });
  fake.json(GRAPH, 'GET', '/v25.0/me/businesses', { data: [] });
}

test('Facebook: MUSE lists the Pages and gets a Page token for each one picked', async () => {
  facebookPages();
  const r = await bdb.call('POST', '/pages', { provider: 'facebook', accessToken: 'USER' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body.pages, [
    { id: 'page-1', name: 'Shop 1', username: 'shop1', picture: 'https://fb/1.png' },
    { id: 'page-2', name: 'Shop 2', username: 'shop2', picture: 'https://fb/2.png' },
  ]);
  assert.equal(fake.calls(GRAPH, '/v25.0/me/accounts')[0].query.get('access_token'), 'USER');

  for (const n of [1, 2]) {
    const info = await bdb.call('POST', '/page-info', { provider: 'facebook', accessToken: 'USER', page: { id: `page-${n}` } });
    assert.equal(info.status, 200, JSON.stringify(info.body));
    assert.equal(info.body.id, `page-${n}`);
    assert.equal(info.body.accessToken, `PAGE_TOKEN_${n}`);
    assert.equal(info.body.username, `shop${n}`);
  }
});

test('page-info for a Page that is not in the account is bad-body', async () => {
  facebookPages();
  const r = await bdb.call('POST', '/page-info', { provider: 'facebook', accessToken: 'USER', page: { id: 'page-la' } });
  assert.equal(r.status, 422);
  assert.equal(r.body.error.kind, 'bad-body');
});

test('pages for a platform without a pick step is invalid-request', async () => {
  const r = await bdb.call('POST', '/pages', { provider: 'x', accessToken: 'T' });
  assert.equal(r.body.error.kind, 'invalid-request');
});

test('YouTube: refresh returns a new token; a revoked refresh token is refresh-token', async () => {
  fake.on('oauth2.googleapis.com', 'POST', '/token', (req) => {
    const form = new URLSearchParams(req.body.toString());
    if (form.get('refresh_token') === 'REVOKED') return { status: 400, json: { error: 'invalid_grant', error_description: 'Token has been expired or revoked.' } };
    assert.equal(form.get('client_id'), 'g-client');
    return { json: { access_token: 'NEW_ACCESS', expires_in: 3599, token_type: 'Bearer' } };
  });
  fake.json('www.googleapis.com', 'GET', '/oauth2/v2/userinfo', { id: 'g-1', name: 'Kênh YT', picture: 'https://g/p.png' });

  const ok = await bdb.call('POST', '/refresh', { provider: 'youtube', refreshToken: 'RT' });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.accessToken, 'NEW_ACCESS');
  assert.equal(ok.body.refreshToken, 'RT');
  assert.ok(ok.body.expiresIn > 3000);

  const bad = await bdb.call('POST', '/refresh', { provider: 'youtube', refreshToken: 'REVOKED' });
  assert.equal(bad.status, 401);
  assert.equal(bad.body.error.kind, 'refresh-token');

  const none = await bdb.call('POST', '/refresh', { provider: 'youtube' });
  assert.equal(none.body.error.kind, 'refresh-token');
});

test('refresh on a platform whose tokens do not refresh is refresh-token', async () => {
  const r = await bdb.call('POST', '/refresh', { provider: 'facebook', refreshToken: 'x' });
  assert.equal(r.body.error.kind, 'refresh-token');
});

test('JWT_SECRET is never hardcoded to bo-dang-bai; Skool token survives restart only with same JWT_SECRET', async () => {
  fake.on('api2.skool.com', 'GET', '/self', () => ({
    json: { id: 'sk-1', first_name: 'Lan', last_name: 'Ngo', name: 'lan-ngo', metadata: {} },
  }));
  fake.on('api2.skool.com', 'POST', '/posts', (req) => {
    if (req.headers.cookie !== 'auth_token=AT; client_id=CID') {
      return { status: 401, json: { error: 'bad cookie' } };
    }
    return { json: { id: 'sk-post-1', name: 'bai-1' } };
  });

  // Without JWT_SECRET env, two separate engine runs generate distinct random keys (never 'bo-dang-bai').
  const e1 = await startEngine(fake);
  const e2 = await startEngine(fake);
  const eShared = await startEngine(fake, { env: { JWT_SECRET: 'vault-random-secret-999' } });
  const eSharedRestart = await startEngine(fake, { env: { JWT_SECRET: 'vault-random-secret-999' } });
  try {
    const auth1 = await e1.call('POST', '/authenticate', {
      provider: 'skool',
      fields: { client_id: 'CID', auth_token: 'AT' },
    });
    const auth2 = await e2.call('POST', '/authenticate', {
      provider: 'skool',
      fields: { client_id: 'CID', auth_token: 'AT' },
    });
    assert.equal(auth1.status, 200);
    assert.equal(auth2.status, 200);
    assert.notEqual(auth1.body.accessToken, auth2.body.accessToken, 'default JWT_SECRET must be random per process');

    const wrongKeyPost = await e2.call('POST', '/post', {
      provider: 'skool',
      integration: { id: 'sk-1', accessToken: auth1.body.accessToken, profile: 'lan-ngo' },
      post: { message: 'Nội dung', settings: { group: 'g1', title: 'Tiêu đề bài', label: 'none' }, media: [] },
    });
    assert.notEqual(wrongKeyPost.status, 200);

    const authShared = await eShared.call('POST', '/authenticate', {
      provider: 'skool',
      fields: { client_id: 'CID', auth_token: 'AT' },
    });
    assert.equal(authShared.status, 200);
    const okRestart = await eSharedRestart.call('POST', '/post', {
      provider: 'skool',
      integration: { id: 'sk-1', accessToken: authShared.body.accessToken, profile: 'lan-ngo' },
      post: { message: 'Nội dung', settings: { group: 'g1', title: 'Tiêu đề bài', label: 'none' }, media: [] },
    });
    assert.equal(okRestart.status, 200, JSON.stringify(okRestart.body));
    assert.equal(okRestart.body.postId, 'sk-post-1');
  } finally {
    await e1.stop();
    await e2.stop();
    await eShared.stop();
    await eSharedRestart.stop();
  }
});

test('GET /providers exposes @Tool metadata for composer dropdowns', async () => {
  const r = await bdb.call('GET', '/providers');
  assert.equal(r.status, 200);
  const byId = Object.fromEntries(r.body.providers.map((p) => [p.identifier, p]));
  assert.deepEqual(byId.discord.tools.map((t) => t.methodName), ['channels']);
  assert.deepEqual(byId.pinterest.tools.map((t) => t.methodName), ['boards']);
  assert.deepEqual(byId.reddit.tools.map((t) => t.methodName), ['subreddits', 'restrictions']);
  assert.deepEqual(byId.skool.tools.map((t) => t.methodName), ['groups', 'label']);
  assert.deepEqual(byId.wordpress.tools.map((t) => t.methodName), ['postTypes', 'categoriesList', 'tagsList']);
});

test('LinkedIn Page: /pages and /page-info use companies() and fetchPageInformation()', async () => {
  const liEng = await startEngine(fake, {
    env: { LINKEDIN_CLIENT_ID: 'li-id', LINKEDIN_CLIENT_SECRET: 'li-secret' },
  });
  try {
    fake.on('api.linkedin.com', 'GET', '/v2/organizationalEntityAcls', (req) => {
      assert.equal(req.headers.authorization, 'Bearer LI_USER_AT');
      return {
        json: {
          elements: [
            {
              role: 'ADMINISTRATOR',
              organizationalTarget: 'urn:li:organization:55501',
              'organizationalTarget~': {
                localizedName: 'Tiệm Trà LinkedIn',
                vanityName: 'tiem-tra-li',
                logoV2: { 'original~': { elements: [{ identifiers: [{ identifier: 'https://li/logo.png' }] }] } },
              },
            },
            {
              role: 'FOLLOWER',
              organizationalTarget: 'urn:li:organization:99999',
              'organizationalTarget~': { localizedName: 'Ignored Follower' },
            },
          ],
        },
      };
    });
    fake.on('api.linkedin.com', 'GET', '/v2/organizations/55501', () => ({
      json: {
        id: '55501',
        localizedName: 'Tiệm Trà LinkedIn',
        vanityName: 'tiem-tra-li',
        logoV2: { 'original~': { elements: [{ identifiers: [{ identifier: 'https://li/logo.png' }] }] } },
      },
    }));

    const pagesRes = await liEng.call('POST', '/pages', { provider: 'linkedin-page', accessToken: 'LI_USER_AT' });
    assert.equal(pagesRes.status, 200, JSON.stringify(pagesRes.body));
    assert.deepEqual(pagesRes.body.pages, [
      { id: '55501', name: 'Tiệm Trà LinkedIn', username: 'tiem-tra-li', picture: 'https://li/logo.png' },
    ]);

    const infoRes = await liEng.call('POST', '/page-info', {
      provider: 'linkedin-page',
      accessToken: 'LI_USER_AT',
      page: { id: '55501' },
    });
    assert.equal(infoRes.status, 200, JSON.stringify(infoRes.body));
    assert.equal(infoRes.body.id, '55501');
    assert.equal(infoRes.body.name, 'Tiệm Trà LinkedIn');
    assert.equal(infoRes.body.username, 'tiem-tra-li');
    assert.equal(infoRes.body.accessToken, 'LI_USER_AT');
  } finally {
    await liEng.stop();
  }
});

test('Telegram: /telegram-info, /telegram-updates polling (pending -> matched), and /authenticate with chatId', async () => {
  let updates = [{ update_id: 10, message: { text: 'hello', message_id: 1, chat: { id: -100111 } } }];
  fake.on(TG, null, /^\/bot123456:BOT\//, (req) => {
    const method = req.path.split('/').pop();
    const ok = (result) => ({ json: { ok: true, result } });
    if (method === 'getMe') return ok({ id: 99, is_bot: true, first_name: 'Shop Bot', username: 'shop_bot' });
    if (method === 'getUpdates') {
      const off = Number(req.query.get('offset') || 0);
      return ok(updates.filter((u) => !off || u.update_id >= off));
    }
    if (method === 'getChatMember') return ok({ status: 'administrator', can_delete_messages: true });
    if (method === 'deleteMessage') return ok(true);
    if (method === 'sendMessage') return ok({ message_id: 77, chat: { id: -100123 }, date: 0 });
    if (method === 'getChat') return ok({ id: -100123, title: 'Kênh Shop', username: 'kenhshop', type: 'channel' });
    return { status: 400, json: { ok: false, description: 'unhandled ' + method } };
  });

  const info = await bdb.call('POST', '/telegram-info', {});
  assert.equal(info.status, 200, JSON.stringify(info.body));
  assert.equal(info.body.username, 'shop_bot');

  const p1 = await bdb.call('POST', '/telegram-updates', { word: 'ABC123' });
  assert.equal(p1.status, 200, JSON.stringify(p1.body));
  assert.deepEqual(p1.body, { status: 'pending', lastChatId: 11 });

  updates.push({ update_id: 11, channel_post: { text: '/connect ABC123', message_id: 12, chat: { id: -100123 } } });
  const p2 = await bdb.call('POST', '/telegram-updates', { word: 'ABC123', offset: p1.body.lastChatId });
  assert.equal(p2.status, 200, JSON.stringify(p2.body));
  assert.deepEqual(p2.body, { status: 'matched', chatId: '-100123' });

  const auth = await bdb.call('POST', '/authenticate', { provider: 'telegram', fields: { chatId: p2.body.chatId } });
  assert.equal(auth.status, 200, JSON.stringify(auth.body));
  assert.equal(auth.body.id, 'kenhshop');
  assert.equal(auth.body.accessToken, '-100123');
});

test('Telegram: 401/404 invalid token maps to bad-body (422) and 409 webhook conflict auto-deletes webhook once', async () => {
  for (const code of [404, 401]) {
    fake.routes = [];
    fake.on(TG, null, /^\/bot123456:BOT\//, (req) => {
      const method = req.path.split('/').pop();
      return {
        status: code,
        json: { ok: false, error_code: code, description: code === 404 ? 'Not Found' : 'Unauthorized' },
      };
    });
    const info = await bdb.call('POST', '/telegram-info', {});
    assert.equal(info.status, 422, JSON.stringify(info.body));
    assert.equal(info.body.error.kind, 'bad-body');

    const upd = await bdb.call('POST', '/telegram-updates', { word: 'ABC123' });
    assert.equal(upd.status, 422, JSON.stringify(upd.body));
    assert.equal(upd.body.error.kind, 'bad-body');
  }

  let webhookDeleted = false;
  fake.routes = [];
  fake.on(TG, null, /^\/bot123456:BOT\//, (req) => {
    const method = req.path.split('/').pop();
    if (method === 'deleteWebhook') {
      webhookDeleted = true;
      return { json: { ok: true, result: true } };
    }
    if (method === 'getUpdates') {
      if (!webhookDeleted) {
        return {
          status: 409,
          json: {
            ok: false,
            error_code: 409,
            description: "Conflict: can't use getUpdates method while webhook is active; use deleteWebhook to delete the webhook first",
          },
        };
      }
      return {
        json: {
          ok: true,
          result: [{ update_id: 30, channel_post: { text: '/connect WEB30', message_id: 3, chat: { id: -100999 } } }],
        },
      };
    }
    if (method === 'getMe') return { json: { ok: true, result: { id: 99, is_bot: true, username: 'shop_bot' } } };
    if (method === 'getChatMember') return { json: { ok: true, result: { status: 'administrator', can_delete_messages: true } } };
    if (method === 'deleteMessage') return { json: { ok: true, result: true } };
    if (method === 'sendMessage') return { json: { ok: true, result: { message_id: 77, chat: { id: -100999 }, date: 0 } } };
    return { status: 400, json: { ok: false, description: 'unhandled ' + method } };
  });
  const recovered = await bdb.call('POST', '/telegram-updates', { word: 'WEB30' });
  assert.equal(webhookDeleted, true);
  assert.equal(recovered.status, 200, JSON.stringify(recovered.body));
  assert.deepEqual(recovered.body, { status: 'matched', chatId: '-100999' });
});

test('POST /tool invokes @Tool methods for Discord, Pinterest, Reddit, Skool, WordPress and rejects unannotated methods', async () => {
  const toolEng = await startEngine(fake, {
    env: {
      DISCORD_CLIENT_ID: 'dc-id', DISCORD_CLIENT_SECRET: 'dc-sec', DISCORD_BOT_TOKEN_ID: 'BOT_DC',
      PINTEREST_CLIENT_ID: 'pin-id', PINTEREST_CLIENT_SECRET: 'pin-sec',
      REDDIT_CLIENT_ID: 'rd-id', REDDIT_CLIENT_SECRET: 'rd-sec',
    },
  });
  try {
    fake.on('discord.com', 'GET', '/api/guilds/g1/channels', (req) => {
      assert.equal(req.headers.authorization, 'Bot BOT_DC');
      return { json: [{ id: 'ch1', name: 'general', type: 0 }, { id: 'v1', name: 'voice', type: 2 }, { id: 'f1', name: 'forum', type: 15 }] };
    });
    const dc = await toolEng.call('POST', '/tool', {
      provider: 'discord', method: 'channels', integration: { id: 'g1', accessToken: 'dc-at' }, data: {},
    });
    assert.equal(dc.status, 200, JSON.stringify(dc.body));
    assert.deepEqual(dc.body.output, [{ id: 'ch1', name: 'general' }, { id: 'f1', name: 'forum' }]);

    fake.json('api.pinterest.com', 'GET', '/v5/boards', { items: [{ id: '9001', name: 'Sản phẩm' }] });
    const pin = await toolEng.call('POST', '/tool', {
      provider: 'pinterest', method: 'boards', integration: { id: 'u1', accessToken: 'pin-at' }, data: {},
    });
    assert.deepEqual(pin.body.output, [{ id: '9001', name: 'Sản phẩm' }]);

    fake.json('oauth.reddit.com', 'GET', '/subreddits/search', {
      data: { children: [{ data: { id: 'sr1', title: 'Việt Nam', url: '/r/vietnam/', subreddit_type: 'public', submission_type: 'any' } }] },
    });
    fake.json('oauth.reddit.com', 'GET', /\/r\/vietnam\/about$/, { data: { submission_type: 'any', allow_images: true } });
    fake.json('oauth.reddit.com', 'GET', '/api/v1/vietnam/post_requirements', { is_flair_required: true });
    fake.json('oauth.reddit.com', 'GET', /\/r\/vietnam\/api\/link_flair_v2$/, [{ id: 'fl-1', text: 'Chia sẻ' }]);
    const subs = await toolEng.call('POST', '/tool', {
      provider: 'reddit', method: 'subreddits', integration: { id: 'r1', accessToken: 'rd-at' }, data: { word: 'vietnam' },
    });
    assert.equal(subs.body.output[0].name, '/r/vietnam/');
    const rest = await toolEng.call('POST', '/tool', {
      provider: 'reddit', method: 'restrictions', integration: { id: 'r1', accessToken: 'rd-at' }, data: { subreddit: '/r/vietnam' },
    });
    assert.equal(rest.status, 200, JSON.stringify(rest.body));
    assert.equal(rest.body.output.is_flair_required, true);
    assert.deepEqual(rest.body.output.flairs, [{ id: 'fl-1', name: 'Chia sẻ' }]);

    // Skool cookie: cả token mã hoá lẫn JSON thô trong customInstanceDetails đều đọc được qua @Tool
    fake.json('api2.skool.com', 'GET', '/self', { id: 'sk-1', first_name: 'Lan', last_name: 'Ngo', name: 'lan', metadata: {} });
    fake.on('api2.skool.com', 'GET', '/users/sk-1/groups', (req) => {
      assert.equal(req.headers.cookie, 'auth_token=AT_SK; client_id=CID_SK');
      return { json: { groups: [{ id: 'grp-1', metadata: { display_name: 'Nhóm Trà' } }] } };
    });
    fake.on('api2.skool.com', 'GET', '/groups/grp-1', (req) => {
      assert.equal(req.headers.cookie, 'auth_token=AT_SK; client_id=CID_SK');
      return { json: { metadata: { labels: 'lbl-1' } } };
    });
    fake.json('api2.skool.com', 'GET', '/labels/lbl-1', { id: 'lbl-1', metadata: { display_name: 'Kinh nghiệm' } });
    const skAuth = await toolEng.call('POST', '/authenticate', {
      provider: 'skool', fields: { client_id: 'CID_SK', auth_token: 'AT_SK' },
    });
    const skGroups = await toolEng.call('POST', '/tool', {
      provider: 'skool', method: 'groups',
      integration: { id: 'sk-1', accessToken: skAuth.body.accessToken, customInstanceDetails: skAuth.body.accessToken },
      data: {},
    });
    assert.deepEqual(skGroups.body.output, [{ id: 'grp-1', name: 'Nhóm Trà' }]);
    const skLabelsFromRawJson = await toolEng.call('POST', '/tool', {
      provider: 'skool', method: 'label',
      integration: {
        id: 'sk-1',
        accessToken: skAuth.body.accessToken,
        customInstanceDetails: JSON.stringify({ client_id: 'CID_SK', auth_token: 'AT_SK' }),
      },
      data: { id: 'grp-1' },
    });
    assert.deepEqual(skLabelsFromRawJson.body.output, [{ id: 'lbl-1', name: 'Kinh nghiệm' }]);

    // WordPress @Tool
    const wpToken = Buffer.from(JSON.stringify({ domain: 'https://blog.example', username: 'admin', password: 'pw' })).toString('base64');
    fake.json('blog.example', 'GET', '/wp-json/wp/v2/types', {
      post: { rest_base: 'posts', name: 'Bài viết' },
      attachment: { rest_base: 'media', name: 'Media' },
    });
    fake.json('blog.example', 'GET', '/wp-json/wp/v2/categories', [{ id: 12, name: 'Tin tức' }]);
    fake.json('blog.example', 'GET', '/wp-json/wp/v2/tags', [{ id: 34, name: 'Trà hoa' }]);
    const wpTypes = await toolEng.call('POST', '/tool', {
      provider: 'wordpress', method: 'postTypes', integration: { id: 'wp-1', accessToken: wpToken }, data: {},
    });
    assert.deepEqual(wpTypes.body.output, [{ id: 'posts', name: 'Bài viết' }]);
    const wpCats = await toolEng.call('POST', '/tool', {
      provider: 'wordpress', method: 'categoriesList', integration: { id: 'wp-1', accessToken: wpToken }, data: {},
    });
    assert.deepEqual(wpCats.body.output, [{ id: 12, name: 'Tin tức' }]);
    const wpTags = await toolEng.call('POST', '/tool', {
      provider: 'wordpress', method: 'tagsList', integration: { id: 'wp-1', accessToken: wpToken }, data: {},
    });
    assert.deepEqual(wpTags.body.output, [{ id: 34, name: 'Trà hoa' }]);

    // Chặn gọi hàm không có @Tool / @DashboardFunction
    const blocked = await toolEng.call('POST', '/tool', {
      provider: 'discord', method: 'post', integration: { id: 'g1', accessToken: 'dc-at' }, data: {},
    });
    assert.equal(blocked.status, 404);
    assert.equal(blocked.body.error.kind, 'not-found');
  } finally {
    await toolEng.stop();
  }
});
