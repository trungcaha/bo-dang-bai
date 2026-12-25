// Entry point: `node dist/server.js`, configured by env vars (contract §1).
import { randomBytes } from 'node:crypto';
import { readConfig } from './config';
import { createApp } from './app';
import { Engine } from './engine';

const cfg = readConfig();
// Postiz providers read local media only from UPLOAD_DIRECTORY: that is the
// MUSE video folder here.
if (cfg.mediaRoot) process.env.UPLOAD_DIRECTORY = cfg.mediaRoot;
// Skool stores its cookies AES-encrypted with JWT_SECRET (auth.service.ts).
// MUSE passes a per-machine random JWT_SECRET from its DPAPI vault so saved
// Skool channels survive restarts; standalone runs get a fresh random key.
if (!process.env.JWT_SECRET) process.env.JWT_SECRET = randomBytes(32).toString('hex');

const engine = new Engine(cfg, process.env);
const server = createApp(cfg, engine.routes());

server.on('error', (err) => {
  console.error('BDB_ERROR', err.message);
  process.exit(1);
});
server.listen(cfg.port, '127.0.0.1', () => {
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : cfg.port;
  console.log(`BDB_READY host=127.0.0.1 port=${port} providers=${engine.providerCount} contract=1`);
});

const stop = () => server.close(() => process.exit(0));
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
