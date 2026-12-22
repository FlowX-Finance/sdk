# Official FlowX Finance TypeScript SDK for Sui

> This repository is a read-only mirror: pull requests are ported by the FlowX team and arrive with the next sync.

`@flowx-finance/sdk` lets developers interact with FlowX protocols on Sui from TypeScript:
swap aggregator (universal router), AMM v2, CLMM v3, limit orders and DCA (auto-invest).

- Built on `@mysten/sui` **3.x** (gRPC `SuiGrpcClient`; JSON-RPC is gone). It is a **peer dependency**:
  install it yourself (`npm i @flowx-finance/sdk @mysten/sui@^3.0.1`) so your app and the SDK share one copy.
- Pure and browser-safe (no Node built-ins).
- Ships ESM (`index.esm.js`) and CJS (`index.cjs.js`). `@mysten/sui` is ESM-only, so the CJS build needs Node >= 22.12 (`require(esm)`) or a bundler.

```ts
import { SuiGrpcClient } from '@mysten/sui/grpc';
import { AggregatorQuoter, TradeBuilder, getFullnodeUrl } from '@flowx-finance/sdk';

const client = new SuiGrpcClient({ network: 'mainnet', baseUrl: getFullnodeUrl('mainnet') });
const quoter = new AggregatorQuoter('mainnet');
const routes = await quoter.getRoutes({ tokenIn, tokenOut, amountIn: '1000000000' });
const tx = await new TradeBuilder('mainnet', routes.routes)
  .sender(address)
  .slippage(5_000) // 0.5% in 1e6 BPS
  .deadline(Date.now() + 20 * 60_000)
  .build()
  .buildTransaction({ client });
```

See `CHANGELOG.md` for the 3.0.0 breaking changes.

Documentation: https://docs.flowx.finance/developer/flowx-sdk/swap-aggregator

## Development

```sh
bun install
bun run build              # ESM + CJS bundles and the .d.ts tree -> dist/
bun run typecheck
bun run test               # unit tests, no network
bun run test:mainnet-read  # read-only mainnet checks via gRPC (network)
```
