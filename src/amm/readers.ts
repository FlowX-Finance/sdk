/**
 * On-chain readers for FlowX AMM v2 pairs (no backend, no devInspect).
 *
 * Pairs live as plain dynamic fields of the factory "bag" object
 * (`AMM_BAG_PAIRS_PARENT_ID`), keyed by `0x1::string::String`
 * `LP-<X>-<Y>` (sorted, full 64-hex addresses without `0x`) with value
 * `<pkg>::pair::PairMetadata<X, Y>`.
 */
import { bcs } from '@mysten/sui/bcs';
import type { SuiGrpcClient } from '@mysten/sui/grpc';
import { normalizeStructTag, parseStructTag } from '@mysten/sui/utils';
import invariant from 'tiny-invariant';

import { Coin, NETWORK } from '../core';
import { chunk, pLimit } from '../core/utils/internal';
import { PoolMetadataBcs } from './bcs/types';
import {
  AMM_BAG_PAIRS_PARENT_ID,
  BPS as AMM_FEE_BPS,
  MAPPING_PACKAGE_ID,
} from './constants';
import { AmmPool } from './entities/AmmPool';
import { AmmPosition } from './entities/AmmPosition';

export interface AmmPairState {
  /** `PairMetadata` UID (0x-prefixed). */
  pairId: string;
  /** dynamic field object id holding the pair in the factory bag */
  fieldId: string;
  coinTypeX: string;
  coinTypeY: string;
  lpCoinType: string;
  reserveX: string;
  reserveY: string;
  lpSupply: string;
  kLast: string;
  /** raw fee rate in 1/10_000 (e.g. 30 = 0.3%) */
  feeRateBps: number;
  /** fee as a fraction (0.003) */
  feeRate: number;
}

export interface ListAmmPairsResult {
  pairs: AmmPairState[];
  cursor: string | null;
  hasNextPage: boolean;
}

const sortTypes = (a: string, b: string): [string, string] => {
  const ca = new Coin(a);
  const cb = new Coin(b);
  return ca.sortsBefore(cb)
    ? [ca.coinType, cb.coinType]
    : [cb.coinType, ca.coinType];
};

/** `LP-<X>-<Y>` key used by the factory bag (types sorted, no `0x`). */
export const getAmmPairKey = (coinTypeA: string, coinTypeB: string): string => {
  const [x, y] = sortTypes(coinTypeA, coinTypeB);
  return `LP-${x.replace(/^0x/, '')}-${y.replace(/^0x/, '')}`;
};

export const getAmmLpCoinType = (
  coinTypeA: string,
  coinTypeB: string,
  network: NETWORK = 'mainnet'
): string => {
  const [x, y] = sortTypes(coinTypeA, coinTypeB);
  return `${MAPPING_PACKAGE_ID[network]}::pair::LP<${x}, ${y}>`;
};

export const isAmmLpCoinType = (
  coinType: string,
  network: NETWORK = 'mainnet'
): boolean => {
  try {
    const tag = parseStructTag(coinType);
    return (
      normalizeStructTag(`${tag.address}::${tag.module}::${tag.name}`) ===
        normalizeStructTag(`${MAPPING_PACKAGE_ID[network]}::pair::LP`) &&
      tag.typeParams.length === 2
    );
  } catch {
    return false;
  }
};

const decodePair = (
  bytes: Uint8Array,
  valueType: string,
  fieldId: string,
  network: NETWORK
): AmmPairState => {
  const tag = parseStructTag(valueType);
  const coinTypeX = normalizeStructTag(tag.typeParams[0]);
  const coinTypeY = normalizeStructTag(tag.typeParams[1]);
  const meta = PoolMetadataBcs.parse(bytes);
  const feeRateBps = Number(meta.feeRate);
  return {
    pairId: `0x${meta.id.replace(/^0x/, '')}`,
    fieldId,
    coinTypeX,
    coinTypeY,
    lpCoinType: `${MAPPING_PACKAGE_ID[network]}::pair::LP<${coinTypeX}, ${coinTypeY}>`,
    reserveX: meta.reserveX.value,
    reserveY: meta.reserveY.value,
    lpSupply: meta.lpSupply.value,
    kLast: meta.kLast,
    feeRateBps,
    feeRate: feeRateBps / AMM_FEE_BPS,
  };
};

/** List one page of v2 pairs (max 1000 per page on public fullnodes). */
export async function listAmmPairs(
  client: SuiGrpcClient,
  options: { network?: NETWORK; cursor?: string | null; limit?: number } = {}
): Promise<ListAmmPairsResult> {
  const network = options.network ?? 'mainnet';
  const parentId = AMM_BAG_PAIRS_PARENT_ID[network];
  invariant(parentId, `AMM pair registry not configured for ${network}`);
  const res = await client.listDynamicFields({
    parentId,
    cursor: options.cursor ?? null,
    limit: options.limit ?? 1000,
    include: { value: true },
  });
  return {
    pairs: res.dynamicFields.map((df) =>
      decodePair(df.value.bcs, df.valueType, df.fieldId, network)
    ),
    cursor: res.cursor,
    hasNextPage: res.hasNextPage,
  };
}

/** List ALL v2 pairs (paginates). */
export async function getAllAmmPairs(
  client: SuiGrpcClient,
  options: { network?: NETWORK } = {}
): Promise<AmmPairState[]> {
  const pairs: AmmPairState[] = [];
  let cursor: string | null = null;
  do {
    const page = await listAmmPairs(client, { ...options, cursor });
    pairs.push(...page.pairs);
    cursor = page.hasNextPage ? page.cursor : null;
  } while (cursor);
  return pairs;
}

/** Read a single v2 pair by its coin types (any order). `null` if it does not exist. */
export async function getAmmPair(
  client: SuiGrpcClient,
  coinTypeA: string,
  coinTypeB: string,
  options: { network?: NETWORK } = {}
): Promise<AmmPairState | null> {
  const network = options.network ?? 'mainnet';
  const parentId = AMM_BAG_PAIRS_PARENT_ID[network];
  invariant(parentId, `AMM pair registry not configured for ${network}`);
  try {
    const { dynamicField } = await client.getDynamicField({
      parentId,
      name: {
        type: '0x1::string::String',
        bcs: bcs.string().serialize(getAmmPairKey(coinTypeA, coinTypeB)).toBytes(),
      },
    });
    if (!dynamicField) return null;
    return decodePair(
      dynamicField.value.bcs,
      dynamicField.valueType,
      dynamicField.fieldId,
      network
    );
  } catch (e: any) {
    // gRPC NOT_FOUND -> pair does not exist
    if (/not.?found|does not exist/i.test(String(e?.message ?? e))) return null;
    throw e;
  }
}

/** Build the legacy `AmmPool` entity from a pair state (decimals optional). */
export function toAmmPool(
  pair: AmmPairState,
  coins?: { coinX?: Coin; coinY?: Coin }
): AmmPool {
  return new AmmPool({
    objectId: pair.pairId,
    coins: [coins?.coinX ?? new Coin(pair.coinTypeX), coins?.coinY ?? new Coin(pair.coinTypeY)],
    reserves: [pair.reserveX, pair.reserveY],
    feeRate: pair.feeRate,
    liquiditySupply: pair.lpSupply,
    kLast: pair.kLast,
  });
}

export interface UserAmmLpPosition {
  owner: string;
  lpCoinType: string;
  /** raw LP balance */
  balance: string;
  pair: AmmPairState;
  /** underlying amounts incl. pending protocol-fee mint (same math as 2.x `AmmPosition`) */
  amountX: string;
  amountY: string;
  /** share of pool, 0..1 */
  shareOfPool: number;
  position: AmmPosition;
}

/** All v2 LP coin balances of `owner`, with the underlying pair state and amounts. */
export async function getUserAmmLpPositions(
  client: SuiGrpcClient,
  owner: string,
  options: { network?: NETWORK; concurrency?: number } = {}
): Promise<UserAmmLpPosition[]> {
  const network = options.network ?? 'mainnet';
  const balances: { coinType: string; balance: string }[] = [];
  let cursor: string | null = null;
  do {
    const res = await client.listBalances({ owner, cursor });
    balances.push(...res.balances.map((b) => ({ coinType: b.coinType, balance: b.balance })));
    cursor = res.hasNextPage ? res.cursor : null;
  } while (cursor);

  const lps = balances.filter(
    (b) => isAmmLpCoinType(b.coinType, network) && BigInt(b.balance) > 0n
  );
  const limit = pLimit(options.concurrency ?? 8);
  const out: UserAmmLpPosition[] = [];
  for (const batch of chunk(lps, 50)) {
    const resolved = await Promise.all(
      batch.map((lp) =>
        limit(async () => {
          const { typeParams } = parseStructTag(lp.coinType);
          const pair = await getAmmPair(
            client,
            normalizeStructTag(typeParams[0]),
            normalizeStructTag(typeParams[1]),
            { network }
          );
          if (!pair) return null;
          const position = new AmmPosition({
            owner,
            pool: toAmmPool(pair),
            liquidity: lp.balance,
          });
          const supply = BigInt(pair.lpSupply);
          return {
            owner,
            lpCoinType: pair.lpCoinType,
            balance: lp.balance,
            pair,
            amountX: position.amountX.quotient.toString(),
            amountY: position.amountY.quotient.toString(),
            shareOfPool:
              supply === 0n ? 0 : Number((BigInt(lp.balance) * 1_000_000_000n) / supply) / 1e9,
            position,
          } satisfies UserAmmLpPosition;
        })
      )
    );
    out.push(...(resolved.filter(Boolean) as UserAmmLpPosition[]));
  }
  return out;
}
