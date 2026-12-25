// TEST HARNESS ONLY (preloaded with `node -r test/helpers/netshim.cjs`).
// Sends every outbound request for a non-local host to the local fake
// platform server instead of the real network:
//   https://graph.facebook.com/v25.0/me -> http://127.0.0.1:<FAKE_PORT>/graph.facebook.com/v25.0/me
// Covers global fetch (undici) and http/https.request (gaxios for Google,
// @cypress/request for node-telegram-bot-api, twitter-api-v2, axios).
const http = require('node:http');
const https = require('node:https');

const FAKE_HOST = '127.0.0.1';
const FAKE_PORT = Number(process.env.FAKE_PORT);
if (!FAKE_PORT) throw new Error('netshim: FAKE_PORT is required');
const isLocal = (h) => /^(127\.0\.0\.1|localhost|\[::1\]|::1)$/i.test(h || '');

const rewrite = (u) => {
  const url = new URL(u);
  if (isLocal(url.hostname)) return u;
  return `http://${FAKE_HOST}:${FAKE_PORT}/${url.hostname}${url.pathname}${url.search}`;
};

const realFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  if (typeof input === 'string' || input instanceof URL) {
    return realFetch(rewrite(String(input)), init);
  }
  return realFetch(new Request(rewrite(input.url), input), init);
};

const realHttpRequest = http.request;
const realHttpsRequest = https.request;
function patched(protocol) {
  return function (a, b, c) {
    let opts = {};
    let cb = c;
    if (typeof a === 'string' || a instanceof URL) {
      const u = new URL(String(a));
      opts = { protocol: u.protocol, hostname: u.hostname, port: u.port, path: u.pathname + u.search };
      if (typeof b === 'function') cb = b;
      else Object.assign(opts, b || {});
    } else {
      opts = { ...a };
      if (typeof b === 'function') cb = b;
    }
    const host = opts.hostname || String(opts.host || '').split(':')[0];
    if (isLocal(host)) {
      return (protocol === 'https:' ? realHttpsRequest : realHttpRequest)(a, b, c);
    }
    const out = {
      method: opts.method || 'GET',
      headers: opts.headers,
      host: FAKE_HOST,
      port: FAKE_PORT,
      path: `/${host}${opts.path || '/'}`,
    };
    return cb ? realHttpRequest(out, cb) : realHttpRequest(out);
  };
}
https.request = patched('https:');
https.get = function (...args) {
  const req = https.request(...args);
  req.end();
  return req;
};
http.request = patched('http:');
http.get = function (...args) {
  const req = http.request(...args);
  req.end();
  return req;
};
