import BN from 'bn.js';
import { describe, expect, it } from 'vitest';

import {
  AmmLiquidityMath,
  ClmmPool,
  ClmmPosition,
  ClmmTickMath,
  Coin,
  FeeAmount,
  Percent,
  Q64,
  TICK_SPACINGS,
  alignTickToSpacing,
  buildCreatePoolArgs,
  getAmountsForLiquidity,
  getLiquidityForAmounts,
  getMaxTick,
  getMinTick,
  getPairedAmount,
  getTickSpacing,
  priceToSqrtPriceX64,
  priceToTickIndex,
  sqrtPriceX64ToPriceString,
  tickIndexToPriceString,
} from '../../src';

const SUI = '0x2::sui::SUI';
const USDC = '0xdba34672e30cb065b1f93e3ab55318768fd6fef66c15942c9f7cb846e2f900e7::usdc::USDC';

describe('tick <-> sqrt price', () => {
  it('tick 0 is price 1 (sqrt = 2^64)', () => {
    expect(ClmmTickMath.tickIndexToSqrtPriceX64(0).toString()).toBe(Q64.toString());
    expect(ClmmTickMath.sqrtPriceX64ToTickIndex(Q64)).toBe(0);
  });

  it('bounds', () => {
    expect(ClmmTickMath.tickIndexToSqrtPriceX64(ClmmTickMath.MIN_TICK).toString()).toBe(
      ClmmTickMath.MIN_SQRT_RATIO.toString()
    );
    expect(ClmmTickMath.tickIndexToSqrtPriceX64(ClmmTickMath.MAX_TICK).toString()).toBe(
      ClmmTickMath.MAX_SQRT_RATIO.toString()
    );
  });

  it('round trips for many ticks (floor semantics)', () => {
    for (const t of [-443636, -200000, -73592, -1, 1, 60, 12345, 443635]) {
      const s = ClmmTickMath.tickIndexToSqrtPriceX64(t);
      expect(ClmmTickMath.sqrtPriceX64ToTickIndex(s)).toBe(t);
      expect(ClmmTickMath.sqrtPriceX64ToTickIndex(s.addn(1))).toBe(t);
    }
  });

  it('1.0001^tick price relation', () => {
    const p = Number(tickIndexToPriceString(10_000, 0, 0));
    expect(p).toBeCloseTo(1.0001 ** 10_000, 6);
  });
});

describe('human price math (decimal adjusted)', () => {
  it('price -> sqrt -> price round trip for SUI(9)/USDC(6)', () => {
    const sqrt = priceToSqrtPriceX64('0.648', 9, 6);
    expect(Number(sqrtPriceX64ToPriceString(sqrt, 9, 6))).toBeCloseTo(0.648, 12);
    // raw price = 0.648 * 1e-3 => tick ≈ ln(0.000648)/ln(1.0001)
    const tick = priceToTickIndex('0.648', 9, 6);
    expect(tick).toBe(Math.floor(Math.log(0.000648) / Math.log(1.0001)));
    // tick -73592 on a SUI(9)/USDC(6) pool = 1.0001^-73592 * 1e3 USDC per SUI
    expect(Number(tickIndexToPriceString(-73592, 9, 6))).toBeCloseTo(1.0001 ** -73592 * 1e3, 9);
  });

  it('rejects invalid prices and clamps extremes', () => {
    expect(() => priceToSqrtPriceX64(0, 9, 6)).toThrow('INVALID_PRICE');
    expect(priceToSqrtPriceX64('1e-60', 0, 0).toString()).toBe(ClmmTickMath.MIN_SQRT_RATIO.toString());
    expect(priceToSqrtPriceX64('1e60', 0, 0).toString()).toBe(ClmmTickMath.MAX_SQRT_RATIO.toString());
  });
});

describe('tick alignment (fixes legacy truncation toward zero)', () => {
  it('floors negative ticks', () => {
    expect(alignTickToSpacing(-75, 60)).toBe(-120);
    expect(alignTickToSpacing(-75, 60, 'ceil')).toBe(-60);
    expect(alignTickToSpacing(-75, 60, 'round')).toBe(-60);
    expect(alignTickToSpacing(75, 60)).toBe(60);
    expect(alignTickToSpacing(-120, 60)).toBe(-120);
  });

  it('clamps to the usable range', () => {
    expect(getMinTick(60)).toBe(-443580);
    expect(getMaxTick(60)).toBe(443580);
    expect(alignTickToSpacing(-443636, 60)).toBe(-443580);
    expect(alignTickToSpacing(443636, 200)).toBe(443600);
  });

  it('fee tier -> spacing', () => {
    expect(getTickSpacing(FeeAmount.MEDIUM)).toBe(60);
    expect(getTickSpacing(10_000)).toBe(200);
    expect(TICK_SPACINGS[FeeAmount.LOWEST]).toBe(2);
    expect(() => getTickSpacing(1234)).toThrow('UNKNOWN_FEE_TIER');
  });
});

describe('liquidity <-> amounts', () => {
  const sqrtPriceX64 = ClmmTickMath.tickIndexToSqrtPriceX64(-73592);
  const tickLower = -76800;
  const tickUpper = -70200;

  it('in range: both sides, consistent with ClmmPosition', () => {
    const liquidity = new BN('2928346360');
    const amounts = getAmountsForLiquidity({ sqrtPriceX64, tickLower, tickUpper, liquidity });
    expect(amounts.amountX.gtn(0)).toBe(true);
    expect(amounts.amountY.gtn(0)).toBe(true);

    const pool = new ClmmPool(
      '0x1',
      [new Coin(SUI, 9), new Coin(USDC, 6)],
      [],
      ['0', '0'],
      FeeAmount.MEDIUM,
      sqrtPriceX64,
      -73592,
      liquidity,
      '0',
      '0'
    );
    const position = new ClmmPosition({
      objectId: '0x2',
      owner: '0x3',
      pool,
      tickLower,
      tickUpper,
      liquidity,
      coinsOwedX: '0',
      coinsOwedY: '0',
      feeGrowthInsideXLast: '0',
      feeGrowthInsideYLast: '0',
      rewardInfos: [],
    });
    expect(position.amountX.quotient.toString()).toBe(amounts.amountX.toString());
    expect(position.amountY.quotient.toString()).toBe(amounts.amountY.toString());

    // liquidity from those amounts gives back <= the original liquidity
    const back = getLiquidityForAmounts({
      sqrtPriceX64,
      tickLower,
      tickUpper,
      amountX: amounts.amountX.toString(),
      amountY: amounts.amountY.toString(),
    });
    expect(back.lte(liquidity)).toBe(true);
    // rounding loss is tiny relative to L
    expect(liquidity.sub(back).toNumber() / liquidity.toNumber()).toBeLessThan(1e-4);

    // slippage-protected minimums never exceed the desired amounts
    const mins = position.mintAmountsWithSlippage(new Percent(1, 100));
    expect(mins.amountX.lte(position.mintAmounts.amountX)).toBe(true);
    expect(mins.amountY.lte(position.mintAmounts.amountY)).toBe(true);
  });

  it('out of range: single sided', () => {
    const below = getAmountsForLiquidity({
      sqrtPriceX64: ClmmTickMath.tickIndexToSqrtPriceX64(-80000),
      tickLower,
      tickUpper,
      liquidity: 1_000_000n,
    });
    expect(below.amountY.isZero()).toBe(true);
    expect(below.amountX.gtn(0)).toBe(true);
    const above = getAmountsForLiquidity({
      sqrtPriceX64: ClmmTickMath.tickIndexToSqrtPriceX64(-60000),
      tickLower,
      tickUpper,
      liquidity: 1_000_000n,
    });
    expect(above.amountX.isZero()).toBe(true);
    expect(above.amountY.gtn(0)).toBe(true);
  });

  it('paired amount for a deposit', () => {
    const fromX = getPairedAmount({ sqrtPriceX64, tickLower, tickUpper, amount: 1_000_000_000n, isAmountX: true });
    expect(fromX.amountX.toString()).toBe('1000000000');
    expect(fromX.amountY.gtn(0)).toBe(true);
    const fromY = getPairedAmount({
      sqrtPriceX64,
      tickLower,
      tickUpper,
      amount: fromX.amountY.toString(),
      isAmountX: false,
    });
    // symmetric within rounding
    const diff = fromY.amountX.sub(new BN(1_000_000_000)).abs();
    expect(diff.lten(1_000)).toBe(true);
    expect(() =>
      getPairedAmount({
        sqrtPriceX64: ClmmTickMath.tickIndexToSqrtPriceX64(-60000),
        tickLower,
        tickUpper,
        amount: 1n,
        isAmountX: true,
      })
    ).toThrow('RANGE_BELOW_PRICE_ONLY_Y');
  });
});

describe('create pool args (no X/Y swap)', () => {
  it('keeps order when already sorted', () => {
    const args = buildCreatePoolArgs({
      coinTypeA: SUI,
      coinTypeB: USDC,
      decimalsA: 9,
      decimalsB: 6,
      priceBPerA: '2',
      fee: FeeAmount.MEDIUM,
    });
    expect(args.reversed).toBe(false);
    expect(args.coinTypeX).toContain('::sui::SUI');
    expect(args.tickSpacing).toBe(60);
    expect(Number(sqrtPriceX64ToPriceString(args.sqrtPriceX64, 9, 6))).toBeCloseTo(2, 10);
  });

  it('sorts the pair and inverts the price when given reversed', () => {
    const args = buildCreatePoolArgs({
      coinTypeA: USDC,
      coinTypeB: SUI,
      decimalsA: 6,
      decimalsB: 9,
      priceBPerA: '0.5', // 1 USDC = 0.5 SUI  <=> 1 SUI = 2 USDC
      fee: FeeAmount.MEDIUM,
    });
    expect(args.reversed).toBe(true);
    expect(args.coinTypeX).toContain('::sui::SUI');
    expect(args.coinTypeY).toContain('::usdc::USDC');
    expect(args.decimalsX).toBe(9);
    expect(args.decimalsY).toBe(6);
    expect(Number(args.priceYPerX)).toBeCloseTo(2, 12);
    expect(Number(sqrtPriceX64ToPriceString(args.sqrtPriceX64, 9, 6))).toBeCloseTo(2, 10);
  });

  it('rejects identical coins', () => {
    expect(() =>
      buildCreatePoolArgs({ coinTypeA: SUI, coinTypeB: SUI, decimalsA: 9, decimalsB: 9, priceBPerA: 1, fee: 3000 })
    ).toThrow('IDENTICAL_COINS');
  });

  it('ClmmPool keeps reserves aligned when coins are passed reversed', () => {
    const pool = new ClmmPool('0x1', [new Coin(USDC, 6), new Coin(SUI, 9)], [], ['111', '222'], 3000, Q64, 0, 0, 0, 0);
    expect(pool.coinX.coinType).toContain('::sui::SUI');
    expect(pool.reserves).toEqual(['222', '111']);
  });
});

describe('AMM v2 math', () => {
  it('first mint = sqrt(x*y) - 1000; then proportional', () => {
    const first = AmmLiquidityMath.maxLiquidityForAmounts(new BN(0), new BN(0), new BN(0), new BN(4_000_000), new BN(1_000_000));
    expect(first.toString()).toBe((2_000_000 - 1000).toString());
    const next = AmmLiquidityMath.maxLiquidityForAmounts(
      new BN(2_000_000), // supply
      new BN(4_000_000), // reserveX
      new BN(1_000_000), // reserveY
      new BN(400_000),
      new BN(200_000)
    );
    expect(next.toString()).toBe('200000'); // min(400k*2M/4M, 200k*2M/1M)
  });
});
