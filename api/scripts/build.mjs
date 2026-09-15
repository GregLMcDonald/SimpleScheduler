import { build } from 'esbuild';
import { execSync } from 'node:child_process';
import { rmSync, statSync, utimesSync } from 'node:fs';

await build({
  entryPoints: ['src/index.ts'],
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  minify: false,
  outfile: 'dist/index.mjs',
  // The AWS SDK (CJS) uses require() internally; provide it in the ESM bundle.
  banner: {
    js: "import { createRequire } from 'node:module';\nconst require = createRequire(import.meta.url);",
  },
});

// Reproducible archive: zip stores each entry's mtime, so an unchanged bundle
// would otherwise hash differently on every build and Terraform would propose a
// no-op Lambda update. Pin the mtime; the bundle bytes themselves are deterministic.
const FIXED_MTIME = new Date('2000-01-01T00:00:00Z');
utimesSync('dist/index.mjs', FIXED_MTIME, FIXED_MTIME);
rmSync('dist/lambda.zip', { force: true });
execSync('TZ=UTC zip -q -X lambda.zip index.mjs', { cwd: 'dist' });
const size = statSync('dist/lambda.zip').size;
console.log(`dist/lambda.zip (${(size / 1024 / 1024).toFixed(2)} MB)`);
