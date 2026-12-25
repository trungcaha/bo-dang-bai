// Copies the Postiz files the Bo dang bai needs, byte for byte, from a pinned
// Postiz commit into ./postiz. Postiz files are never edited by hand: every
// difference with Postiz lives in stubs/ (wired by tsconfig paths and build
// aliases), so upgrading Postiz is "change POSTIZ_COMMIT, run this, run tests".
//
// Usage:
//   node scripts/sync-postiz.mjs <path-to-postiz-clone> [--commit <sha>] [--check]
//
// The clone may be sparse: files are read with `git show <commit>:<path>`.
// --check only compares and exits 1 if ./postiz differs from the commit.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync, existsSync, rmSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

export const POSTIZ_COMMIT = '132859f';

const NEST = 'libraries/nestjs-libraries/src';
const HELP = 'libraries/helpers/src';

// The 16 providers of the "Add channel" grid (spec, "Phạm vi nền tảng").
const PROVIDERS = [
  'x', 'linkedin', 'linkedin.page', 'reddit', 'instagram', 'instagram.standalone',
  'facebook', 'threads', 'youtube', 'gmb', 'pinterest', 'discord', 'telegram',
  'wordpress', 'skool', 'tumblr',
];

const DTOS = [
  'discord.dto', 'dribbble.dto', 'facebook.dto', 'gmb.settings.dto', 'instagram.dto',
  'linkedin.dto', 'pinterest.dto', 'reddit.dto', 'skool.dto', 'tumblr.dto',
  'wordpress.dto', 'x.dto', 'youtube.settings.dto',
];

export const FILES = [
  `${NEST}/integrations/social.abstract.ts`,
  `${NEST}/integrations/social/social.integrations.interface.ts`,
  ...PROVIDERS.map((p) => `${NEST}/integrations/social/${p}.provider.ts`),
  ...DTOS.map((d) => `${NEST}/dtos/posts/providers-settings/${d}.ts`),
  `${NEST}/dtos/media/media.dto.ts`,
  `${NEST}/dtos/webhooks/ssrf.safe.dispatcher.ts`,
  `${NEST}/dtos/webhooks/webhook.url.validator.ts`,
  `${NEST}/services/make.secure.id.ts`,
  `${NEST}/services/make.is.ts`,
  `${HELP}/utils/timer.ts`,
  `${HELP}/utils/has.extension.ts`,
  `${HELP}/utils/valid.url.path.ts`,
  `${HELP}/utils/strip.html.validation.ts`,
  `${HELP}/utils/strip.links.ts`,
  `${HELP}/auth/auth.service.ts`,
];

const here = dirname(dirname(fileURLToPath(import.meta.url)));
const outRoot = join(here, 'postiz');

function listFiles(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? listFiles(p) : [p];
  });
}

function main() {
  const args = process.argv.slice(2);
  const src = args.find((a) => !a.startsWith('--') && args[args.indexOf(a) - 1] !== '--commit');
  const commitIdx = args.indexOf('--commit');
  const commit = commitIdx >= 0 ? args[commitIdx + 1] : POSTIZ_COMMIT;
  const check = args.includes('--check');
  if (!src) {
    console.error('usage: node scripts/sync-postiz.mjs <postiz-clone> [--commit <sha>] [--check]');
    process.exit(2);
  }

  const differ = [];
  for (const file of FILES) {
    const content = execFileSync('git', ['-C', src, 'show', `${commit}:${file}`], {
      maxBuffer: 64 * 1024 * 1024,
    });
    const dest = join(outRoot, file);
    const current = existsSync(dest) ? readFileSync(dest) : null;
    if (!current || !current.equals(content)) {
      differ.push(file);
      if (!check) {
        mkdirSync(dirname(dest), { recursive: true });
        writeFileSync(dest, content);
      }
    }
  }

  const wanted = new Set(FILES.map((f) => join(outRoot, f)));
  const extra = listFiles(outRoot).filter((f) => !wanted.has(f));
  if (!check) for (const f of extra) rmSync(f);

  if (check) {
    if (differ.length || extra.length) {
      console.error(`postiz/ differs from Postiz ${commit}:`);
      for (const f of differ) console.error('  changed/missing', f);
      for (const f of extra) console.error('  extra', relative(here, f));
      process.exit(1);
    }
    console.log(`postiz/ matches Postiz ${commit} (${FILES.length} files)`);
    return;
  }
  console.log(`synced ${FILES.length} files from Postiz ${commit} (${differ.length} updated, ${extra.length} removed)`);
}

main();
