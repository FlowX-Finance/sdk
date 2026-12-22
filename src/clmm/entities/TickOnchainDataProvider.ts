import { Tick } from './Tick';
import { TickDataProvider } from './TickDataProvider';
import { CONFIGS, I128_BITS, I32_BITS } from '../constants';
import { NETWORK } from '../../core';
import invariant from 'tiny-invariant';
import { I32BCS, TickRawData } from '../types';
import { SuiGrpcClient } from '@mysten/sui/grpc';
import { getFullnodeUrl } from '../../core/constants';
import { SuiClientAdapter } from '../../core/entities/SuiClientAdapter';

interface TickOnchainDataProviderConstructorArgs {
  network: NETWORK;
  tickManagerId: string;
  client?: SuiGrpcClient;
}

/**
 * A data provider for ticks that is backed by by onchain queries.
 */
export class TickOnchainDataProvider implements TickDataProvider {
  public readonly network: NETWORK;
  private readonly tickManagerId: string;
  private readonly client: SuiGrpcClient;

  constructor({
    network,
    tickManagerId,
    client,
  }: TickOnchainDataProviderConstructorArgs) {
    this.network = network;
    this.tickManagerId = tickManagerId;
    this.client =
      client ??
      new SuiGrpcClient({
        baseUrl: getFullnodeUrl(network),
        network,
      });
  }

  async getTick(index: number): Promise<Tick> {
    const adapter = new SuiClientAdapter(this.client)
    const tickObject: any = await adapter.getDynamicFieldObject({
      parentId: this.tickManagerId,
      name: {
        type: `${CONFIGS[this.network].i32Type}`,
        value: I32BCS.serialize({
          bits: Number(BigInt.asUintN(I32_BITS, BigInt(index)))
        }).toBytes(),
      },
    });
    invariant(tickObject.data, 'tick not found');

    const rawData = tickObject.data?.content?.value as TickRawData;

    return new Tick({
      index,
      liquidityNet: BigInt.asIntN(
        I128_BITS,
        BigInt(rawData.liquidity_net.bits)
      ).toString(),
      liquidityGross: rawData.liquidity_gross,
      feeGrowthOutsideX: rawData.fee_growth_outside_x,
      feeGrowthOutsideY: rawData.fee_growth_outside_y,
      rewardGrowthsOutside: rawData.reward_growths_outside,
    });
  }
}
