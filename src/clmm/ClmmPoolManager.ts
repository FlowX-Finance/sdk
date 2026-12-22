import invariant from 'tiny-invariant';
import { Transaction } from '@mysten/sui/transactions';
import { SUI_CLOCK_OBJECT_ID, normalizeStructTag } from '@mysten/sui/utils';

import { Coin, fetchCoin, NETWORK, TxBuilder } from '../core';
import { CONFIGS, FeeAmount, MODULE_POOL_MANAGER } from './constants';
import { ClmmPool, TickOnchainDataProvider } from './entities';
import { ClmmPoolReward } from './entities/ClmmPoolReward';
import * as _ from '../core/utils/internal';
import { PoolRawData } from './types';
import { buildCreatePoolArgs, CreatePoolArgs } from './utils/priceMath';

export class ClmmPoolManager extends TxBuilder {
  constructor(public override readonly network: NETWORK = 'mainnet') {
    super(network);
  }

  public createPool(pool: ClmmPool) {
    const tx = this._tx;
    tx.moveCall({
      target: `${
        CONFIGS[this.network].packageId
      }::${MODULE_POOL_MANAGER}::create_and_initialize_pool`,
      typeArguments: [pool.coinX.coinType, pool.coinY.coinType],
      arguments: [
        tx.object(CONFIGS[this.network].poolRegistryObject),
        tx.pure.u64(pool.fee),
        tx.pure.u128(pool.sqrtPriceX64.toString()),
        tx.object(CONFIGS[this.network].versionObject),
        tx.object(SUI_CLOCK_OBJECT_ID),
      ],
    });
  }

  public async createPoolV2(pool: ClmmPool) {
    const [metadataX, metadataY] = await Promise.all([
      this._adapter
        .getCoinMetadata({
          coinType: pool.coinX.coinType,
        })
        .catch(() => null),
      this._adapter
        .getCoinMetadata({
          coinType: pool.coinY.coinType,
        })
        .catch(() => null),
    ]);
    invariant(
      metadataX && metadataY && metadataX.id && metadataY.id,
      'Failed to fetch coin metadata for pool coins'
    );

    const tx = this._tx;
    tx.moveCall({
      target: `${
        CONFIGS[this.network].packageId
      }::${MODULE_POOL_MANAGER}::create_and_initialize_pool_v2`,
      typeArguments: [pool.coinX.coinType, pool.coinY.coinType],
      arguments: [
        tx.object(CONFIGS[this.network].poolRegistryObject),
        tx.pure.u64(pool.fee),
        tx.pure.u128(pool.sqrtPriceX64.toString()),
        tx.object(metadataX.id),
        tx.object(metadataY.id),
        tx.object(CONFIGS[this.network].versionObject),
        tx.object(SUI_CLOCK_OBJECT_ID),
      ],
    });
  }

  public createPoolV3(pool: ClmmPool) {
    const tx = this._tx;
    tx.moveCall({
      target: `${
        CONFIGS[this.network].packageId
      }::${MODULE_POOL_MANAGER}::create_and_initialize_pool_v3`,
      typeArguments: [pool.coinX.coinType, pool.coinY.coinType],
      arguments: [
        tx.object(CONFIGS[this.network].poolRegistryObject),
        tx.pure.u64(pool.fee),
        tx.pure.u128(pool.sqrtPriceX64.toString()),
        tx.object(CONFIGS[this.network].versionObject),
        tx.object(SUI_CLOCK_OBJECT_ID),
      ],
    });
  }

  /**
   * Create + initialize a pool from user-ordered coins and a human price
   * (price of 1 A in B). Sorting and price inversion are handled by
   * `buildCreatePoolArgs`, so X/Y can never be swapped. Uses
   * `create_and_initialize_pool_v3`.
   */
  public createPoolFromPrice(params: Parameters<typeof buildCreatePoolArgs>[0]): CreatePoolArgs {
    const args = buildCreatePoolArgs(params);
    const tx = this._tx;
    tx.moveCall({
      target: `${
        CONFIGS[this.network].packageId
      }::${MODULE_POOL_MANAGER}::create_and_initialize_pool_v3`,
      typeArguments: [args.coinTypeX, args.coinTypeY],
      arguments: [
        tx.object(CONFIGS[this.network].poolRegistryObject),
        tx.pure.u64(args.fee),
        tx.pure.u128(args.sqrtPriceX64.toString()),
        tx.object(CONFIGS[this.network].versionObject),
        tx.object(SUI_CLOCK_OBJECT_ID),
      ],
    });
    return args;
  }

  public async getPoolDetail(poolId: string): Promise<ClmmPool> {
    const poolObject: any = await this._adapter.getObject({
      id: poolId,
    });
    invariant(
      poolObject.data &&
        poolObject.data.type?.startsWith(`${CONFIGS[this.network].poolType}`),
      'invalid position'
    );

    const rawData = poolObject.data.content as PoolRawData;
    const poolRewards = rawData.reward_infos.map(
      (reward: any) =>
        new ClmmPoolReward(
          new Coin(reward.reward_coin_type),
          Number(reward.ended_at_seconds),
          reward.reward_per_seconds,
          reward.total_reward,
          Number(reward.last_update_time),
          reward.reward_growth_global
        )
    );
    const poolCoins = await Promise.all([
      fetchCoin(normalizeStructTag(rawData.coin_type_x))(
        this._client
      ),
      fetchCoin(normalizeStructTag(rawData.coin_type_y))(
        this._client
      ),
    ]);

    return new ClmmPool(
      poolObject.data.objectId,
      poolCoins,
      poolRewards,
      [rawData.reserve_x, rawData.reserve_y],
      parseInt(rawData.swap_fee_rate) as FeeAmount,
      rawData.sqrt_price,
      Number(BigInt.asIntN(32, BigInt(rawData.tick_index.bits))),
      rawData.liquidity,
      rawData.fee_growth_global_x,
      rawData.fee_growth_global_y,
      new TickOnchainDataProvider({
        network: this.network,
        tickManagerId: rawData.ticks.id,
        client: this._client,
      })
    );
  }

  public async getPoolDetails(poolIds: string[]): Promise<ClmmPool[]> {
    const objects = (await this.getMultipleIds(_.uniq(poolIds))).filter(
      (pool: any) => !!pool.data
    );
    // 2.x built these coins without decimals (0), which silently broke every
    // decimal-dependent computation (Price, ZapCalculator, Rebalancer) for pools
    // read through getPoolDetails/getPools/getUserPositions. Resolve metadata
    // (cached per coin type).
    const coinTypes = _.uniq(
      objects.flatMap((pool: any) => [
        normalizeStructTag(pool.data.content.coin_type_x),
        normalizeStructTag(pool.data.content.coin_type_y),
      ])
    );
    const limit = _.pLimit(8);
    const coins = new Map<string, Coin>(
      await Promise.all(
        coinTypes.map((coinType) =>
          limit(async () => {
            const coin = await fetchCoin(coinType)(this._client).catch(
              () => new Coin(coinType)
            );
            return [coinType, coin] as [string, Coin];
          })
        )
      )
    );
    return objects.map((pool: any) => {
      const typeX = normalizeStructTag(pool.data.content.coin_type_x);
      const typeY = normalizeStructTag(pool.data.content.coin_type_y);
      const poolCoins = [
        coins.get(typeX) ?? new Coin(typeX),
        coins.get(typeY) ?? new Coin(typeY),
      ];

      const poolRewards = pool.data.content.reward_infos.map(
        (reward: any) =>
          new ClmmPoolReward(
            new Coin(reward.reward_coin_type),
            Number(reward.ended_at_seconds),
            reward.reward_per_seconds,
            reward.total_reward,
            Number(reward.last_update_time),
            reward.reward_growth_global
          )
      );

      return new ClmmPool(
        pool.data.objectId,
        poolCoins,
        poolRewards,
        [
          pool.data.content.reserve_x,
          pool.data.content.reserve_y,
        ],
        parseInt(pool.data.content.swap_fee_rate) as FeeAmount,
        pool.data.content.sqrt_price,
        Number(
          BigInt.asIntN(
            32,
            pool.data.content.tick_index.bits.toString()
          )
        ),
        pool.data.content.liquidity,
        pool.data.content.fee_growth_global_x,
        pool.data.content.fee_growth_global_y,
        new TickOnchainDataProvider({
          network: this.network,
          tickManagerId: pool.data.content.ticks.id,
          client: this._client,
        })
      );
    });
  }

  public async getPools(): Promise<ClmmPool[]> {
    const dynamicFields = await this.getFullyDynamicFields(
      CONFIGS[this.network].poolRegistryObject
    );
    const poolObjectIds = dynamicFields
      .filter((df) =>
        df.objectType.startsWith(`${CONFIGS[this.network].poolType}`)
      )
      .map((it) => it.objectId);

    return this.getPoolDetails(poolObjectIds);
  }
}
