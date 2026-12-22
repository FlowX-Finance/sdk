/**
 * On-chain readers for FlowX CLMM (v3): pools (PoolRegistry), pool state,
 * ticks, user positions and exact pending fees/rewards (simulated collect).
 *
 * All functions take an explicit `SuiGrpcClient`; nothing touches the static
 * `TxBuilder` client.
 */
import type { SuiGrpcClient } from '@mysten/sui/grpc';
import { Transaction } from '@mysten/sui/transactions';
import {
  normalizeStructTag,
  normalizeSuiObjectId,
  parseStructTag,
  SUI_CLOCK_OBJECT_ID,
} from '@mysten/sui/utils';

import { Coin, NETWORK } from '../core';
import { chunk, pLimit, uniq } from '../core/utils/internal';
import { CONFIGS, FeeAmount, MODULE_POSITION_MANAGER } from './constants';
import { ClmmPool } from './entities/ClmmPool';
import { ClmmPoolReward } from './entities/ClmmPoolReward';
import { ClmmPosition } from './entities/ClmmPosition';
import { TickOnchainDataProvider } from './entities/TickOnchainDataProvider';
import { I32BCS } from './types';

const MAX_U64 = '18446744073709551615';

const toI32 = (bits: number | string): number =>
  Number(BigInt.asIntN(32, BigInt(bits)));
const toI128 = (bits: number | string): string =>
  BigInt.asIntN(128, BigInt(bits)).toString();
const typeStr = (t: unknown): string =>
  normalizeStructTag(
    typeof t === 'string' ? t : String((t as { name?: string })?.name ?? '')
  );

export interface ClmmPoolRef {
  poolId: string;
  coinTypeX: string;
  coinTypeY: string;
}

export interface ClmmRewardInfoState {
  coinType: string;
  endedAtSeconds: number;
  lastUpdateTime: number;
  /** Q64.64 fixed point */
  rewardPerSeconds: string;
  totalReward: string;
  totalRewardAllocated: string;
  rewardGrowthGlobal: string;
}

export interface ClmmPoolState {
  poolId: string;
  coinTypeX: string;
  coinTypeY: string;
  /** fee in hundredths of a bip (1e6 = 100%), e.g. 3000 = 0.3% */
  fee: number;
  tickSpacing: number;
  sqrtPriceX64: string;
  tickCurrent: number;
  liquidity: string;
  reserveX: string;
  reserveY: string;
  feeGrowthGlobalX: string;
  feeGrowthGlobalY: string;
  rewardInfos: ClmmRewardInfoState[];
  ticksTableId: string;
  locked: boolean;
}

export interface ClmmTickState {
  index: number;
  liquidityGross: string;
  liquidityNet: string;
  feeGrowthOutsideX: string;
  feeGrowthOutsideY: string;
  rewardGrowthsOutside: string[];
}

export interface ClmmPositionState {
  positionId: string;
  owner: string;
  poolId: string;
  coinTypeX: string;
  coinTypeY: string;
  fee: number;
  tickLower: number;
  tickUpper: number;
  liquidity: string;
  coinsOwedX: string;
  coinsOwedY: string;
  feeGrowthInsideXLast: string;
  feeGrowthInsideYLast: string;
  rewardInfos: { coinsOwedReward: string; rewardGrowthInsideLast: string }[];
}

export interface ClmmPendingRewards {
  positionId: string;
  feeX: string;
  feeY: string;
  rewards: { coinType: string; amount: string }[];
}

/* -------------------------------------------------------------------------- */
/*                                   pools                                    */
/* -------------------------------------------------------------------------- */

/** One page of the PoolRegistry (id + coin types, no state). */
export async function listClmmPoolRefs(
  client: SuiGrpcClient,
  options: { network?: NETWORK; cursor?: string | null; limit?: number } = {}
): Promise<{ pools: ClmmPoolRef[]; cursor: string | null; hasNextPage: boolean }> {
  const network = options.network ?? 'mainnet';
  const poolType = normalizeStructTag(CONFIGS[network].poolType);
  const res = await client.listDynamicFields({
    parentId: CONFIGS[network].poolRegistryObject,
    cursor: options.cursor ?? null,
    limit: options.limit ?? 1000,
  });
  const pools: ClmmPoolRef[] = [];
  for (const df of res.dynamicFields) {
    if (!df.childId) continue;
    const tag = parseStructTag(df.valueType);
    if (normalizeStructTag(`${tag.address}::${tag.module}::${tag.name}`) !== poolType) continue;
    pools.push({
      poolId: normalizeSuiObjectId(df.childId),
      coinTypeX: normalizeStructTag(tag.typeParams[0]),
      coinTypeY: normalizeStructTag(tag.typeParams[1]),
    });
  }
  return { pools, cursor: res.cursor, hasNextPage: res.hasNextPage };
}

/** Every pool in the PoolRegistry (id + coin types). ~1.2k pools on mainnet, 2 requests. */
export async function getAllClmmPoolRefs(
  client: SuiGrpcClient,
  options: { network?: NETWORK } = {}
): Promise<ClmmPoolRef[]> {
  const out: ClmmPoolRef[] = [];
  let cursor: string | null = null;
  do {
    const page = await listClmmPoolRefs(client, { ...options, cursor });
    out.push(...page.pools);
    cursor = page.hasNextPage ? page.cursor : null;
  } while (cursor);
  return out;
}

export function parseClmmPoolJson(poolId: string, json: any): ClmmPoolState {
  return {
    poolId: normalizeSuiObjectId(poolId),
    coinTypeX: typeStr(json.coin_type_x),
    coinTypeY: typeStr(json.coin_type_y),
    fee: Number(json.swap_fee_rate),
    tickSpacing: Number(json.tick_spacing),
    sqrtPriceX64: String(json.sqrt_price),
    tickCurrent: toI32(json.tick_index.bits),
    liquidity: String(json.liquidity),
    reserveX: String(json.reserve_x),
    reserveY: String(json.reserve_y),
    feeGrowthGlobalX: String(json.fee_growth_global_x),
    feeGrowthGlobalY: String(json.fee_growth_global_y),
    rewardInfos: (json.reward_infos ?? []).map((r: any) => ({
      coinType: typeStr(r.reward_coin_type),
      endedAtSeconds: Number(r.ended_at_seconds),
      lastUpdateTime: Number(r.last_update_time),
      rewardPerSeconds: String(r.reward_per_seconds),
      totalReward: String(r.total_reward),
      totalRewardAllocated: String(r.total_reward_allocated),
      rewardGrowthGlobal: String(r.reward_growth_global),
    })),
    ticksTableId: normalizeSuiObjectId(json.ticks.id),
    locked: Boolean(json.locked),
  };
}

/** Pool states for many ids (batched by 50, order preserved, missing ids dropped). */
export async function getClmmPoolStates(
  client: SuiGrpcClient,
  poolIds: string[],
  options: { network?: NETWORK; concurrency?: number } = {}
): Promise<ClmmPoolState[]> {
  const network = options.network ?? 'mainnet';
  const poolType = normalizeStructTag(CONFIGS[network].poolType);
  const limit = pLimit(options.concurrency ?? 8);
  const ids = uniq(poolIds.map((id) => normalizeSuiObjectId(id)));
  const pages = await Promise.all(
    chunk(ids, 50).map((batch) =>
      limit(() => client.getObjects({ objectIds: batch, include: { json: true } }))
    )
  );
  const out: ClmmPoolState[] = [];
  for (const { objects } of pages) {
    for (const obj of objects) {
      if (obj instanceof Error || !obj.json) continue;
      const tag = parseStructTag(obj.type);
      if (normalizeStructTag(`${tag.address}::${tag.module}::${tag.name}`) !== poolType) continue;
      out.push(parseClmmPoolJson(obj.objectId, obj.json));
    }
  }
  return out;
}

export async function getClmmPoolState(
  client: SuiGrpcClient,
  poolId: string,
  options: { network?: NETWORK } = {}
): Promise<ClmmPoolState | null> {
  const [state] = await getClmmPoolStates(client, [poolId], options);
  return state ?? null;
}

/** All pools (any fee tier) for a coin pair, in any order. */
export async function findClmmPools(
  client: SuiGrpcClient,
  coinTypeA: string,
  coinTypeB: string,
  options: { network?: NETWORK; refs?: ClmmPoolRef[] } = {}
): Promise<ClmmPoolState[]> {
  const a = normalizeStructTag(coinTypeA);
  const b = normalizeStructTag(coinTypeB);
  const refs = options.refs ?? (await getAllClmmPoolRefs(client, options));
  const ids = refs
    .filter(
      (r) =>
        (r.coinTypeX === a && r.coinTypeY === b) ||
        (r.coinTypeX === b && r.coinTypeY === a)
    )
    .map((r) => r.poolId);
  return ids.length ? getClmmPoolStates(client, ids, options) : [];
}

/**
 * Build the `ClmmPool` entity (math: positions, mint/burn amounts, fees...).
 * `coins` lets callers attach decimals/symbols; otherwise decimals = 0.
 */
export function toClmmPool(
  state: ClmmPoolState,
  options: {
    network?: NETWORK;
    client?: SuiGrpcClient;
    coinX?: Coin;
    coinY?: Coin;
  } = {}
): ClmmPool {
  const network = options.network ?? 'mainnet';
  return new ClmmPool(
    state.poolId,
    [options.coinX ?? new Coin(state.coinTypeX), options.coinY ?? new Coin(state.coinTypeY)],
    state.rewardInfos.map(
      (r) =>
        new ClmmPoolReward(
          new Coin(r.coinType),
          r.endedAtSeconds,
          r.rewardPerSeconds,
          r.totalReward,
          r.lastUpdateTime,
          r.rewardGrowthGlobal
        )
    ),
    [state.reserveX, state.reserveY],
    state.fee as FeeAmount,
    state.sqrtPriceX64,
    state.tickCurrent,
    state.liquidity,
    state.feeGrowthGlobalX,
    state.feeGrowthGlobalY,
    new TickOnchainDataProvider({
      network,
      tickManagerId: state.ticksTableId,
      client: options.client,
    })
  );
}

/* -------------------------------------------------------------------------- */
/*                                   ticks                                    */
/* -------------------------------------------------------------------------- */

const parseTickJson = (json: any): ClmmTickState => ({
  index: toI32(json.name.bits),
  liquidityGross: String(json.value.liquidity_gross),
  liquidityNet: toI128(json.value.liquidity_net.bits),
  feeGrowthOutsideX: String(json.value.fee_growth_outside_x),
  feeGrowthOutsideY: String(json.value.fee_growth_outside_y),
  rewardGrowthsOutside: (json.value.reward_growths_outside ?? []).map(String),
});

/** All initialized ticks of a pool (sorted by index). */
export async function getClmmPoolTicks(
  client: SuiGrpcClient,
  ticksTableId: string,
  options: { concurrency?: number } = {}
): Promise<ClmmTickState[]> {
  const fieldIds: string[] = [];
  let cursor: string | null = null;
  do {
    const res: Awaited<ReturnType<SuiGrpcClient['listDynamicFields']>> =
      await client.listDynamicFields({ parentId: ticksTableId, cursor, limit: 1000 });
    fieldIds.push(...res.dynamicFields.map((d) => d.fieldId));
    cursor = res.hasNextPage ? res.cursor : null;
  } while (cursor);

  const limit = pLimit(options.concurrency ?? 8);
  const pages = await Promise.all(
    chunk(fieldIds, 50).map((batch) =>
      limit(() => client.getObjects({ objectIds: batch, include: { json: true } }))
    )
  );
  const ticks: ClmmTickState[] = [];
  for (const { objects } of pages) {
    for (const obj of objects) {
      if (obj instanceof Error || !obj.json) continue;
      ticks.push(parseTickJson(obj.json));
    }
  }
  return ticks.sort((a, b) => a.index - b.index);
}

/** A single tick (null if not initialized). */
export async function getClmmTick(
  client: SuiGrpcClient,
  ticksTableId: string,
  index: number,
  options: { network?: NETWORK } = {}
): Promise<ClmmTickState | null> {
  const network = options.network ?? 'mainnet';
  try {
    const { dynamicField } = await client.getDynamicField({
      parentId: ticksTableId,
      name: {
        type: CONFIGS[network].i32Type,
        bcs: I32BCS.serialize({ bits: Number(BigInt.asUintN(32, BigInt(index))) }).toBytes(),
      },
    });
    if (!dynamicField) return null;
    const { object } = await client.getObject({
      objectId: dynamicField.fieldId,
      include: { json: true },
    });
    return object?.json ? parseTickJson(object.json) : null;
  } catch (e: any) {
    if (/not.?found|does not exist/i.test(String(e?.message ?? e))) return null;
    throw e;
  }
}

/* -------------------------------------------------------------------------- */
/*                                 positions                                  */
/* -------------------------------------------------------------------------- */

export function parseClmmPositionJson(
  positionId: string,
  owner: string,
  json: any,
  pool?: Pick<ClmmPoolState, 'coinTypeX' | 'coinTypeY' | 'fee'>
): ClmmPositionState {
  return {
    positionId: normalizeSuiObjectId(positionId),
    owner,
    poolId: normalizeSuiObjectId(json.pool_id),
    coinTypeX: pool?.coinTypeX ?? typeStr(json.coin_type_x),
    coinTypeY: pool?.coinTypeY ?? typeStr(json.coin_type_y),
    fee: pool?.fee ?? Number(json.fee_rate ?? 0),
    tickLower: toI32(json.tick_lower_index.bits),
    tickUpper: toI32(json.tick_upper_index.bits),
    liquidity: String(json.liquidity),
    coinsOwedX: String(json.coins_owed_x),
    coinsOwedY: String(json.coins_owed_y),
    feeGrowthInsideXLast: String(json.fee_growth_inside_x_last),
    feeGrowthInsideYLast: String(json.fee_growth_inside_y_last),
    rewardInfos: (json.reward_infos ?? []).map((r: any) => ({
      coinsOwedReward: String(r.coins_owed_reward ?? '0'),
      rewardGrowthInsideLast: String(r.reward_growth_inside_last ?? '0'),
    })),
  };
}

export interface UserClmmPosition {
  state: ClmmPositionState;
  pool: ClmmPoolState;
  /** entity with amounts / fee math (`position.amountX`, `getFees()`, ...) */
  position: ClmmPosition;
}

export function toClmmPosition(
  state: ClmmPositionState,
  pool: ClmmPool
): ClmmPosition {
  return new ClmmPosition({
    objectId: state.positionId,
    owner: state.owner,
    pool,
    tickLower: state.tickLower,
    tickUpper: state.tickUpper,
    liquidity: state.liquidity,
    coinsOwedX: state.coinsOwedX,
    coinsOwedY: state.coinsOwedY,
    feeGrowthInsideXLast: state.feeGrowthInsideXLast,
    feeGrowthInsideYLast: state.feeGrowthInsideYLast,
    rewardInfos: pool.poolRewards.map((_, idx) => ({
      coinsOwedReward: state.rewardInfos[idx]?.coinsOwedReward ?? '0',
      rewardGrowthInsideLast: state.rewardInfos[idx]?.rewardGrowthInsideLast ?? '0',
    })),
  });
}

/** v3 positions owned by `owner` (filtered by the ORIGINAL-package Position type). */
export async function getUserClmmPositions(
  client: SuiGrpcClient,
  owner: string,
  options: { network?: NETWORK } = {}
): Promise<UserClmmPosition[]> {
  const network = options.network ?? 'mainnet';
  const raw: { id: string; json: any }[] = [];
  let cursor: string | null = null;
  do {
    const res: Awaited<ReturnType<SuiGrpcClient['listOwnedObjects']>> = await client.listOwnedObjects({
      owner,
      type: CONFIGS[network].positionType,
      cursor,
      limit: 50,
      include: { json: true },
    });
    for (const o of res.objects) {
      if (o.json) raw.push({ id: o.objectId, json: o.json });
    }
    cursor = res.hasNextPage ? res.cursor : null;
  } while (cursor);
  if (!raw.length) return [];

  const pools = await getClmmPoolStates(
    client,
    raw.map((r) => String(r.json.pool_id)),
    { network }
  );
  const poolById = new Map(pools.map((p) => [p.poolId, p]));
  const entityById = new Map<string, ClmmPool>();

  const out: UserClmmPosition[] = [];
  for (const r of raw) {
    const pool = poolById.get(normalizeSuiObjectId(r.json.pool_id));
    if (!pool) continue;
    const state = parseClmmPositionJson(r.id, owner, r.json, pool);
    let entity = entityById.get(pool.poolId);
    if (!entity) {
      entity = toClmmPool(pool, { network, client });
      entityById.set(pool.poolId, entity);
    }
    out.push({ state, pool, position: toClmmPosition(state, entity) });
  }
  return out;
}

/** A single position by id (null if missing / not a FlowX position). */
export async function getClmmPosition(
  client: SuiGrpcClient,
  positionId: string,
  options: { network?: NETWORK } = {}
): Promise<UserClmmPosition | null> {
  const network = options.network ?? 'mainnet';
  const { object } = await client.getObject({ objectId: positionId, include: { json: true } });
  if (!object?.json || normalizeStructTag(object.type) !== normalizeStructTag(CONFIGS[network].positionType)) {
    return null;
  }
  const json: any = object.json;
  const pool = await getClmmPoolState(client, String(json.pool_id), { network });
  if (!pool) return null;
  const owner =
    object.owner?.$kind === 'AddressOwner' ? object.owner.AddressOwner : '';
  const state = parseClmmPositionJson(object.objectId, owner, json, pool);
  return {
    state,
    pool,
    position: toClmmPosition(state, toClmmPool(pool, { network, client })),
  };
}

/**
 * Exact pending fees and incentive rewards, by simulating
 * `collect(MAX)` + `collect_pool_reward(MAX)` for every position (sender = owner,
 * coins transferred back to the owner) and reading `pool::Collect` /
 * `pool::CollectPoolReward` events. Nothing is executed.
 */
export async function getClmmPendingRewards(
  client: SuiGrpcClient,
  positions: Pick<UserClmmPosition, 'state' | 'pool'>[],
  options: { network?: NETWORK; batchSize?: number } = {}
): Promise<Map<string, ClmmPendingRewards>> {
  const network = options.network ?? 'mainnet';
  const cfg = CONFIGS[network];
  const result = new Map<string, ClmmPendingRewards>();
  for (const p of positions) {
    result.set(p.state.positionId, {
      positionId: p.state.positionId,
      feeX: '0',
      feeY: '0',
      rewards: p.pool.rewardInfos.map((r) => ({ coinType: r.coinType, amount: '0' })),
    });
  }

  const byOwner = new Map<string, typeof positions>();
  for (const p of positions) {
    const list = byOwner.get(p.state.owner) ?? [];
    list.push(p);
    byOwner.set(p.state.owner, list);
  }

  const feeEvent = normalizeStructTag(cfg.poolFeeCollectEventType);
  const rewardEvent = normalizeStructTag(cfg.poolRewardCollectEventType);

  for (const [owner, list] of byOwner) {
    for (const batch of chunk(list, options.batchSize ?? 25)) {
      const tx = new Transaction();
      tx.setSender(owner);
      for (const { state, pool } of batch) {
        const [cx, cy] = tx.moveCall({
          target: `${cfg.packageId}::${MODULE_POSITION_MANAGER}::collect`,
          typeArguments: [pool.coinTypeX, pool.coinTypeY],
          arguments: [
            tx.object(cfg.poolRegistryObject),
            tx.object(state.positionId),
            tx.pure.u64(MAX_U64),
            tx.pure.u64(MAX_U64),
            tx.object(cfg.versionObject),
            tx.object(SUI_CLOCK_OBJECT_ID),
          ],
        });
        tx.transferObjects([cx, cy], owner);
        for (const reward of pool.rewardInfos) {
          const [rc] = tx.moveCall({
            target: `${cfg.packageId}::${MODULE_POSITION_MANAGER}::collect_pool_reward`,
            typeArguments: [pool.coinTypeX, pool.coinTypeY, reward.coinType],
            arguments: [
              tx.object(cfg.poolRegistryObject),
              tx.object(state.positionId),
              tx.pure.u64(MAX_U64),
              tx.object(cfg.versionObject),
              tx.object(SUI_CLOCK_OBJECT_ID),
            ],
          });
          tx.transferObjects([rc], owner);
        }
      }
      const sim = await client.simulateTransaction({
        transaction: tx,
        checksEnabled: false,
        include: { events: true },
      });
      const executed = sim.$kind === 'Transaction' ? sim.Transaction : sim.FailedTransaction;
      if (sim.$kind !== 'Transaction') {
        throw new Error(
          `simulate collect failed: ${executed.status.error?.message ?? 'unknown error'}`
        );
      }
      for (const ev of executed.events ?? []) {
        const type = normalizeStructTag(ev.eventType);
        const json: any = ev.json ?? {};
        const id = json.position_id ? normalizeSuiObjectId(String(json.position_id)) : '';
        const entry = result.get(id);
        if (!entry) continue;
        if (type === feeEvent) {
          entry.feeX = (BigInt(entry.feeX) + BigInt(json.amount_x ?? 0)).toString();
          entry.feeY = (BigInt(entry.feeY) + BigInt(json.amount_y ?? 0)).toString();
        } else if (type === rewardEvent) {
          const coinType = typeStr(json.reward_coin_type);
          const r = entry.rewards.find((x) => x.coinType === coinType);
          if (r) r.amount = (BigInt(r.amount) + BigInt(json.amount ?? 0)).toString();
          else entry.rewards.push({ coinType, amount: String(json.amount ?? 0) });
        }
      }
    }
  }
  return result;
}
