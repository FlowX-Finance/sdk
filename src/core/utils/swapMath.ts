/**
 * Pure swap / liquidity math shared by the web app and the swap widget:
 * slippage (1e6 BPS), min-received / max-sent, price impact, loss checks,
 * quote deviation, decimal <-> raw conversions. No network, browser-safe.
 *
 * Conventions:
 *  - Raw amounts are integer strings / bigint in the coin's smallest unit.
 *  - Slippage is expressed in SLIPPAGE_BPS units (1_000_000 = 100%), like
 *    `TradeBuilder.slippage()` and the on-chain universal router.
 *  - Price impact is returned in PERCENT and is POSITIVE for a loss
 *    (legacy formula `(outUsd - inUsd) / inUsd * -100`).
 */
import BigNumber from 'bignumber.js';

import { BigintIsh } from '../constants';

export const SLIPPAGE_BPS = 1_000_000;
/** UI thresholds carried over from the legacy swap. */
export const PRICE_IMPACT_WARNING_PERCENT = 3;
export const PRICE_IMPACT_CONFIRM_PERCENT = 5;
export const LOSS_USD_CONFIRM_THRESHOLD = 1000;
export const QUOTE_DEVIATION_THRESHOLD = 0.005;
/** Slippage hints. */
export const SLIPPAGE_LOW_WARNING_PERCENT = 0.05;
export const SLIPPAGE_HIGH_WARNING_PERCENT = 5;
/** SUI kept aside for gas when the user spends "max" SUI. */
export const SUI_GAS_RESERVE_MIST = 300_000_000n;

const toBigInt = (v: BigintIsh | bigint): bigint => {
  if (typeof v === 'bigint') return v;
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) throw new Error('INVALID_AMOUNT');
    return BigInt(Math.trunc(v));
  }
  return BigInt(v.toString());
};

/* ------------------------------ conversions ------------------------------ */

/** "1.5" (decimals 9) -> 1500000000n. Truncates extra decimals. */
export function toRawAmount(amount: string | number, decimals: number): bigint {
  const bn = new BigNumber(amount);
  if (!bn.isFinite() || bn.isNegative()) throw new Error('INVALID_AMOUNT');
  return BigInt(bn.shiftedBy(decimals).integerValue(BigNumber.ROUND_DOWN).toFixed(0));
}

/** 1500000000n (decimals 9) -> "1.5" */
export function fromRawAmount(raw: BigintIsh | bigint, decimals: number): string {
  return new BigNumber(toBigInt(raw).toString()).shiftedBy(-decimals).toFixed();
}

/* -------------------------------- slippage ------------------------------- */

/** 0.5 (%) -> 5000. Clamped to [0, 100]%. */
export function slippagePercentToBps(percent: number | string): number {
  const p = new BigNumber(percent);
  if (!p.isFinite()) throw new Error('INVALID_SLIPPAGE');
  const clamped = BigNumber.max(0, BigNumber.min(100, p));
  return clamped.multipliedBy(SLIPPAGE_BPS / 100).integerValue(BigNumber.ROUND_DOWN).toNumber();
}

export function slippageBpsToPercent(bps: number): number {
  return (bps * 100) / SLIPPAGE_BPS;
}

const checkBps = (bps: number) => {
  if (!Number.isInteger(bps) || bps < 0 || bps > SLIPPAGE_BPS) throw new Error('INVALID_SLIPPAGE');
};

/** Minimum received = floor(amountOut * (1 - slippage)). */
export function getMinAmountOut(amountOut: BigintIsh | bigint, slippageBps: number): bigint {
  checkBps(slippageBps);
  return (toBigInt(amountOut) * BigInt(SLIPPAGE_BPS - slippageBps)) / BigInt(SLIPPAGE_BPS);
}

/** Maximum sent = ceil(amountIn * (1 + slippage)). */
export function getMaxAmountIn(amountIn: BigintIsh | bigint, slippageBps: number): bigint {
  checkBps(slippageBps);
  const num = toBigInt(amountIn) * BigInt(SLIPPAGE_BPS + slippageBps);
  const den = BigInt(SLIPPAGE_BPS);
  return (num + den - 1n) / den;
}

export type SlippageWarning = 'too-low' | 'too-high' | null;

/** UI hint: < 0.05% may fail, > 5% risks being front-run. */
export function getSlippageWarning(slippagePercent: number): SlippageWarning {
  if (slippagePercent < SLIPPAGE_LOW_WARNING_PERCENT) return 'too-low';
  if (slippagePercent > SLIPPAGE_HIGH_WARNING_PERCENT) return 'too-high';
  return null;
}

/* ------------------------------ price impact ----------------------------- */

export interface UsdPriceImpactInput {
  amountIn: BigintIsh | bigint;
  amountOut: BigintIsh | bigint;
  decimalsIn: number;
  decimalsOut: number;
  priceInUsd: number | string | null | undefined;
  priceOutUsd: number | string | null | undefined;
}

export interface UsdValues {
  amountInUsd: number;
  amountOutUsd: number;
  /** inUsd - outUsd (positive = loss) */
  lossUsd: number;
}

export function getUsdValues(input: UsdPriceImpactInput): UsdValues {
  const inUsd = new BigNumber(fromRawAmount(input.amountIn, input.decimalsIn)).multipliedBy(
    input.priceInUsd ?? 0
  );
  const outUsd = new BigNumber(fromRawAmount(input.amountOut, input.decimalsOut)).multipliedBy(
    input.priceOutUsd ?? 0
  );
  return {
    amountInUsd: inUsd.toNumber(),
    amountOutUsd: outUsd.toNumber(),
    lossUsd: inUsd.minus(outUsd).toNumber(),
  };
}

/**
 * USD price impact in percent (positive = loss), the legacy swap formula.
 * Returns `null` ("Incalculable") when either side has no USD value.
 */
export function computeUsdPriceImpact(input: UsdPriceImpactInput): number | null {
  const { amountInUsd, amountOutUsd } = getUsdValues(input);
  if (!(amountInUsd > 0) || !(amountOutUsd > 0)) return null;
  return ((amountOutUsd - amountInUsd) / amountInUsd) * -100;
}

/**
 * Price impact versus a spot / mid price (positive = loss, percent).
 * `spotPrice` = units of coinOut per 1 coinIn, human (decimal-adjusted).
 */
export function computeSpotPriceImpact(input: {
  amountIn: BigintIsh | bigint;
  amountOut: BigintIsh | bigint;
  decimalsIn: number;
  decimalsOut: number;
  spotPrice: number | string;
}): number | null {
  const spot = new BigNumber(input.spotPrice);
  const amountIn = new BigNumber(fromRawAmount(input.amountIn, input.decimalsIn));
  if (!spot.gt(0) || !amountIn.gt(0)) return null;
  const exec = new BigNumber(fromRawAmount(input.amountOut, input.decimalsOut)).div(amountIn);
  return spot.minus(exec).div(spot).multipliedBy(100).toNumber();
}

/** Execution price: coinOut per 1 coinIn (human). */
export function getExecutionPrice(
  amountIn: BigintIsh | bigint,
  amountOut: BigintIsh | bigint,
  decimalsIn: number,
  decimalsOut: number
): string {
  const i = new BigNumber(fromRawAmount(amountIn, decimalsIn));
  if (i.isZero()) return '0';
  return new BigNumber(fromRawAmount(amountOut, decimalsOut)).div(i).toFixed();
}

export type PriceImpactSeverity = 'low' | 'medium' | 'high' | 'incalculable';

/** <= 3% low, <= 5% medium, > 5% high, null -> incalculable. */
export function getPriceImpactSeverity(priceImpactPercent: number | null): PriceImpactSeverity {
  if (priceImpactPercent === null || !Number.isFinite(priceImpactPercent)) return 'incalculable';
  if (priceImpactPercent <= PRICE_IMPACT_WARNING_PERCENT) return 'low';
  if (priceImpactPercent <= PRICE_IMPACT_CONFIRM_PERCENT) return 'medium';
  return 'high';
}

/** |new - prev| / prev */
export function getQuoteDeviation(prevAmountOut: BigintIsh | bigint, newAmountOut: BigintIsh | bigint): number {
  const prev = new BigNumber(toBigInt(prevAmountOut).toString());
  if (prev.isZero()) return toBigInt(newAmountOut) === 0n ? 0 : Infinity;
  return new BigNumber(toBigInt(newAmountOut).toString()).minus(prev).abs().div(prev).toNumber();
}

export interface SwapConfirmationInput {
  /** percent, positive = loss; null = incalculable */
  priceImpactPercent: number | null;
  lossUsd?: number;
  /** from getQuoteDeviation (re-quote / dry-run vs displayed quote) */
  quoteDeviation?: number;
}

export interface SwapConfirmationResult {
  required: boolean;
  reasons: Array<'price-impact-high' | 'price-impact-incalculable' | 'loss-too-high' | 'price-updated'>;
}

/**
 * Hardened legacy rule: confirm when impact > 5% or incalculable,
 * loss > $1000 (was missing), or the quote moved > 0.5%.
 */
export function requiresSwapConfirmation(input: SwapConfirmationInput): SwapConfirmationResult {
  const reasons: SwapConfirmationResult['reasons'] = [];
  if (input.priceImpactPercent === null || !Number.isFinite(input.priceImpactPercent)) {
    reasons.push('price-impact-incalculable');
  } else if (input.priceImpactPercent > PRICE_IMPACT_CONFIRM_PERCENT) {
    reasons.push('price-impact-high');
  }
  if ((input.lossUsd ?? 0) > LOSS_USD_CONFIRM_THRESHOLD) reasons.push('loss-too-high');
  if ((input.quoteDeviation ?? 0) > QUOTE_DEVIATION_THRESHOLD) reasons.push('price-updated');
  return { required: reasons.length > 0, reasons };
}

/* ------------------------------- balances -------------------------------- */

const SUI_TYPES = new Set([
  '0x2::sui::SUI',
  '0x0000000000000000000000000000000000000000000000000000000000000002::sui::SUI',
]);

export const isSuiCoinType = (coinType: string): boolean => SUI_TYPES.has(coinType);

/** Max spendable raw balance (keeps `reserve` SUI for gas when spending SUI). */
export function getMaxSpendable(
  balance: BigintIsh | bigint,
  coinType: string,
  reserve: bigint = SUI_GAS_RESERVE_MIST
): bigint {
  const b = toBigInt(balance);
  if (!isSuiCoinType(coinType)) return b;
  return b > reserve ? b - reserve : 0n;
}

/** Proportional amount: amount * numerator / denominator (floor). */
export function mulDivFloor(
  amount: BigintIsh | bigint,
  numerator: BigintIsh | bigint,
  denominator: BigintIsh | bigint
): bigint {
  const d = toBigInt(denominator);
  if (d === 0n) throw new Error('DIVISION_BY_ZERO');
  return (toBigInt(amount) * toBigInt(numerator)) / d;
}
