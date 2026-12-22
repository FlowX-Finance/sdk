import { defineConfig } from 'tsdown';

/**
 * JS bundles only. Declarations are emitted by `tsc -p tsconfig.build.json`
 * into dist/src/** to reproduce the legacy (2.x) published layout, and
 * scripts/finalize-dist.ts writes the stubs + dist/package.json.
 */
export default defineConfig({
  entry: { index: 'src/index.ts' },
  format: ['esm', 'cjs'],
  outDir: 'dist',
  platform: 'neutral',
  target: 'es2022',
  dts: false,
  sourcemap: false, // parity: 2.x shipped no source maps
  clean: true,
  hash: false,
  exports: false,
  publint: false,
  outExtensions: ({ format }) => ({
    js: format === 'es' ? '.esm.js' : '.cjs.js',
  }),
});
