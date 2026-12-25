// Bundles the local API + Postiz providers + stubs into dist/server.js.
// Postiz files are used unchanged: every substitution is a tsconfig path or
// an alias below. Only `sharp` (native) stays external and ships in
// node_modules next to the bundle (see scripts/package.mjs).
import { build } from 'esbuild';

export const EXTERNAL = ['sharp'];

const result = await build({
  entryPoints: ['src/main.ts'],
  outfile: 'dist/server.js',
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  tsconfig: 'tsconfig.json',
  external: EXTERNAL,
  alias: {
    // The 16 providers only use google.auth, youtube, oauth2 and
    // youtubeAnalytics; the full package weighs ~100 MB on disk.
    googleapis: './stubs/googleapis-slim.ts',
    bcrypt: './stubs/bcrypt.ts',
  },
  minify: process.env.BDB_NO_MINIFY !== '1',
  keepNames: true,
  sourcemap: false,
  metafile: true,
  logLevel: 'warning',
  legalComments: 'none',
});

const bytes = Object.values(result.metafile.outputs).reduce((s, o) => s + o.bytes, 0);
console.log(`built dist/server.js ${(bytes / 1024 / 1024).toFixed(2)} MB`);
