// Builds the package MUSE ships: a folder runnable with `node.exe dist/server.js`
// (the layout muse_studio/orchestrator/bo_dang_bai.py expects).
//
//   node scripts/package.mjs [--out build/bo-dang-bai] [--with-node] [--zip] [--no-smoke]
//
// Contents: dist/server.js (bundle), node_modules/ with only sharp and its
// native libvips (the one external module), LICENSE, NOTICE, CONTRACT.md,
// package.json. --with-node also copies the running node.exe to the root;
// --zip writes <out>.zip next to the folder (what MUSE downloads).
// The smoke run starts the staged package from another folder and prints
// size, start-up time and RAM.
import { execFileSync, spawn, execSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { randomBytes } from 'node:crypto';
import net from 'node:net';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const args = process.argv.slice(2);
const outArg = args.includes('--out') ? args[args.indexOf('--out') + 1] : 'build/bo-dang-bai';
const out = resolve(root, outArg);
const withNode = args.includes('--with-node');
const smoke = !args.includes('--no-smoke');

// Runtime modules: sharp and what it requires at load time.
const RUNTIME = ['sharp', '@img', 'detect-libc', 'semver'];

const du = (p) => {
  if (!existsSync(p)) return 0;
  const s = statSync(p);
  return s.isDirectory() ? readdirSync(p).reduce((t, f) => t + du(join(p, f)), 0) : s.size;
};
const mb = (n) => (n / 1024 / 1024).toFixed(1) + ' MB';

execFileSync(process.execPath, ['build.mjs'], { cwd: root, stdio: 'inherit' });

rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, 'node_modules'), { recursive: true });
mkdirSync(join(out, 'dist'), { recursive: true });
cpSync(join(root, 'dist', 'server.js'), join(out, 'dist', 'server.js'));
for (const f of ['LICENSE', 'NOTICE', 'CONTRACT.md']) cpSync(join(root, f), join(out, f));
for (const m of RUNTIME) {
  cpSync(join(root, 'node_modules', m), join(out, 'node_modules', m), { recursive: true, dereference: true });
}
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
writeFileSync(
  join(out, 'package.json'),
  JSON.stringify({ name: pkg.name, version: pkg.version, license: pkg.license, repository: pkg.repository, private: true, main: 'dist/server.js' }, null, 2) + '\n'
);
if (withNode) cpSync(process.execPath, join(out, 'node.exe'));

const nodeSize = statSync(process.execPath).size;
const total = du(out);
console.log(`package: ${out}`);
console.log(`  bundle ${mb(du(join(out, 'dist')))} + native node_modules ${mb(du(join(out, 'node_modules')))} = ${mb(total - (withNode ? nodeSize : 0))}`);
console.log(`  with node.exe ${process.version} (${mb(nodeSize)}): ${mb(total + (withNode ? 0 : nodeSize))}`);

if (smoke) await smokeRun();

if (args.includes('--zip')) {
  const zip = `${out}.zip`;
  rmSync(zip, { force: true });
  // bsdtar ships with Windows 10+ and writes zip with -a
  execFileSync('tar', ['-a', '-c', '-f', zip, '-C', out, '.'], { stdio: 'inherit' });
  console.log(`zip: ${zip} (${mb(statSync(zip).size)})`);
}

async function smokeRun() {
  const srv = net.createServer();
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port;
  await new Promise((r) => srv.close(r));
  const media = join(tmpdir(), `bdb-smoke-${randomBytes(4).toString('hex')}`);
  mkdirSync(media, { recursive: true });
  const key = randomBytes(8).toString('hex');
  const started = Date.now();
  // cwd elsewhere: the package must not depend on the source tree
  const proc = spawn(process.execPath, [join(out, 'dist', 'server.js')], {
    cwd: tmpdir(),
    env: { SystemRoot: process.env.SystemRoot, PATH: process.env.PATH, BDB_PORT: String(port), BDB_SESSION_KEY: key, BDB_MEDIA_ROOT: media },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  proc.stdout.on('data', (d) => (log += d));
  proc.stderr.on('data', (d) => (log += d));
  try {
    await new Promise((res, rej) => {
      const t = setTimeout(() => rej(new Error('package did not start:\n' + log)), 20000);
      proc.stdout.on('data', () => log.includes('BDB_READY') && (clearTimeout(t), res()));
      proc.on('exit', (c) => (clearTimeout(t), rej(new Error(`package exited ${c}:\n${log}`))));
    });
    const startMs = Date.now() - started;
    const health = await (await fetch(`http://127.0.0.1:${port}/health`)).json();
    const list = await (await fetch(`http://127.0.0.1:${port}/providers`, { headers: { 'X-Bdb-Session': key } })).json();
    if (!health.ok || list.providers.length !== 16) throw new Error('smoke check failed');
    const rss = process.platform === 'win32'
      ? Number(execSync(`powershell -NoProfile -Command "(Get-Process -Id ${proc.pid}).WorkingSet64"`).toString().trim())
      : Number(execSync(`ps -o rss= -p ${proc.pid}`).toString().trim()) * 1024;
    console.log(`smoke: started in ${startMs} ms, ${list.providers.length} providers, RAM ${mb(rss)} (idle)`);
  } finally {
    proc.removeAllListeners('exit');
    proc.kill();
    rmSync(media, { recursive: true, force: true });
  }
}
