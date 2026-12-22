/**
 * Parity checks on dist/:
 *  - layout files present
 *  - ESM and CJS bundles export the same names
 *  - every 2.1.0 export of a kept module is still exported
 *  - bundles only import declared dependencies
 */
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const pkgDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dist = join(pkgDir, 'dist');

const LEGACY_2_1_0 = `ADDRESS_ZERO AggregatorQuoter AmmLiquidityMath AmmPool AmmPoolManager AmmPosition AmmPositionManager
AutoInvest BPS BasePool Bridge CONFIGS ClmmLiquidityMath ClmmPool ClmmPoolManager ClmmPosition
ClmmPositionManager ClmmSqrtPriceMath ClmmTickMath Coin CoinAmount CoinProvider Commission CommissionType
CustomError DEADLINE_TIME_SECONDS DEFAULT_CACHE_EXPIRATION_TIME_SECONDS DEFAULT_CONCURRENCY DEFAULT_DECIMAL
FLOAT_SCALING FaaSPool FaaSPoolManager FaaSPosition FaaSPositionManager FlowXPriceProvider Fraction
GraphqlProvider LimitOrderBuilder MAPPING_INVESTMENT_OBJECT_ID MAPPING_PACKAGE_ID
MAX_OBJECTS_DEV_INSPECT_PER_QUERY MAX_OBJECTS_PER_QUERY MODULE_AUTO_INVEST MODULE_COMMISSION
MODULE_COMMISSION_TYPE MODULE_OPTION MODULE_PLAN_QUERY MODULE_UNIVERSAL_ROUTER MaxUint256 MaxUint64
MultiTradesBuilder NoTickDataProvider ONE ONE_DAY ONE_HOUR ONE_MINUTE ONE_MONTH ONE_WEEK ObjectId OrderBCS
PartnerManager Percent PerpBonus Plan PlanBuilder PlanStatus Price PricePredict PromiseAll Protocol Q128
Q64 QueryResultBCS Rebalancer Rounding Route STD_PACKAGE_ID SUI_PACKAGE_ID SubscriptionCycle SuiBatchClient
Swap Tick TickLibrary TickList TickListDataProvider TickOnchainDataProvider Trade TradeBuilder TxBuilder
TypeNameBCS ZERO ZapCalculator bigNumberUtils calculateExecutionPrice calculateSubscriptionInterval
closestActiveRange encodeSqrtRatioX64 fetchCoin getAllDynamicFields getAllOwnedObjects
getDeadlineAtTimestampMs isSorted isSortedSymbols maxBn minBn multiGetObjects now nowInMilliseconds
priceToClosestTick reflect removeEmptyFields sdk sdkCache shortedCoinType sqrtBn sqrtPriceX64ToPrice
standardShortCoinType sumBn tickToPrice toSeconds`.split(/\s+/);
const REMOVED = new Set([
  'Bridge', 'FaaSPool', 'FaaSPoolManager', 'FaaSPosition', 'FaaSPositionManager', 'PerpBonus', 'PricePredict', 'sdk',
]);

let failed = false;
const fail = (msg: string) => {
  failed = true;
  console.error('✗', msg);
};

for (const f of ['package.json', 'README.md', 'index.esm.js', 'index.cjs.js', 'index.esm.d.ts', 'index.cjs.d.ts', 'src/index.d.ts']) {
  if (!existsSync(join(dist, f))) fail(`missing dist/${f}`);
}
for (const f of ['index.esm.d.ts', 'index.cjs.d.ts']) {
  if (readFileSync(join(dist, f), 'utf8') !== 'export * from "./src/index";\n') fail(`${f} stub differs`);
}
const distPkg = JSON.parse(readFileSync(join(dist, 'package.json'), 'utf8'));
if (distPkg.main !== './index.cjs.js' || distPkg.module !== './index.esm.js') fail('dist package.json main/module');
for (const field of ['scripts', 'devDependencies']) if (distPkg[field]) fail(`dist package.json has ${field}`);
for (const [k, v] of Object.entries<string>({ ...distPkg.dependencies, ...distPkg.peerDependencies })) {
  if (/^(catalog|workspace):/.test(v)) fail(`unresolved ${k}@${v}`);
}
// @mysten/sui must be a peer (one copy shared with the host app), never bundled as a regular dep
if (distPkg.dependencies?.['@mysten/sui']) fail('@mysten/sui must not be a regular dependency');
if (distPkg.peerDependencies?.['@mysten/sui'] !== '^3.0.1') fail('@mysten/sui peerDependency must be ^3.0.1');

const esm = Object.keys(await import(pathToFileURL(join(dist, 'index.esm.js')).href)).sort();
const cjs = Object.keys(createRequire(import.meta.url)(join(dist, 'index.cjs.js'))).sort();
if (esm.join() !== cjs.join()) fail('ESM and CJS export lists differ');
const missing = LEGACY_2_1_0.filter((n) => !REMOVED.has(n) && !esm.includes(n));
if (missing.length) fail(`missing legacy exports: ${missing.join(', ')}`);

const deps = new Set([...Object.keys(distPkg.dependencies ?? {}), ...Object.keys(distPkg.peerDependencies ?? {})]);
const imported = new Set<string>();
for (const m of readFileSync(join(dist, 'index.esm.js'), 'utf8').matchAll(/^import .* from "([^"]+)"/gm)) imported.add(m[1]);
for (const m of readFileSync(join(dist, 'index.cjs.js'), 'utf8').matchAll(/require\("([^"]+)"\)/g)) imported.add(m[1]);
for (const spec of imported) {
  const name = spec.startsWith('@') ? spec.split('/').slice(0, 2).join('/') : spec.split('/')[0];
  if (!deps.has(name)) fail(`bundle imports undeclared dependency ${spec}`);
}

console.log(`exports: ${esm.length} (legacy kept: ${LEGACY_2_1_0.length - REMOVED.size}, new: ${esm.filter((n) => !LEGACY_2_1_0.includes(n)).length})`);
console.log(`external imports: ${[...imported].sort().join(', ')}`);
if (failed) process.exit(1);
console.log('✓ dist parity checks passed');
