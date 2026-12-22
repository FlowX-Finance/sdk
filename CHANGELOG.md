# Changelog

## 3.0.1 (2026-12-23)

- No code changes since 3.0.0; released together with `@flowx-finance/swap-widget` 3.0.1.

## 3.0.0 (2026-12-22) — BREAKING

### Post-quantum accounts (2026-12-22)
- Built and tested with `@mysten/sui` 3.2.0 (peer range stays `^3.0.1`). Swap builders and readers only use the sender
  address, so ML-DSA-65 (post-quantum) accounts need no SDK-specific handling.

### Aggregator sources (2026-12-10)
- Removed `BROKEN_SOURCES` (AFTERMATH, BLUEFIN, BOLT). `DEFAULT_EXCLUDED_SOURCES` is `[FLOWX_PMM]` again (2.x default);
  `batchQuote` / `getMultipleRoutes` no longer add exclusions. The entries below about `BROKEN_SOURCES` are superseded.

Rebuilt in the Bun monorepo (`packages/sdk`), built with tsdown; the published
`dist/` keeps the 2.x layout (`index.esm.js`, `index.cjs.js`, `index.{esm,cjs}.d.ts`
stubs, `src/**.d.ts`, `package.json` with `main`/`module`, README) and adds `types`.

### Breaking: removed modules / exports
Dropped modules: `faas`, `bridge`, `perp_v1`, `price-predict`, `meta-ag` (was never exported), `lib`.
Removed root exports:
- `FaaSPool`, `FaaSPoolManager`, `FaaSPosition`, `FaaSPositionManager` (faas)
- `Bridge` (bridge)
- `PerpBonus` (perp_v1)
- `PricePredict` (price-predict; also the `IPricePredictPool` type)
- `sdk` (placeholder `() => 'sdk'`)
Every other 2.1.0 root export is kept with the same name (checked by `scripts/check-dist.ts`).

### Breaking: `@mysten/sui` 3
- `@mysten/sui` is now a **peerDependency** (`^3.0.1`; ESM-only, gRPC `SuiGrpcClient`; JSON-RPC removed)
  instead of a pinned regular dependency, so the host app and the SDK share one copy (two copies break
  `instanceof Transaction` / client checks). Install it next to the SDK: `npm i @flowx-finance/sdk @mysten/sui@^3.0.1`.
  The CJS bundle needs Node >= 22.12 (`require(esm)`) or a bundler. `engines.node >= 22.12`.
- `@mysten/sui.js` and `@flowx-finance/sui` are no longer used. `getFullnodeUrl` is now a
  local helper (exported, plus `SUI_FULLNODE_URL`) returning the public fullnode URL.
- `SuiClientAdapter` adapted to v3: missing dynamic fields return `{data: null}` instead of throwing;
  `listDynamicFields` value/type semantics re-verified on mainnet.

### Breaking: behaviour fixes
- **Aggregator sources**: `getRoutes` now excludes `DEFAULT_EXCLUDED_SOURCES` = `FLOWX_PMM` (as 2.x) +
  `BROKEN_SOURCES` (`AFTERMATH`) when `excludeSources` is omitted; `batchQuote` / `getMultipleRoutes`
  exclude `BROKEN_SOURCES`. Every Aftermath hop currently aborts on-chain
  (`0xc4049b…::swap::assert_protocol_version`, code 40) because FlowX's Aftermath wrapper is linked
  against an outdated Aftermath package. Pass `excludeSources` explicitly to override.
- **Quoter API key**: `batchQuote` sent `?apiKey=undefined` when no key was set; the parameter is now
  omitted when unset (`getMultipleRoutes` also sends it when set).
- **Deadlines**: `TradeBuilder`, `MultiTradesBuilder`, `AmmPositionManager`, `ClmmPositionManager` and
  `Rebalancer` no longer default to `Number.MAX_SAFE_INTEGER` (no protection). The default is now
  now + 20 min (`DEADLINE_TIME_SECONDS`), evaluated at build time; explicit deadlines must be a
  future ms timestamp at most 1 year ahead, otherwise `INVALID_DEADLINE` is thrown
  (`resolveDeadline`). `deadline` became optional in CLMM increase/decrease options.
- `TradeBuilder.recipient()` is now honoured (2.x never passed it to `Trade`). With a recipient,
  `Trade.swap()` transfers the output and returns `void`, like `buildTransaction`.
- `LimitOrderBuilder.placeOrder` accepted no explicit `coinIn` (inverted invariant); it now accepts
  either `coinIn(...)` or `amountIn` + `sender`.
- `ClmmPool` / `AmmPool` constructors reorder `reserves` together with `coins` when the coins are
  passed unsorted (2.x paired X with Y's reserve).
- `ClmmPoolManager.getPoolDetails` / `getPools` / `ClmmPositionManager.getUserPositions` now resolve
  coin decimals (2.x used 0, breaking `Price`, `ZapCalculator` and `Rebalancer` math).
- `ClmmPosition.getRewards()` no longer throws when the pool has zero active liquidity.
- `Rebalancer` now applies `priceImpactPercentThreshold` (it was ignored).
- `AmmPositionManager.increaseLiquidity` uses the gas coin for SUI (type comparison was not normalized).
- `AutoInvest.queryPlans` returns an empty result for owners without plans instead of a BCS error.
- `AmmLiquidityMath.getLiquidityFeeMintAmount` compares BN values instead of references.

### Dependencies
Removed: `@mysten/sui.js`, `d3`, `lodash`, `node-cache`, `crypto-js`, `graphql-request`, `p-limit`,
`object-hash`, `buffer`, `aftermath-ts-sdk`, `@cetusprotocol/aggregator-sdk`,
`@bluefin-exchange/bluefin7k-aggregator-sdk` (and the root `patches/`). Replaced by small internal
helpers / `fetch` / `Uint8Array`, so the SDK no longer needs Node built-ins (browser-safe).
`sdkCache` keeps the node-cache `get/set(key, value, ttlSeconds)` subset. `GraphqlProvider.client` is
now a fetch-based client with the same `request(query, variables)` method.
Pyth helpers (`SuiPythClient`, `SuiPriceServiceConnection`) use `Uint8Array` instead of `Buffer`.
Kept: `@mysten/sui`, `bn.js`, `bignumber.js` (11.x), `tiny-invariant`, `json-bigint`.

### Added
- Config re-exports without name collisions: `AGGREGATOR_CONFIGS`, `CLMM_CONFIGS`, `AMM_CONFIGS`,
  `LIMIT_ORDER_CONFIGS`, `DCA_CONFIGS`, `FeeAmount`, `TICK_SPACINGS`.
- On-chain readers (explicit `SuiGrpcClient`, no backend):
  AMM `listAmmPairs`, `getAllAmmPairs`, `getAmmPair`, `getUserAmmLpPositions`;
  CLMM `getAllClmmPoolRefs`, `getClmmPoolStates`, `findClmmPools`, `getClmmPoolTicks`, `getClmmTick`,
  `getUserClmmPositions`, `getClmmPosition`, `getClmmPendingRewards`;
  limit order `getOpenLimitOrders`, `getAllOpenLimitOrders`, `getLimitOrder`;
  DCA `getDcaPlans`, `getAllDcaPlans`, `getDcaAccountBalance`; `simulateReturnValues`.
- Swap helpers: `simulateSwap`, `summarizeSwapEvents`, `executeShioAuction` (MEV protection).
- Pure math: slippage / min-received / price impact / confirmation rules (`swapMath`), and CLMM
  price/tick/liquidity helpers incl. `buildCreatePoolArgs` + `ClmmPoolManager.createPoolFromPrice`
  (sorted X/Y, inverted price), `alignTickToSpacing` (correct for negative ticks).
- `TxBuilder#withClient(client)` per-instance client; default client cached per network.
