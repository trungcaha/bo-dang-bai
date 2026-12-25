// Media of a post (contract §5, §6). Files must live in the MUSE video
// folder (BDB_MEDIA_ROOT), checked on the real path so `..` and links cannot
// escape. Platforms that pull the video get a random temp code that points
// to exactly one file and dies when the post finishes or after the TTL.
import { createReadStream, realpathSync, statSync } from 'node:fs';
import { extname, isAbsolute, relative } from 'node:path';
import { randomBytes } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { sendJson } from './http-util';

const MIME: Record<string, string> = {
  '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm', '.m4v': 'video/x-m4v',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.gif': 'image/gif', '.webp': 'image/webp',
};

export class MediaStore {
  private codes = new Map<string, { file: string; expires: number }>();

  constructor(
    private readonly root: string,
    private readonly ttlMs: number
  ) {}

  /** Real path of `path` when it is an existing file inside the media root, else null. */
  inside(path: string): string | null {
    if (!this.root || typeof path !== 'string' || !path) return null;
    try {
      const rootReal = realpathSync.native(this.root);
      const real = realpathSync.native(path);
      const rel = relative(rootReal, real);
      if (!rel || rel.startsWith('..') || isAbsolute(rel)) return null;
      return statSync(real).isFile() ? real : null;
    } catch {
      return null;
    }
  }

  /** A new temp code for a file already checked with inside(). Keeps the extension: providers detect video by it. */
  issue(file: string): string {
    this.sweep();
    const ext = extname(file).toLowerCase();
    const code = randomBytes(24).toString('base64url') + (/^\.[a-z0-9]{1,5}$/.test(ext) ? ext : '');
    this.codes.set(code, { file, expires: Date.now() + this.ttlMs });
    return code;
  }

  revoke(code: string) {
    this.codes.delete(code);
  }

  /** GET/HEAD /media/<code> on the public address. */
  serve(req: IncomingMessage, res: ServerResponse, url: URL) {
    const code = decodeURIComponent(url.pathname.slice('/media/'.length));
    this.sweep();
    const entry = this.codes.get(code);
    const real = entry ? this.inside(entry.file) : null;
    if (!real) return sendJson(res, 404, { error: { kind: 'not-found', message: 'Unknown media' } });

    let total = 0;
    try {
      total = statSync(real).size;
    } catch {
      return sendJson(res, 404, { error: { kind: 'not-found', message: 'Unknown media' } });
    }
    const type = MIME[extname(real).toLowerCase()] || 'application/octet-stream';
    const base = { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store' };
    const head = req.method === 'HEAD';
    const range = req.headers.range;

    if (!range) {
      res.writeHead(200, { ...base, 'Content-Length': total });
      if (head) return res.end();
      return this.pipeFile(real, res);
    }

    const m = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
    let start = -1;
    let end = -1;
    if (m && (m[1] || m[2])) {
      if (m[1]) {
        start = Number(m[1]);
        end = m[2] ? Math.min(Number(m[2]), total - 1) : total - 1;
      } else {
        const suffix = Number(m[2]);
        start = Math.max(total - suffix, 0);
        end = total - 1;
        if (suffix === 0) start = total;
      }
    }
    if (start < 0 || start >= total || end < start) {
      res.writeHead(416, { ...base, 'Content-Range': `bytes */${total}`, 'Content-Length': 0 });
      return res.end();
    }
    res.writeHead(206, { ...base, 'Content-Range': `bytes ${start}-${end}/${total}`, 'Content-Length': end - start + 1 });
    if (head) return res.end();
    this.pipeFile(real, res, { start, end });
  }

  private pipeFile(real: string, res: ServerResponse, opts?: { start: number; end: number }) {
    const stream = createReadStream(real, opts);
    res.on('close', () => stream.destroy());
    stream.on('error', () => {
      stream.destroy();
      if (!res.headersSent) {
        sendJson(res, 404, { error: { kind: 'not-found', message: 'Media read failed' } });
      } else {
        res.destroy();
      }
    });
    stream.pipe(res);
  }

  private sweep() {
    const now = Date.now();
    for (const [k, v] of this.codes) if (v.expires <= now) this.codes.delete(k);
  }
}
