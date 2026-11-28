// Bundles tests/unit.test.ts with esbuild (shipped with Vite) and runs it in Node.
import { build } from 'esbuild';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import os from 'node:os';

const out = path.join(os.tmpdir(), 'nativ-unit-tests.mjs');
await build({
  entryPoints: ['tests/unit.test.ts'], bundle: true, platform: 'node', format: 'esm', outfile: out, target: 'node18',
  define: { 'import.meta.env': '{"BASE_URL":"./","DEV":false}' }, logLevel: 'warning',
  external: ['@dimforge/rapier3d-compat'],
});
await import(pathToFileURL(out).href);
