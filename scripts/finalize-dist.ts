/**
 * Post-build step reproducing the legacy @flowx-finance/sdk dist layout:
 *
 *   dist/package.json   source package.json minus scripts/devDependencies,
 *                       catalog:/workspace: resolved, + main/module/types
 *   dist/README.md
 *   dist/index.esm.js   (tsdown)
 *   dist/index.cjs.js   (tsdown)
 *   dist/index.esm.d.ts -> export * from "./src/index";
 *   dist/index.cjs.d.ts -> export * from "./src/index";
 *   dist/src/**.d.ts    (tsc declaration tree mirroring src/)
 */
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const pkgDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dist = join(pkgDir, 'dist');
const repoRoot = resolve(pkgDir, '../..');

function run(cmd: string, args: string[]) {
  const r = spawnSync(cmd, args, { cwd: pkgDir, stdio: 'inherit' });
  if (r.status !== 0) {
    throw new Error(`${cmd} ${args.join(' ')} failed (${r.status})`);
  }
}

// 1. declaration tree
run(join(pkgDir, 'node_modules/.bin/tsc'), ['-p', 'tsconfig.build.json']);

for (const f of ['index.esm.js', 'index.cjs.js', 'src/index.d.ts']) {
  if (!existsSync(join(dist, f))) throw new Error(`missing dist/${f}`);
}

// 2. d.ts stubs
const stub = 'export * from "./src/index";\n';
writeFileSync(join(dist, 'index.esm.d.ts'), stub);
writeFileSync(join(dist, 'index.cjs.d.ts'), stub);

// 3. README
copyFileSync(join(pkgDir, 'README.md'), join(dist, 'README.md'));

// 4. dist/package.json
const src = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8'));
// absent in the public mirror, where package.json has no catalog: ranges
const rootFile = join(repoRoot, 'package.json');
const rootPkg = existsSync(rootFile) ? JSON.parse(readFileSync(rootFile, 'utf8')) : {};
const catalog: Record<string, string> = rootPkg.workspaces?.catalog ?? {};

const resolveDeps = (deps?: Record<string, string>) => {
  if (!deps) return undefined;
  const out: Record<string, string> = {};
  for (const [name, range] of Object.entries(deps)) {
    if (range === 'catalog:' || range === 'catalog:default') {
      const v = catalog[name];
      if (!v) throw new Error(`no catalog entry for ${name}`);
      out[name] = v;
    } else if (range.startsWith('workspace:')) {
      throw new Error(`workspace dependency ${name} not supported in sdk dist`);
    } else {
      out[name] = range;
    }
  }
  return out;
};

const {
  scripts: _scripts,
  devDependencies: _dev,
  private: _private,
  type: _type,
  main: _main,
  module: _module,
  types: _types,
  exports: _exports,
  ...rest
} = src;

const distPkg = {
  ...rest,
  dependencies: resolveDeps(src.dependencies),
  peerDependencies: resolveDeps(src.peerDependencies),
  // legacy fields written by @nx/rollup (kept for parity)
  module: './index.esm.js',
  main: './index.cjs.js',
  // additive: explicit types entry
  types: './index.esm.d.ts',
};
if (!distPkg.peerDependencies) delete distPkg.peerDependencies;

writeFileSync(join(dist, 'package.json'), JSON.stringify(distPkg, null, 2) + '\n');
console.log('[finalize-dist] dist ready:', dist);
