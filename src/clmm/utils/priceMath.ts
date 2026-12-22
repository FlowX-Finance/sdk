/**
 * Human-friendly CLMM math (decimal-adjusted prices, tick alignment,
 * liquidity <-> amounts, create-pool args). Pure; wraps the Uniswap-style
 * BN math in `ClmmTickMath` / `ClmmSqrtPriceMath` / `ClmmLiquidityMath`.
 *
 * Price convention: `price` = units of coin Y per 1 coin X (sorted pair,
 * as on-chain), decimal-adjusted.
 */
import BigNumber from 'bignumber.js';
import BN from 'bn.js';
import { normalizeStructTag } from '@mysten/sui/utils';

import { BigintIsh, Coin } from '../../core';
import { FeeAmount, TICK_SPACINGS } from '../constants';
import { ClmmLiquidityMath } from './ClmmLiquidityMath';
import { ClmmSqrtPriceMath } from './ClmmSqrtPriceMath';
import { ClmmTickMath } from './ClmmTickMath';

const BN_PRECISE = BigNumber.clone({ DECIMAL_PLACES: 60, EXPONENTIAL_AT: 1e9 });
const Q64_BIG = new BN_PRECISE(2).pow(64);

const bn = (v: BigintIsh | bigint): BN => new BN(v.toString());

/** price (Y per X, human) -> sqrtPriceX64 (Q64.64), clamped to the valid range. */
export function priceToSqrtPriceX64(
  price: number | string,
  decimalsX: number,
  decimalsY: number
): BN {
  const p = new BN_PRECISE(price);
  if (!p.gt(0)) throw new Error('INVALID_PRICE');
  const raw = p.shiftedBy(decimalsY - decimalsX);
  const sqrt = raw.sqrt().multipliedBy(Q64_BIG).integerValue(BigNumber.ROUND_DOWN);
  let out = new BN(sqrt.toFixed(0));
  if (out.lt(ClmmTickMath.MIN_SQRT_RATIO)) out = ClmmTickMath.MIN_SQRT_RATIO.clone();
  if (out.gt(ClmmTickMath.MAX_SQRT_RATIO)) out = ClmmTickMath.MAX_SQRT_RATIO.clone();
  return out;
}

/** sqrtPriceX64 -> price (Y per X, human) as a decimal string. */
export function sqrtPriceX64ToPriceString(
  sqrtPriceX64: BigintIsh | bigint,
  decimalsX: number,
  decimalsY: number,
  significantDigits = 18
): string {
  const s = new BN_PRECISE(sqrtPriceX64.toString()).div(Q64_BIG);
  return s
    .pow(2)
    .shiftedBy(decimalsX - decimalsY)
    .precision(significantDigits)
    .toFixed();
}

/** price (Y per X, human) -> tick index (floor). */
export function priceToTickIndex(price: number | string, decimalsX: number, decimalsY: number): number {
  return ClmmTickMath.sqrtPriceX64ToTickIndex(priceToSqrtPriceX64(price, decimalsX, decimalsY));
}

/** tick index -> price (Y per X, human). */
export function tickIndexToPriceString(tick: number, decimalsX: number, decimalsY: number): string {
  return sqrtPriceX64ToPriceString(ClmmTickMath.tickIndexToSqrtPriceX64(tick), decimalsX, decimalsY);
}

export type TickRounding = 'floor' | 'ceil' | 'round';

/**
 * Align a tick to `tickSpacing`, correct for negative ticks (the legacy client
 * truncated toward zero), clamped to the usable [min, max] range.
 */
export function alignTickToSpacing(tick: number, tickSpacing: number, rounding: TickRounding = 'floor'): number {
  if (!Number.isInteger(tick) || !Number.isInteger(tickSpacing) || tickSpacing <= 0) {
    throw new Error('INVALID_TICK');
  }
  const f = rounding === 'ceil' ? Math.ceil : rounding === 'round' ? Math.round : Math.floor;
  const aligned = f(tick / tickSpacing) * tickSpacing;
  return Math.min(Math.max(aligned, getMinTick(tickSpacing)), getMaxTick(tickSpacing));
}

export const getMinTick = (tickSpacing: number): number =>
  Math.ceil(ClmmTickMath.MIN_TICK / tickSpacing) * tickSpacing;
export const getMaxTick = (tickSpacing: number): number =>
  Math.floor(ClmmTickMath.MAX_TICK / tickSpacing) * tickSpacing;

export const getTickSpacing = (fee: FeeAmount | number): number => {
  const spacing = TICK_SPACINGS[fee as FeeAmount];
  if (spacing === undefined) throw new Error(`UNKNOWN_FEE_TIER ${fee}`);
  return spacing;
};

/** Token amounts held by `liquidity` in [tickLower, tickUpper) at the current price. */
export function getAmountsForLiquidity(params: {
  sqrtPriceX64: BigintIsh | bigint;
  tickLower: number;
  tickUpper: number;
  liquidity: BigintIsh | bigint;
  roundUp?: boolean;
}): { amountX: BN; amountY: BN } {
  const roundUp = params.roundUp ?? false;
  const current = bn(params.sqrtPriceX64);
  const lower = ClmmTickMath.tickIndexToSqrtPriceX64(params.tickLower);
  const upper = ClmmTickMath.tickIndexToSqrtPriceX64(params.tickUpper);
  const liquidity = bn(params.liquidity);
  if (current.lte(lower)) {
    return {
      amountX: ClmmSqrtPriceMath.getAmountXDelta(lower, upper, liquidity, roundUp),
      amountY: new BN(0),
    };
  }
  if (current.lt(upper)) {
    return {
      amountX: ClmmSqrtPriceMath.getAmountXDelta(current, upper, liquidity, roundUp),
      amountY: ClmmSqrtPriceMath.getAmountYDelta(lower, current, liquidity, roundUp),
    };
  }
  return {
    amountX: new BN(0),
    amountY: ClmmSqrtPriceMath.getAmountYDelta(lower, upper, liquidity, roundUp),
  };
}

/** Max liquidity mintable from (amountX, amountY). */
export function getLiquidityForAmounts(params: {
  sqrtPriceX64: BigintIsh | bigint;
  tickLower: number;
  tickUpper: number;
  amountX: BigintIsh | bigint;
  amountY: BigintIsh | bigint;
  useFullPrecision?: boolean;
}): BN {
  return ClmmLiquidityMath.maxLiquidityForAmounts(
    bn(params.sqrtPriceX64),
    ClmmTickMath.tickIndexToSqrtPriceX64(params.tickLower),
    ClmmTickMath.tickIndexToSqrtPriceX64(params.tickUpper),
    params.amountX.toString(),
    params.amountY.toString(),
    params.useFullPrecision ?? true
  );
}

/**
 * Paired deposit amount: given one side, the other side required for the range
 * (rounded up, as the contract will pull it). Out of range -> other side is 0.
 */
export function getPairedAmount(params: {
  sqrtPriceX64: BigintIsh | bigint;
  tickLower: number;
  tickUpper: number;
  amount: BigintIsh | bigint;
  isAmountX: boolean;
}): { amountX: BN; amountY: BN; liquidity: BN } {
  const current = bn(params.sqrtPriceX64);
  const lower = ClmmTickMath.tickIndexToSqrtPriceX64(params.tickLower);
  const upper = ClmmTickMath.tickIndexToSqrtPriceX64(params.tickUpper);
  const amount = bn(params.amount);
  let liquidity: BN;
  if (params.isAmountX) {
    if (current.gte(upper)) throw new Error('RANGE_BELOW_PRICE_ONLY_Y');
    liquidity = ClmmLiquidityMath.maxLiquidityForAmountXPrecise(
      current.gt(lower) ? current : lower,
      upper,
      amount
    );
  } else {
    if (current.lte(lower)) throw new Error('RANGE_ABOVE_PRICE_ONLY_X');
    liquidity = ClmmLiquidityMath.maxLiquidityForAmountY(lower, current.lt(upper) ? current : upper, amount);
  }
  const amounts = getAmountsForLiquidity({
    sqrtPriceX64: current,
    tickLower: params.tickLower,
    tickUpper: params.tickUpper,
    liquidity,
    roundUp: true,
  });
  return params.isAmountX
    ? { amountX: amount, amountY: amounts.amountY, liquidity }
    : { amountX: amounts.amountX, amountY: amount, liquidity };
}

export interface CreatePoolArgs {
  /** sorted X type (call type argument #0) */
  coinTypeX: string;
  coinTypeY: string;
  decimalsX: number;
  decimalsY: number;
  fee: FeeAmount;
  tickSpacing: number;
  sqrtPriceX64: BN;
  /** true when the user's (A, B) order was flipped to (Y, X) */
  reversed: boolean;
  /** initial price in Y per X */
  priceYPerX: string;
}

/**
 * Normalize user input for pool creation: sorts the pair and inverts the price
 * when needed, so X/Y types and the initial sqrt price always agree
 * (fixes the legacy client's swapped `coinXType`/`coinYType`).
 *
 * @param priceBPerA price of 1 A expressed in B (human).
 */
export function buildCreatePoolArgs(params: {
  coinTypeA: string;
  coinTypeB: string;
  decimalsA: number;
  decimalsB: number;
  priceBPerA: number | string;
  fee: FeeAmount;
}): CreatePoolArgs {
  const a = new Coin(normalizeStructTag(params.coinTypeA));
  const b = new Coin(normalizeStructTag(params.coinTypeB));
  if (a.coinType === b.coinType) throw new Error('IDENTICAL_COINS');
  const price = new BN_PRECISE(params.priceBPerA);
  if (!price.gt(0)) throw new Error('INVALID_PRICE');
  const reversed = !a.sortsBefore(b);
  const [coinTypeX, coinTypeY] = reversed ? [b.coinType, a.coinType] : [a.coinType, b.coinType];
  const [decimalsX, decimalsY] = reversed
    ? [params.decimalsB, params.decimalsA]
    : [params.decimalsA, params.decimalsB];
  const priceYPerX = reversed ? new BN_PRECISE(1).div(price) : price;
  return {
    coinTypeX,
    coinTypeY,
    decimalsX,
    decimalsY,
    fee: params.fee,
    tickSpacing: getTickSpacing(params.fee),
    sqrtPriceX64: priceToSqrtPriceX64(priceYPerX.toFixed(), decimalsX, decimalsY),
    reversed,
    priceYPerX: priceYPerX.toFixed(),
  };
}
