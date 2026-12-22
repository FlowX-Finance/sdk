import { describe, expect, it } from 'vitest';

import {
  SLIPPAGE_BPS,
  computeSpotPriceImpact,
  computeUsdPriceImpact,
  fromRawAmount,
  getExecutionPrice,
  getMaxAmountIn,
  getMaxSpendable,
  getMinAmountOut,
  getPriceImpactSeverity,
  getQuoteDeviation,
  getSlippageWarning,
  getUsdValues,
  mulDivFloor,
  requiresSwapConfirmation,
  slippageBpsToPercent,
  slippagePercentToBps,
  toRawAmount,
} from '../../src';

describe('decimal conversions', () => {
  it('toRawAmount / fromRawAmount', () => {
    expect(toRawAmount('1.5', 9)).toBe(1_500_000_000n);
    expect(toRawAmount('0.0000000019', 9)).toBe(1n); // truncates
    expect(toRawAmount(2, 6)).toBe(2_000_000n);
    expect(fromRawAmount(1_500_000_000n, 9)).toBe('1.5');
    expect(fromRawAmount('1', 6)).toBe('0.000001');
    expect(() => toRawAmount('-1', 9)).toThrow();
    expect(() => toRawAmount('abc', 9)).toThrow();
  });
});

describe('slippage (1e6 BPS)', () => {
  it('converts percent <-> bps', () => {
    expect(SLIPPAGE_BPS).toBe(1_000_000);
    expect(slippagePercentToBps(0.5)).toBe(5_000);
    expect(slippagePercentToBps('1')).toBe(10_000);
    expect(slippagePercentToBps(150)).toBe(1_000_000); // clamped
    expect(slippagePercentToBps(-1)).toBe(0);
    expect(slippageBpsToPercent(5_000)).toBe(0.5);
  });

  it('min received / max sent', () => {
    expect(getMinAmountOut(1_000_000n, 10_000)).toBe(990_000n); // 1%
    expect(getMinAmountOut('999', 5_000)).toBe(994n); // floor(994.005)
    expect(getMinAmountOut(1000, 0)).toBe(1000n);
    expect(getMinAmountOut(1000, SLIPPAGE_BPS)).toBe(0n);
    expect(getMaxAmountIn(1_000_000n, 10_000)).toBe(1_010_000n);
    expect(getMaxAmountIn(999n, 5_000)).toBe(1004n); // ceil(1003.995)
    expect(() => getMinAmountOut(1, SLIPPAGE_BPS + 1)).toThrow('INVALID_SLIPPAGE');
    expect(() => getMinAmountOut(1, 0.5)).toThrow('INVALID_SLIPPAGE');
  });

  it('slippage warnings', () => {
    expect(getSlippageWarning(0.01)).toBe('too-low');
    expect(getSlippageWarning(0.5)).toBeNull();
    expect(getSlippageWarning(10)).toBe('too-high');
  });
});

describe('price impact', () => {
  const base = { decimalsIn: 9, decimalsOut: 6 };

  it('USD price impact matches the legacy formula (positive = loss)', () => {
    // 10 SUI @ $2 = $20 in, 19 USDC @ $1 = $19 out -> 5% loss
    const impact = computeUsdPriceImpact({
      ...base,
      amountIn: 10_000_000_000n,
      amountOut: 19_000_000n,
      priceInUsd: 2,
      priceOutUsd: '1',
    });
    expect(impact).toBeCloseTo(5, 10);
    const gain = computeUsdPriceImpact({
      ...base,
      amountIn: 10_000_000_000n,
      amountOut: 21_000_000n,
      priceInUsd: 2,
      priceOutUsd: 1,
    });
    expect(gain).toBeCloseTo(-5, 10);
  });

  it('is incalculable without prices', () => {
    expect(
      computeUsdPriceImpact({ ...base, amountIn: 1n, amountOut: 1n, priceInUsd: 0, priceOutUsd: 1 })
    ).toBeNull();
    expect(
      computeUsdPriceImpact({ ...base, amountIn: 1n, amountOut: 1n, priceInUsd: 1, priceOutUsd: undefined })
    ).toBeNull();
  });

  it('USD values and loss', () => {
    const v = getUsdValues({
      ...base,
      amountIn: 1_000_000_000_000n, // 1000 SUI
      amountOut: 1_500_000_000n, // 1500 USDC
      priceInUsd: 3,
      priceOutUsd: 1,
    });
    expect(v.amountInUsd).toBe(3000);
    expect(v.amountOutUsd).toBe(1500);
    expect(v.lossUsd).toBe(1500);
  });

  it('spot price impact', () => {
    // spot 2 USDC/SUI; 10 SUI -> 19.8 USDC => exec 1.98 => 1% impact
    expect(
      computeSpotPriceImpact({ ...base, amountIn: 10_000_000_000n, amountOut: 19_800_000n, spotPrice: 2 })
    ).toBeCloseTo(1, 10);
    expect(computeSpotPriceImpact({ ...base, amountIn: 0n, amountOut: 1n, spotPrice: 2 })).toBeNull();
  });

  it('execution price', () => {
    expect(getExecutionPrice(2_000_000_000n, 3_000_000n, 9, 6)).toBe('1.5');
    expect(getExecutionPrice(0n, 3n, 9, 6)).toBe('0');
  });

  it('severity thresholds 3 / 5', () => {
    expect(getPriceImpactSeverity(0.5)).toBe('low');
    expect(getPriceImpactSeverity(3)).toBe('low');
    expect(getPriceImpactSeverity(4)).toBe('medium');
    expect(getPriceImpactSeverity(5)).toBe('medium');
    expect(getPriceImpactSeverity(5.01)).toBe('high');
    expect(getPriceImpactSeverity(null)).toBe('incalculable');
    expect(getPriceImpactSeverity(-2)).toBe('low');
  });
});

describe('swap confirmation rules', () => {
  it('requires confirmation on high/incalculable impact, big loss or re-quote drift', () => {
    expect(requiresSwapConfirmation({ priceImpactPercent: 1 }).required).toBe(false);
    expect(requiresSwapConfirmation({ priceImpactPercent: 6 }).reasons).toEqual(['price-impact-high']);
    expect(requiresSwapConfirmation({ priceImpactPercent: null }).reasons).toEqual([
      'price-impact-incalculable',
    ]);
    expect(requiresSwapConfirmation({ priceImpactPercent: 1, lossUsd: 1500 }).reasons).toEqual([
      'loss-too-high',
    ]);
    expect(requiresSwapConfirmation({ priceImpactPercent: 1, quoteDeviation: 0.006 }).reasons).toEqual([
      'price-updated',
    ]);
  });

  it('quote deviation', () => {
    expect(getQuoteDeviation(1000n, 1005n)).toBeCloseTo(0.005);
    expect(getQuoteDeviation(1000n, 990n)).toBeCloseTo(0.01);
    expect(getQuoteDeviation(0n, 0n)).toBe(0);
    expect(getQuoteDeviation(0n, 1n)).toBe(Infinity);
  });
});

describe('balances', () => {
  it('reserves gas only for SUI', () => {
    expect(getMaxSpendable(1_000_000_000n, '0x2::sui::SUI')).toBe(700_000_000n);
    expect(
      getMaxSpendable(
        100_000_000n,
        '0x0000000000000000000000000000000000000000000000000000000000000002::sui::SUI'
      )
    ).toBe(0n);
    expect(getMaxSpendable(5n, '0xabc::usdc::USDC')).toBe(5n);
  });

  it('mulDivFloor', () => {
    expect(mulDivFloor(10n, 3n, 4n)).toBe(7n);
    expect(() => mulDivFloor(1n, 1n, 0n)).toThrow();
  });
});
