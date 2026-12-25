// TEST HARNESS ONLY: a fake of every platform the providers call.
// The engine runs with netshim.cjs, so a request to https://<host>/<path>
// arrives here as /<host>/<path>. Tests register handlers per host + path;
// anything unhandled answers 599 so a test sees exactly what was not faked.
// No real network, no real credentials.
import http from 'node:http';

export class FakePlatform {
  constructor() {
    this.routes = [];
    this.requests = [];
    this.server = null;
    this.port = 0;
  }

  async start() {
    this.server = http.createServer(async (req, res) => {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const body = Buffer.concat(chunks);
      const u = new URL(req.url, 'http://fake');
      const [, host, ...rest] = u.pathname.split('/');
      const path = '/' + rest.join('/');
      const record = { host, method: req.method, path, query: u.searchParams, headers: req.headers, body };
      this.requests.push(record);
      const route = this.routes.find(
        (r) => r.host === host && (!r.method || r.method === req.method) &&
          (typeof r.path === 'string' ? r.path === path : r.path.test(path))
      );
      if (!route) {
        res.writeHead(599, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: `fake: unhandled ${req.method} ${host}${path}` }));
        return;
      }
      try {
        const out = await route.handler(record, res);
        if (res.writableEnded) return;
        const { status = 200, json, headers = {}, raw } = out || {};
        if (raw !== undefined) {
          res.writeHead(status, headers);
          res.end(raw);
          return;
        }
        res.writeHead(status, { 'content-type': 'application/json', ...headers });
        res.end(JSON.stringify(json ?? {}));
      } catch (err) {
        res.writeHead(598, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: `fake handler threw: ${err?.message}` }));
      }
    });
    await new Promise((r) => this.server.listen(0, '127.0.0.1', r));
    this.port = this.server.address().port;
    return this;
  }

  /** Register a handler: handler(request, res) -> {status, json, headers} | {raw} | undefined (wrote res). */
  on(host, method, path, handler) {
    this.routes.unshift({ host, method, path, handler });
    return this;
  }

  /** Shorthand for a fixed JSON answer. */
  json(host, method, path, json, status = 200, headers = {}) {
    return this.on(host, method, path, () => ({ status, json, headers }));
  }

  calls(host, path) {
    return this.requests.filter(
      (r) => r.host === host && (!path || (typeof path === 'string' ? r.path === path : path.test(r.path)))
    );
  }

  async stop() {
    if (!this.server) return;
    this.server.closeAllConnections?.();
    await new Promise((r) => this.server.close(r));
    this.server = null;
  }
}
