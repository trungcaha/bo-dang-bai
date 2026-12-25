// Contract §5 and §6: /post drives postPending -> checkPostStatus -> finalizePost
// itself; pulling platforms get FRONTEND_URL/media/<temp code>; errors carry
// the handleErrors kind; /analytics shapes.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FakePlatform } from './helpers/fake-platform.mjs';
import { startEngine } from './helpers/engine.mjs';

const GRAPH = 'graph.facebook.com';
const fbIntegration = { id: 'page-1', accessToken: 'PAGE_TOKEN', profile: 'shop1' };

let fake, bdb, video, bigVideo, outside, outsideDir;
before(async () => {
  fake = await new FakePlatform().start();
  bdb = await startEngine(fake, {
    env: {
      FACEBOOK_APP_ID: 'fb-app', FACEBOOK_APP_SECRET: 'fb-secret',
      YOUTUBE_CLIENT_ID: 'g-client', YOUTUBE_CLIENT_SECRET: 'g-secret',
      TELEGRAM_TOKEN: '123456:BOT',
    },
  });
  mkdirSync(join(bdb.mediaRoot, 'Cảnh 1'), { recursive: true });
  video = join(bdb.mediaRoot, 'Cảnh 1', 'video bán hàng.mp4');
  writeFileSync(video, Buffer.from(Array.from({ length: 1000 }, (_, i) => i % 251)));
  bigVideo = join(bdb.mediaRoot, 'dai.mp4');
  writeFileSync(bigVideo, Buffer.alloc(9 * 1024 * 1024, 7));
  outsideDir = mkdtempSync(join(tmpdir(), 'bdb-outside-'));
  outside = join(outsideDir, 'secret.mp4');
  writeFileSync(outside, 'secret');
});
after(async () => {
  await bdb?.stop();
  await fake?.stop();
  rmSync(outsideDir, { recursive: true, force: true });
});
beforeEach(() => {
  fake.routes = [];
  fake.requests = [];
});

const post = (provider, integration, p) => bdb.call('POST', '/post', { provider, integration, post: p });

// ---- YouTube: local file, resumable upload through the pending loop --------
function youtubeFake() {
  const s = { total: 0, received: 0, meta: null };
  fake.on('www.googleapis.com', 'POST', '/upload/youtube/v3/videos', (req) => {
    s.total = Number(req.headers['x-upload-content-length']);
    s.meta = JSON.parse(req.body.toString());
    return { json: {}, headers: { location: 'https://www.googleapis.com/upload/youtube/v3/videos?upload_id=U1' } };
  });
  fake.on('www.googleapis.com', 'PUT', '/upload/youtube/v3/videos', (req) => {
    const cr = req.headers['content-range'] || '';
    if (cr.startsWith('bytes */')) {
      if (s.total && s.received >= s.total) return { json: { id: 'yt-video-42' } };
      return { status: 308, raw: '', headers: s.received ? { range: `bytes=0-${s.received - 1}` } : {} };
    }
    const m = cr.match(/bytes (\d+)-(\d+)\/(\d+)/);
    if (!m || Number(m[1]) !== s.received || req.body.length !== Number(m[2]) - Number(m[1]) + 1) {
      return { status: 400, json: { error: 'bad range', cr } };
    }
    s.received += req.body.length;
    if (s.received >= s.total) return { json: { id: 'yt-video-42' } };
    return { status: 308, raw: '', headers: { range: `bytes=0-${s.received - 1}` } };
  });
  return s;
}

test('YouTube: a local video is uploaded in chunks through the pending loop and the post completes', async () => {
  const s = youtubeFake();
  const r = await post('youtube', { id: 'UC1', accessToken: 'YT', refreshToken: 'RT' }, {
    message: 'Mô tả video',
    settings: { title: 'Video thử', type: 'private' },
    media: [{ type: 'video', path: bigVideo }],
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body, { postId: 'yt-video-42', releaseURL: 'https://www.youtube.com/watch?v=yt-video-42', status: 'completed' });
  assert.equal(s.received, 9 * 1024 * 1024);
  assert.equal(s.meta.snippet.title, 'Video thử');
  assert.equal(s.meta.snippet.description, 'Mô tả video');
  assert.equal(s.meta.status.privacyStatus, 'private');
  assert.ok(fake.calls('www.googleapis.com', '/upload/youtube/v3/videos').filter((c) => c.method === 'PUT').length >= 2);
});

test('settings that break the platform DTO are bad-body and nothing is sent', async () => {
  youtubeFake();
  const r = await post('youtube', { id: 'UC1', accessToken: 'YT' }, {
    message: 'x', settings: { type: 'khong-hop-le' }, media: [{ type: 'video', path: bigVideo }],
  });
  assert.equal(r.status, 422);
  assert.equal(r.body.error.kind, 'bad-body');
  assert.match(r.body.error.message, /title/);
  assert.equal(fake.requests.length, 0);
});

// ---- Facebook story video: pulled from /media/<code>, arm/confirm loop ----
test('Facebook story: the platform pulls the video from the public /media link; the link dies when the post is done', async () => {
  let mediaUrl = '';
  const pulled = {};
  let statusChecks = 0;
  fake.on(GRAPH, 'POST', '/v25.0/page-1/video_stories', (req) => {
    if (req.query.get('upload_phase') === 'start') return { json: { video_id: 'vid-9', upload_url: 'https://rupload.facebook.com/video-upload/v25.0/vid-9' } };
    assert.equal(req.query.get('upload_phase'), 'finish');
    assert.equal(req.query.get('video_id'), 'vid-9');
    return { json: { success: true, post_id: 'story-1' } };
  });
  fake.on('rupload.facebook.com', 'POST', '/video-upload/v25.0/vid-9', async (req) => {
    mediaUrl = req.headers.file_url;
    // what a platform does: HEAD, a full GET, ranged GETs
    const head = await fetch(mediaUrl, { method: 'HEAD' });
    pulled.head = { status: head.status, length: head.headers.get('content-length') };
    const full = await fetch(mediaUrl);
    pulled.full = { status: full.status, ranges: full.headers.get('accept-ranges'), body: Buffer.from(await full.arrayBuffer()) };
    const part = await fetch(mediaUrl, { headers: { Range: 'bytes=10-19' } });
    pulled.part = { status: part.status, cr: part.headers.get('content-range'), body: Buffer.from(await part.arrayBuffer()) };
    const tail = await fetch(mediaUrl, { headers: { Range: 'bytes=-5' } });
    pulled.tail = { status: tail.status, body: Buffer.from(await tail.arrayBuffer()) };
    const open = await fetch(mediaUrl, { headers: { Range: 'bytes=995-' } });
    pulled.open = { status: open.status, cr: open.headers.get('content-range') };
    const beyond = await fetch(mediaUrl, { headers: { Range: 'bytes=5000-6000' } });
    pulled.beyond = { status: beyond.status, cr: beyond.headers.get('content-range') };
    return { json: { success: true } };
  });
  fake.on(GRAPH, 'GET', '/v25.0/vid-9', () => {
    statusChecks++;
    return { json: { status: { video_status: statusChecks < 3 ? 'processing' : 'ready' } } };
  });

  const r = await post('facebook', fbIntegration, {
    message: '', settings: { post_type: 'story' }, media: [{ type: 'video', path: video }],
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body, { postId: 'story-1', releaseURL: 'https://www.facebook.com/stories/story-1', status: 'completed' });
  assert.ok(statusChecks >= 3);

  assert.match(mediaUrl, new RegExp(`^${bdb.url}/media/[A-Za-z0-9_-]{20,}\\.mp4$`));
  const original = readFileSync(video);
  assert.equal(pulled.head.status, 200);
  assert.equal(pulled.head.length, '1000');
  assert.equal(pulled.full.status, 200);
  assert.equal(pulled.full.ranges, 'bytes');
  assert.ok(pulled.full.body.equals(original));
  assert.equal(pulled.part.status, 206);
  assert.equal(pulled.part.cr, 'bytes 10-19/1000');
  assert.ok(pulled.part.body.equals(original.subarray(10, 20)));
  assert.equal(pulled.tail.status, 206);
  assert.ok(pulled.tail.body.equals(original.subarray(995)));
  assert.equal(pulled.open.cr, 'bytes 995-999/1000');
  assert.equal(pulled.beyond.status, 416);
  assert.equal(pulled.beyond.cr, 'bytes */1000');

  // the temp code expires with the post
  assert.equal((await fetch(mediaUrl)).status, 404);
});

test('Facebook video post sends the public media link as file_url', async () => {
  let body;
  fake.on(GRAPH, 'POST', '/v25.0/page-1/videos', (req) => {
    body = JSON.parse(req.body.toString());
    return { json: { id: 'fb-video-77' } };
  });
  const r = await post('facebook', fbIntegration, {
    message: 'Xin chào', settings: { title: 'Áo mới' }, media: [{ type: 'video', path: video }],
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body, { postId: 'fb-video-77', releaseURL: 'https://www.facebook.com/reel/fb-video-77', status: 'completed' });
  assert.match(body.file_url, /\/media\/[A-Za-z0-9_-]+\.mp4$/);
  assert.equal(body.description, 'Xin chào');
  assert.equal(body.title, 'Áo mới');
});

test('a temp media code stops working once its time is up, even mid-post', async () => {
  const short = await startEngine(fake, {
    mediaRoot: bdb.mediaRoot,
    env: { FACEBOOK_APP_ID: 'a', FACEBOOK_APP_SECRET: 'b', BDB_MEDIA_TTL_MS: '200' },
  });
  try {
    const seen = [];
    fake.on(GRAPH, 'POST', '/v25.0/page-1/videos', async (req) => {
      const url = JSON.parse(req.body.toString()).file_url;
      seen.push((await fetch(url, { headers: { Range: 'bytes=0-0' } })).status);
      await new Promise((r) => setTimeout(r, 400));
      seen.push((await fetch(url, { headers: { Range: 'bytes=0-0' } })).status);
      return { json: { id: 'v1' } };
    });
    const r = await short.call('POST', '/post', { provider: 'facebook', integration: fbIntegration, post: { message: '', settings: {}, media: [{ type: 'video', path: video }] } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(seen, [206, 404]);
  } finally {
    await short.stop();
  }
});

test('media outside the MUSE video folder is bad-body and never reaches the platform', async (t) => {
  const cases = [outside, join(bdb.mediaRoot, '..', outsideDir.split(/[\\/]/).pop(), 'secret.mp4'), join(bdb.mediaRoot, 'khong-co.mp4')];
  const link = join(bdb.mediaRoot, 'lien-ket.mp4');
  try {
    symlinkSync(outside, link);
    cases.push(link);
  } catch {
    t.diagnostic('file symlinks not permitted here, file-link case skipped');
  }
  // a directory junction needs no privilege on Windows
  const junction = join(bdb.mediaRoot, 'thu-muc-lien-ket');
  symlinkSync(outsideDir, junction, 'junction');
  cases.push(join(junction, 'secret.mp4'));
  for (const path of cases) {
    const r = await post('facebook', fbIntegration, { message: 'x', settings: {}, media: [{ type: 'video', path }] });
    assert.equal(r.status, 422, path);
    assert.equal(r.body.error.kind, 'bad-body', path);
  }
  assert.equal(fake.requests.length, 0);
});

test('an expired channel token is refresh-token with the provider message', async () => {
  fake.json(GRAPH, 'POST', '/v25.0/page-1/feed', {
    error: { message: 'Error validating access token: Session has expired', type: 'OAuthException', code: 190 },
  }, 400);
  const r = await post('facebook', fbIntegration, { message: 'Chào', settings: {}, media: [] });
  assert.equal(r.status, 401);
  assert.equal(r.body.error.kind, 'refresh-token');
  assert.equal(r.body.error.message, 'Please re-authenticate your Facebook account');
});

test('a platform refusing the content is bad-body', async () => {
  fake.json(GRAPH, 'POST', '/v25.0/page-1/feed', { error: { message: '(#200) Permissions error', code: 200 } }, 400);
  const r = await post('facebook', fbIntegration, { message: 'Chào', settings: {}, media: [] });
  assert.equal(r.status, 422);
  assert.equal(r.body.error.kind, 'bad-body');
});

test('a platform that drops the connection mid-post or times out in checkPostStatus is uncertain, while refused connect is retry', async () => {
  fake.on(GRAPH, 'POST', '/v25.0/page-1/feed', (_req, res) => {
    res.socket.destroy();
  });
  const dropped = await post('facebook', fbIntegration, { message: 'Chào', settings: {}, media: [] });
  assert.equal(dropped.status, 504);
  assert.equal(dropped.body.error.kind, 'uncertain');

  // Engine poll timeout ("still processing") must be uncertain so MUSE never double-posts
  const fastTimeout = await startEngine(fake, {
    mediaRoot: bdb.mediaRoot,
    env: { FACEBOOK_APP_ID: 'a', FACEBOOK_APP_SECRET: 'b', BDB_POLL_MS: '20', BDB_POST_TIMEOUT_MS: '60' },
  });
  try {
    fake.routes = [];
    fake.on(GRAPH, 'POST', '/v25.0/page-1/video_stories', () => ({
      json: { video_id: 'vid-slow', upload_url: 'https://rupload.facebook.com/video-upload/v25.0/vid-slow' },
    }));
    fake.on('rupload.facebook.com', 'POST', '/video-upload/v25.0/vid-slow', () => ({ json: { success: true } }));
    fake.on(GRAPH, 'GET', '/v25.0/vid-slow', () => ({ json: { status: { video_status: 'processing' } } }));
    const timedOut = await fastTimeout.call('POST', '/post', {
      provider: 'facebook',
      integration: fbIntegration,
      post: { message: '', settings: { post_type: 'story' }, media: [{ type: 'video', path: video }] },
    });
    assert.equal(timedOut.status, 504);
    assert.equal(timedOut.body.error.kind, 'uncertain');
    assert.match(timedOut.body.error.message, /still processing/);
  } finally {
    await fastTimeout.stop();
  }

  // Unexpected malformed reply / crash after calling platform is also uncertain
  fake.routes = [];
  fake.on(GRAPH, 'POST', '/v25.0/page-1/feed', () => ({ status: 200, raw: '<html>truncated</html>' }));
  const weird = await post('facebook', fbIntegration, { message: 'Chào', settings: {}, media: [] });
  assert.equal(weird.status, 504);
  assert.equal(weird.body.error.kind, 'uncertain');
});

test('a text post completes and returns the permalink', async () => {
  fake.json(GRAPH, 'POST', '/v25.0/page-1/feed', { id: 'page-1_555', permalink_url: 'https://www.facebook.com/page-1/posts/555' });
  const r = await post('facebook', fbIntegration, { message: 'Chào', settings: {}, media: [] });
  assert.deepEqual(r.body, { postId: 'page-1_555', releaseURL: 'https://www.facebook.com/page-1/posts/555', status: 'completed' });
  assert.equal(JSON.parse(fake.calls(GRAPH, '/v25.0/page-1/feed')[0].body).message, 'Chào');
  assert.equal(fake.calls(GRAPH, '/v25.0/page-1/feed')[0].query.get('access_token'), 'PAGE_TOKEN');
});

test('post body problems: missing token is refresh-token, missing post is invalid-request', async () => {
  let r = await post('facebook', { id: 'page-1' }, { message: 'x', settings: {}, media: [] });
  assert.equal(r.body.error.kind, 'refresh-token');
  r = await bdb.call('POST', '/post', { provider: 'facebook', integration: fbIntegration });
  assert.equal(r.body.error.kind, 'invalid-request');
});

test('Telegram: a local video is sent as a file with the text as HTML-safe caption', async () => {
  const sent = [];
  fake.on('api.telegram.org', 'POST', /\/bot123456:BOT\/send/, (req) => {
    sent.push({ path: req.path, body: req.body, caption: req.query.get('caption') });
    return { json: { ok: true, result: { message_id: 4242, chat: { id: -100123 }, date: 0 } } };
  });
  const r = await post('telegram', { id: 'kenhshop', accessToken: '-100123', profile: 'kenhshop' }, {
    message: 'Giá < 100k & freeship', settings: {}, media: [{ type: 'video', path: video }],
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.postId, '4242');
  assert.equal(r.body.status, 'completed');
  const upload = sent.find((s) => /sendVideo|sendMediaGroup|sendDocument/.test(s.path));
  assert.ok(upload, sent.map((s) => s.path).join(','));
  assert.ok(upload.body.toString('latin1').includes(readFileSync(video).toString('latin1')), 'video bytes uploaded');
  // node-telegram-bot-api sends the options of a file upload in the query string
  assert.equal(upload.caption, 'Giá &lt; 100k &amp; freeship\n');
});

// ---- analytics -------------------------------------------------------------
test('analytics and post-analytics keep the Postiz shape; platforms without statistics give []', async () => {
  fake.on(GRAPH, 'GET', '/v25.0/page-1/insights', (req) => {
    assert.equal(req.query.get('access_token'), 'PAGE_TOKEN');
    return { json: { data: [{ name: 'page_post_engagements', values: [{ value: 12, end_time: '2026-11-14T08:00:00+0000' }] }] } };
  });
  const r = await bdb.call('POST', '/analytics', { provider: 'facebook', integration: fbIntegration, days: 7 });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body, { analytics: [{ label: 'Posts Engagement', percentageChange: 5, data: [{ total: '12', date: '2026-11-14' }] }] });

  const wp = await bdb.call('POST', '/analytics', { provider: 'wordpress', integration: { id: 'w', accessToken: 't' }, days: 7 });
  assert.deepEqual(wp.body, { analytics: [] });
  const wpPost = await bdb.call('POST', '/post-analytics', { provider: 'wordpress', integration: { id: 'w', accessToken: 't' }, postId: '1', days: 7 });
  assert.deepEqual(wpPost.body, { analytics: [] });
});
