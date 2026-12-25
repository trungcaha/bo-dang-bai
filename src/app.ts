// HTTP front of the Bo dang bai (contract §2).
//  - public routes: reachable through the customer's public address (tunnel)
//  - control routes: MUSE on this machine only (session key, no tunnel headers)
import http, { IncomingMessage, ServerResponse } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import type { Config } from './config';
import { ContractError, STATUS_BY_KIND } from './errors';
import { readJson, sendError, sendJson } from './http-util';

export const TUNNEL_HEADERS = ['cf-connecting-ip', 'cf-ray', 'x-forwarded-for', 'x-forwarded-host', 'x-real-ip', 'forwarded'];

export type PublicHandler = (req: IncomingMessage, res: ServerResponse, url: URL) => Promise<void> | void;
export type ControlHandler = (input: any) => Promise<unknown>;

export type Routes = {
  /** Matched by exact path, or by prefix when the key ends with '/'. GET (and HEAD) only. */
  public: Record<string, PublicHandler>;
  /** Keyed "METHOD /path". GET handlers get the query as an object, POST handlers the JSON body. */
  control: Record<string, ControlHandler>;
};

function sameSecret(a: string, b: string) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

function findPublic(routes: Routes, path: string): PublicHandler | undefined {
  if (routes.public[path]) return routes.public[path];
  for (const [key, handler] of Object.entries(routes.public)) {
    if (key.endsWith('/') && path.startsWith(key) && path.length > key.length) return handler;
  }
  return undefined;
}

export function createApp(cfg: Config, routes: Routes) {
  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      const method = req.method || 'GET';

      if (method === 'GET' || method === 'HEAD') {
        const pub = findPublic(routes, url.pathname);
        if (pub) return await pub(req, res, url);
      }

      // ---- control routes ----
      if (TUNNEL_HEADERS.some((h) => req.headers[h] !== undefined)) {
        throw new ContractError('forbidden', 'Control API is local-only');
      }
      const key = req.headers['x-bdb-session'];
      if (typeof key !== 'string' || !sameSecret(key, cfg.sessionKey)) {
        throw new ContractError('forbidden', 'Bad session key');
      }
      const handler = routes.control[`${method} ${url.pathname}`];
      if (!handler) throw new ContractError('not-found', `No route ${method} ${url.pathname}`);
      const input = method === 'GET' ? Object.fromEntries(url.searchParams) : await readJson(req);
      sendJson(res, 200, await handler(input));
    } catch (err: any) {
      const ce =
        err instanceof ContractError ? err : new ContractError('retry', String(err?.message || err || 'Unknown Error'));
      if (!(err instanceof ContractError)) console.error('unexpected error:', err);
      if (!res.headersSent) sendError(res, ce, STATUS_BY_KIND[ce.kind]);
      else res.destroy();
    }
  });
}
