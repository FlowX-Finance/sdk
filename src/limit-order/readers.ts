/**
 * On-chain readers for FlowX limit orders (`order_query::query_orders` via simulate).
 */
import type { SuiGrpcClient } from '@mysten/sui/grpc';
import { Transaction } from '@mysten/sui/transactions';
import { normalizeStructTag, normalizeSuiAddress } from '@mysten/sui/utils';

import { NETWORK } from '../core';
import { isMissingDynamicFieldAbort, simulateReturnValues } from '../core/utils/simulate';
import { CONFIGS as LIMIT_ORDER_CONFIGS } from './constants';
import { OrderBCS, QueryResultBCS } from './types/bcs';

export interface LimitOrderState {
  orderId: string;
  clientOrderId: string;
  /** coin sold (maker asset), normalized struct tag */
  makerAsset: string;
  /** coin bought (taker asset), normalized struct tag */
  takerAsset: string;
  maker: string;
  recipient: string;
  allowedTaker: string | null;
  /** original amount of maker asset (raw) */
  makingAmount: string;
  /** maker asset still unfilled (raw) */
  remainingAmount: string;
  /** total taker asset expected for `makingAmount` (raw) */
  takingAmount: string;
  /** ms; 0 = never expires */
  expiresTimestamp: number;
  allowedPartialFills: boolean;
}

export interface LimitOrderPage {
  orders: LimitOrderState[];
  /** pass back as `cursor` for the next page; null = no more */
  nextCursor: string | null;
  total: number;
}

const typeName = (name: string) => normalizeStructTag(name);

export const parseLimitOrder = (o: ReturnType<typeof OrderBCS.parse>): LimitOrderState => ({
  orderId: o.order_id,
  clientOrderId: o.client_order_id,
  makerAsset: typeName(o.maker_asset.name),
  takerAsset: typeName(o.taker_asset.name),
  maker: normalizeSuiAddress(o.maker),
  recipient: normalizeSuiAddress(o.recipient),
  allowedTaker: o.allowed_taker ? normalizeSuiAddress(o.allowed_taker) : null,
  makingAmount: o.making_amount,
  remainingAmount: o.remaining_amount,
  takingAmount: o.taking_amount,
  expiresTimestamp: Number(o.expires_timestamp),
  allowedPartialFills: o.allowed_partial_fills,
});

/** One page of a user's open orders, read from the orderbook. */
export async function getOpenLimitOrders(
  client: SuiGrpcClient,
  owner: string,
  options: { network?: NETWORK; cursor?: string | null; limit?: number; desc?: boolean } = {}
): Promise<LimitOrderPage> {
  const cfg = LIMIT_ORDER_CONFIGS[options.network ?? 'mainnet'];
  const tx = new Transaction();
  const opt = (type: string, value?: unknown) =>
    tx.moveCall({
      target: `0x1::option::${value === undefined || value === null ? 'none' : 'some'}`,
      typeArguments: [type],
      arguments:
        value === undefined || value === null
          ? []
          : [type === 'bool' ? tx.pure.bool(value as boolean) : tx.pure.u64(value as string)],
    });
  const cursor = opt('u64', options.cursor ?? undefined);
  const limit = opt('u64', String(options.limit ?? 100));
  const desc = opt('bool', options.desc ?? false);
  tx.moveCall({
    target: `${cfg.packageId}::order_query::query_orders`,
    arguments: [tx.object(cfg.orderbookObject), tx.pure.address(owner), cursor, limit, desc],
  });
  let results: Uint8Array[][];
  try {
    results = await simulateReturnValues(client, tx);
  } catch (e) {
    // owner never placed anything -> the per-owner index does not exist
    if (isMissingDynamicFieldAbort(e)) return { orders: [], nextCursor: null, total: 0 };
    throw e;
  }
  const last = results[results.length - 1]?.[0];
  if (!last) return { orders: [], nextCursor: null, total: 0 };
  const parsed = QueryResultBCS.parse(last);
  return {
    orders: parsed.orders.map(parseLimitOrder),
    nextCursor: parsed.cursor ?? null,
    total: Number(parsed.total),
  };
}

/** Every open order of `owner` (follows cursors, guarded against loops). */
export async function getAllOpenLimitOrders(
  client: SuiGrpcClient,
  owner: string,
  options: { network?: NETWORK; pageSize?: number; maxPages?: number } = {}
): Promise<LimitOrderState[]> {
  const out: LimitOrderState[] = [];
  const seen = new Set<string>();
  let cursor: string | null = null;
  for (let page = 0; page < (options.maxPages ?? 50); page++) {
    const res = await getOpenLimitOrders(client, owner, {
      network: options.network,
      cursor,
      limit: options.pageSize ?? 100,
    });
    for (const o of res.orders) {
      if (!seen.has(o.orderId)) {
        seen.add(o.orderId);
        out.push(o);
      }
    }
    if (!res.nextCursor || res.orders.length === 0 || res.nextCursor === cursor) break;
    if (out.length >= res.total) break;
    cursor = res.nextCursor;
  }
  return out;
}

/** Single order by id (`orderbook::get_order`); null when it does not exist. */
export async function getLimitOrder(
  client: SuiGrpcClient,
  orderId: string,
  options: { network?: NETWORK } = {}
): Promise<LimitOrderState | null> {
  const cfg = LIMIT_ORDER_CONFIGS[options.network ?? 'mainnet'];
  const tx = new Transaction();
  tx.moveCall({
    target: `${cfg.packageId}::orderbook::order_exists`,
    arguments: [tx.object(cfg.orderbookObject), tx.pure.u64(orderId)],
  });
  const [[exists]] = await simulateReturnValues(client, tx);
  if (!exists || exists[0] !== 1) return null;
  const tx2 = new Transaction();
  tx2.moveCall({
    target: `${cfg.packageId}::orderbook::get_order`,
    arguments: [tx2.object(cfg.orderbookObject), tx2.pure.u64(orderId)],
  });
  const [[bytes]] = await simulateReturnValues(client, tx2);
  return bytes ? parseLimitOrder(OrderBCS.parse(bytes)) : null;
}

/**
 * Human price helpers: limit price = taker per maker, in display units.
 * `makingAmount`/`takingAmount` are raw.
 */
export function getLimitOrderPrice(
  order: Pick<LimitOrderState, 'makingAmount' | 'takingAmount'>,
  makerDecimals: number,
  takerDecimals: number
): number {
  const making = Number(order.makingAmount) / 10 ** makerDecimals;
  const taking = Number(order.takingAmount) / 10 ** takerDecimals;
  return making === 0 ? 0 : taking / making;
}

/** Fraction filled 0..1 */
export function getLimitOrderFilledRatio(
  order: Pick<LimitOrderState, 'makingAmount' | 'remainingAmount'>
): number {
  const making = BigInt(order.makingAmount);
  if (making === 0n) return 0;
  const filled = making - BigInt(order.remainingAmount);
  return Number((filled * 1_000_000n) / making) / 1_000_000;
}

