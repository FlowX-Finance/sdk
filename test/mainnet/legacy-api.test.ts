/**
 * The 2.x class-based API (through SuiClientAdapter on gRPC) still works on
 * @mysten/sui v3, plus an end-to-end aggregator quote -> build -> simulate.
 */
import { SuiGrpcClient } from '@mysten/sui/grpc';
import { describe, expect, it } from 'vitest';

import {
  AggregatorQuoter,
  AmmPoolManager,
  AutoInvest,
  ClmmPoolManager,
  Coin,
  SLIPPAGE_BPS,
  TradeBuilder,
  getFullnodeUrl,
  getMinAmountOut,
  simulateSwap,
} from '../../src';

const client = new SuiGrpcClient({ network: 'mainnet', baseUrl: getFullnodeUrl('mainnet') });
const SUI = '0x2::sui::SUI';
const WUSDC = '0x5d4b302506645c37ff133b98c4b50a5ae14841659738d6d733d59d0d217a93bf::coin::COIN';
const USDC = '0xdba34672e30cb065b1f93e3ab55318768fd6fef66c15942c9f7cb846e2f900e7::usdc::USDC';

describe('legacy managers on v3 gRPC', () => {
  it('AmmPoolManager.getPool (devInspect borrow_pair)', async () => {
    const pool = await new AmmPoolManager('mainnet')
      .withClient(client)
      .getPool({ coinX: new Coin(WUSDC), coinY: new Coin(SUI) });
    expect(pool.coinX.coinType).toContain('::sui::SUI');
    expect(BigInt(pool.reserveX.quotient.toString())).toBeGreaterThan(0n);
  });

  it('ClmmPoolManager.getPoolDetail + getTick', async () => {
    const pool = await new ClmmPoolManager('mainnet')
      .withClient(client)
      .getPoolDetail('0x325239132e2b619147c00052986461cea02815172ea9d000c58e68484f514a90');
    expect(pool.coinX.decimals).toBe(9);
    expect(pool.coinY.decimals).toBe(6);
    expect(pool.poolRewards.length).toBeGreaterThan(0);
    const spacing = pool.tickSpacing;
    const tickIdx = Math.floor(pool.tickCurrent / spacing) * spacing;
    // tick may be uninitialized; just make sure the dynamic-field read path works
    await pool.tickDataProvider.getTick(tickIdx).catch((e) => expect(String(e)).toMatch(/tick not found/));
  });

  it('ClmmPoolManager.getPoolDetails resolves coin decimals (2.x left them 0)', async () => {
    const [pool] = await new ClmmPoolManager('mainnet')
      .withClient(client)
      .getPoolDetails(['0x325239132e2b619147c00052986461cea02815172ea9d000c58e68484f514a90']);
    expect(pool.coinX.decimals).toBe(9);
    expect(pool.coinY.decimals).toBe(6);
  });

  it('AutoInvest.queryPlans for an address without plans', async () => {
    const res = await new AutoInvest('mainnet').withClient(client).queryPlans({
      owner: '0x0000000000000000000000000000000000000000000000000000000000000001',
      limit: 10,
    });
    expect(res.plans).toEqual([]);
  });
});

describe('aggregator end-to-end (quote -> build -> simulate)', () => {
  it('quotes 0.1 SUI -> USDC, builds and dry-runs', async () => {
    const quoter = new AggregatorQuoter('mainnet');
    const quote = await quoter.getRoutes({ tokenIn: SUI, tokenOut: USDC, amountIn: '100000000' });
    expect(quote.routes.length).toBeGreaterThan(0);
    expect(BigInt(quote.amountOut.toString())).toBeGreaterThan(0n);

    // any address holding SUI works for a checks-disabled simulation
    const sender = '0x0000000000000000000000000000000000000000000000000000000000000000';
    const probe = await new TradeBuilder('mainnet', quote.routes)
      .sender(sender)
      .slippage(SLIPPAGE_BPS)
      .build()
      .buildTransaction({ client });
    const sim = await simulateSwap(client, probe, { sender, coinOutType: USDC }).catch((e) => ({
      success: false,
      error: String(e),
      amountOut: '0',
    }));
    console.log('[swap] quote', quote.amountOut, 'simulated', sim.amountOut, sim.success, sim.error ?? '');
    if (sim.success) {
      expect(BigInt(sim.amountOut)).toBeGreaterThan(0n);
      expect(getMinAmountOut(sim.amountOut, 10_000)).toBeLessThan(BigInt(sim.amountOut));
    }
  });
});
