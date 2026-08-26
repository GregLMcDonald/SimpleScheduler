import { build } from 'esbuild';
import { execSync } from 'node:child_process';
import { rmSync, statSync } from 'node:fs';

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

rmSync('dist/lambda.zip', { force: true });
execSync('zip -q -X lambda.zip index.mjs', { cwd: 'dist' });
const size = statSync('dist/lambda.zip').size;
console.log(`dist/lambda.zip (${(size / 1024 / 1024).toFixed(2)} MB)`);
