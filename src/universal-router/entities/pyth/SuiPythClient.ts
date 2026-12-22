import { SUI_CLOCK_OBJECT_ID, fromHex } from '@mysten/sui/utils';
import { Transaction } from '@mysten/sui/transactions';
import { bcs } from '@mysten/sui/bcs';
import { SuiGrpcClient } from '@mysten/sui/grpc';
import { SuiClientAdapter } from '../../../core/entities/SuiClientAdapter';

export type ObjectId = string;

export class SuiPythClient {
  private pythPackageId: ObjectId | undefined;
  private wormholePackageId: ObjectId | undefined;
  private priceTableInfo: { id: ObjectId; fieldType: ObjectId } | undefined;
  private priceFeedObjectIdCache: Map<string, ObjectId> = new Map();
  private baseUpdateFee: number | undefined;
  constructor(
    public provider: SuiGrpcClient,
    public pythStateId: ObjectId,
    public wormholeStateId: ObjectId,
    priceFeedObjectIdCache?: Record<string, ObjectId>
  ) {
    this.pythPackageId = undefined;
    this.wormholePackageId = undefined;

    if (priceFeedObjectIdCache) {
      Object.keys(priceFeedObjectIdCache).map((feedId) => {
        const normalizedFeedId = feedId.replace('0x', '');
        this.priceFeedObjectIdCache.set(
          normalizedFeedId,
          priceFeedObjectIdCache[feedId]
        );
      });
    }
  }

  async getBaseUpdateFee(): Promise<number> {
    if (this.baseUpdateFee === undefined) {
      const adapter = new SuiClientAdapter(this.provider);
      const result = await adapter.getObject({
        id: this.pythStateId,
      });
      if (
        !result.data ||
        !result.data.content ||
        result.data.content.dataType !== 'moveObject'
      )
        throw new Error('Unable to fetch pyth state object');
      this.baseUpdateFee = (result.data.content as any)[
        'base_update_fee'
      ] as number;
    }

    return this.baseUpdateFee;
  }

  /**
   * getPackageId returns the latest package id that the object belongs to. Use this to
   * fetch the latest package id for a given object id and handle package upgrades automatically.
   * @param objectId
   * @returns package id
   */
  async getPackageId(objectId: ObjectId): Promise<ObjectId> {
    const adapter = new SuiClientAdapter(this.provider);
    const state = await adapter
      .getObject({
        id: objectId,
      })
      .then((result) => {
        if (result.data?.content?.dataType == 'moveObject') {
          return result.data.content;
        }
        console.log(result.data?.content);

        throw new Error(`Cannot fetch package id for object ${objectId}`);
      });

    if ('upgrade_cap' in state) {
      // eslint-disable-next-line @typescript-eslint/ban-ts-comment
      // @ts-ignore
      return state.upgrade_cap.package;
    }

    throw new Error('upgrade_cap not found');
  }

  /**
   * Adds the commands for calling wormhole and verifying the vaas and returns the verified vaas.
   * @param vaas array of vaas to verify
   * @param tx transaction block to add commands to
   */
  async verifyVaas(wormholePackageId: string, vaas: Uint8Array[], tx: Transaction) {
    const verifiedVaas: any[] = [];
    for (const vaa of vaas) {
      const [verifiedVaa] = tx.moveCall({
        target: `${wormholePackageId}::vaa::parse_and_verify`,
        arguments: [
          tx.object(this.wormholeStateId),
          tx.pure.vector('u8', vaa),
          tx.object(SUI_CLOCK_OBJECT_ID),
        ],
      });
      verifiedVaas.push(verifiedVaa);
    }
    return verifiedVaas;
  }

  /**
   * Adds the necessary commands for updating the pyth price feeds to the transaction block.
   * @param tx transaction block to add commands to
   * @param updates array of price feed updates received from the price service
   * @param feedIds array of feed ids to update (in hex format)
   */
  async updatePriceFeeds(
    tx: Transaction,
    updates: Uint8Array[],
    feedIds: string[]
  ): Promise<ObjectId[]> {
    const [packageId, baseUpdateFee, wormholePackageId] = await Promise.all([
      this.getPythPackageId(),
      this.getBaseUpdateFee(),
      this.getWormholePackageId(),
    ]);

    let priceUpdatesHotPotato;
    if (updates.length > 1) {
      throw new Error(
        'SDK does not support sending multiple accumulator messages in a single transaction'
      );
    }
    const vaa = this.extractVaaBytesFromAccumulatorMessage(updates[0]);
    const verifiedVaas = await this.verifyVaas(wormholePackageId, [vaa], tx);
    [priceUpdatesHotPotato] = tx.moveCall({
      target: `${packageId}::pyth::create_authenticated_price_infos_using_accumulator`,
      arguments: [
        tx.object(this.pythStateId),
        tx.pure.vector('u8', updates[0]),
        verifiedVaas[0],
        tx.object(SUI_CLOCK_OBJECT_ID),
      ],
    });

    const priceInfoObjects: ObjectId[] = [];
    const coins = tx.splitCoins(
      tx.gas,
      feedIds.map(() => tx.pure.u64(baseUpdateFee))
    );

    for (const [idx, feedId] of feedIds.entries()) {
      const priceInfoObjectId = await this.getPriceFeedObjectId(feedId);
      if (!priceInfoObjectId) {
        throw new Error(
          `Price feed ${feedId} not found, please create it first`
        );
      }
      priceInfoObjects.push(priceInfoObjectId);
      [priceUpdatesHotPotato] = tx.moveCall({
        target: `${packageId}::pyth::update_single_price_feed`,
        arguments: [
          tx.object(this.pythStateId),
          priceUpdatesHotPotato,
          tx.object(priceInfoObjectId),
          coins[idx],
          tx.object(SUI_CLOCK_OBJECT_ID),
        ],
      });
    }
    tx.moveCall({
      target: `${packageId}::hot_potato_vector::destroy`,
      arguments: [priceUpdatesHotPotato],
      typeArguments: [`${packageId}::price_info::PriceInfo`],
    });
    return priceInfoObjects;
  }

  /**
   * Get the packageId for the wormhole package if not already cached
   */
  async getWormholePackageId() {
    if (!this.wormholePackageId) {
      this.wormholePackageId = await this.getPackageId(this.wormholeStateId);
    }
    return this.wormholePackageId;
  }

  /**
   * Get the packageId for the pyth package if not already cached
   */
  async getPythPackageId() {
    if (!this.pythPackageId) {
      this.pythPackageId = await this.getPackageId(this.pythStateId);
    }
    return this.pythPackageId;
  }

  /**
   * Get the priceFeedObjectId for a given feedId if not already cached
   * @param feedId
   */
  async getPriceFeedObjectId(feedId: string): Promise<ObjectId | undefined> {
    const normalizedFeedId = feedId.replace('0x', '');
    if (!this.priceFeedObjectIdCache.has(normalizedFeedId)) {
      const { id: tableId, fieldType } = await this.getPriceTableInfo();
      const PriceIdentifier = bcs.struct('PriceIdentifier', {
        bytes: bcs.vector(bcs.u8()),
      });
      const adapter = new SuiClientAdapter(this.provider);
      const result = await adapter.getDynamicFieldObject({
        parentId: tableId,
        name: {
          type: `${fieldType}::price_identifier::PriceIdentifier`,
          value: PriceIdentifier.serialize({
            bytes: Array.from(fromHex(normalizedFeedId)),
          }).toBytes(),
        },
      });
      if (!result.data || !result.data.content) {
        return undefined;
      }
      if (result.data.content.dataType !== 'moveObject') {
        throw new Error('Price feed type mismatch');
      }
      this.priceFeedObjectIdCache.set(
        normalizedFeedId,
        // eslint-disable-next-line @typescript-eslint/ban-ts-comment
        // @ts-ignore
        result.data.content.value
      );
    }
    return this.priceFeedObjectIdCache.get(normalizedFeedId);
  }

  /**
   * Fetches the price table object id for the current state id if not cached
   * @returns price table object id
   */
  async getPriceTableInfo(): Promise<{ id: ObjectId; fieldType: ObjectId }> {
    if (this.priceTableInfo === undefined) {
      const result = await this.provider.core.getDynamicObjectField({
        parentId: this.pythStateId,
        name: {
          type: 'vector<u8>',
          bcs: bcs
            .vector(bcs.u8())
            .serialize([112, 114, 105, 99, 101, 95, 105, 110, 102, 111])
            .toBytes(),
        },
        include: {
          json: true
        }
      });
      if (!result.object || !result.object.type) {
        throw new Error(
          'Price Table not found, contract may not be initialized'
        );
      }
      let type = result.object.type.replace('0x0000000000000000000000000000000000000000000000000000000000000002::table::Table<', '');
      type = type.replace(
        '::price_identifier::PriceIdentifier,0x0000000000000000000000000000000000000000000000000000000000000002::object::ID>',
        ''
      );
      this.priceTableInfo = { id: result.object.objectId, fieldType: type };
    }
    return this.priceTableInfo;
  }

  /**
   * Obtains the vaa bytes embedded in an accumulator message.
   * @param accumulatorMessage - the accumulator price update message
   * @returns vaa bytes as a uint8 array
   */
  extractVaaBytesFromAccumulatorMessage(
    accumulatorMessage: Uint8Array
  ): Uint8Array {
    // the first 6 bytes in the accumulator message encode the header, major, and minor bytes
    // we ignore them, since we are only interested in the VAA bytes
    const view = new DataView(
      accumulatorMessage.buffer,
      accumulatorMessage.byteOffset,
      accumulatorMessage.byteLength
    );
    const trailingPayloadSize = view.getUint8(6);
    const vaaSizeOffset =
      7 + // header bytes (header(4) + major(1) + minor(1) + trailing payload size(1))
      trailingPayloadSize + // trailing payload (variable number of bytes)
      1; // proof_type (1 byte)
    const vaaSize = view.getUint16(vaaSizeOffset, false);
    const vaaOffset = vaaSizeOffset + 2;
    return accumulatorMessage.subarray(vaaOffset, vaaOffset + vaaSize);
  }
}
