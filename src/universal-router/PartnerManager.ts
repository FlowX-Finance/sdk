import { isNil } from '../core/utils/internal';
import invariant from 'tiny-invariant';

import { Transaction } from '@mysten/sui/transactions';
import { normalizeStructTag } from '@mysten/sui/utils';

import {
  Coin,
  CoinAmount,
  getAllDynamicFields,
  multiGetObjects,
  NETWORK,
  PromiseAll,
} from '../core';
import { CONFIGS } from './constants';
import { SuiGrpcClient } from '@mysten/sui/grpc';
import { getFullnodeUrl } from '../core/constants';
import { SuiClientAdapter } from '../core/entities/SuiClientAdapter';
import { bcs } from '@mysten/sui/bcs';
import { TypeNameBCS } from '../limit-order';

interface PartnerManagerConstructorArgs {
  network: NETWORK;
  client?: SuiGrpcClient;
}

interface GetCommissionAmountsOptions {
  address: string;
  coins?: Coin[];
}

interface WithdrawnCommissionsOptions extends GetCommissionAmountsOptions {
  recipient: string;
}

export class PartnerManager {
  private readonly network: NETWORK;
  private readonly client: SuiGrpcClient;

  private partnersParentId!: string;
  private mappingPartnerBalancesParentId: Record<string, string> = {};

  constructor({ network, client }: PartnerManagerConstructorArgs) {
    this.network = network;
    this.client =
      client ??
      new SuiGrpcClient({
        baseUrl: getFullnodeUrl(network),
        network
      });
  }

  get adapter() {
    return new SuiClientAdapter(this.client);
  }

  async getPartnersBalanceParentId(address: string) {
    if (!this.partnersParentId) {
      const partnerRegistryObjectId =
        CONFIGS[this.network].partnerRegistryObjectId;
      const partnerRegistryObject: any = await this.adapter.getObject({
        id: partnerRegistryObjectId,
      });

      invariant(
        !partnerRegistryObject.error,
        `PartnerRegistry object not found with ID=${partnerRegistryObjectId}`
      );

      this.partnersParentId =
        partnerRegistryObject.data.content.partners.id;
    }

    if (!this.mappingPartnerBalancesParentId[address]) {
      const df: any = await this.adapter.getDynamicFieldObject({
        parentId: this.partnersParentId,
        name: {
          type: 'address',
          value: bcs.Address.serialize(address).toBytes(),
        },
      });

      if (!df.error) {
        this.mappingPartnerBalancesParentId[address] =
          df.data.content.value.balances.id;
      }
    }

    return this.mappingPartnerBalancesParentId[address];
  }

  async getCommissionAmounts({ address, coins }: GetCommissionAmountsOptions) {
    const isAll = isNil(coins);

    const partnerBalancesParentId = await this.getPartnersBalanceParentId(
      address
    );

    if (!partnerBalancesParentId) {
      return [];
    }

    if (isAll) {
      const dfs = await getAllDynamicFields(
        partnerBalancesParentId,
        this.client
      );
      const dfObjectIds = dfs.map((df) => df.objectId);
      const dfObjects: any[] = await multiGetObjects(this.client, dfObjectIds, {
        showContent: true,
      });

      return dfObjects
        .filter((df) => df.content.value != '0')
        .map((df) =>
          CoinAmount.fromRawAmount(
            new Coin(normalizeStructTag(df.content.name)),
            df.content.value
          )
        );
    } else {
      const dfObjects: any[] = await PromiseAll(
        coins.map((coin) =>
          this.adapter.getDynamicFieldObject({
            parentId: partnerBalancesParentId,
            name: {
              type: '0x1::type_name::TypeName',
              value: TypeNameBCS.serialize({ name: coin.coinType.replace('0x', '')}).toBytes(),
            },
          })
        )
      );

      return dfObjects
        .filter((df) => df.data.content.value != '0')
        .map((df) =>
          CoinAmount.fromRawAmount(
            new Coin(
              normalizeStructTag(df.data.content.name)
            ),
            df.data.content.value
          )
        );
    }
  }

  withdrawCommissions =
    ({ address, coins, recipient }: WithdrawnCommissionsOptions) =>
    async (tx = new Transaction()) => {
      const commissionAmounts = await this.getCommissionAmounts({
        address,
        coins,
      });

      if (commissionAmounts.length > 0) {
        const { packageId, partnerRegistryObjectId, versionedObjectId } =
          CONFIGS[this.network];

        commissionAmounts.forEach((commissionAmount) => {
          tx.moveCall({
            target: `${packageId}::partner_manager::withdraw`,
            typeArguments: [commissionAmount.coin.coinType],
            arguments: [
              tx.object(partnerRegistryObjectId),
              tx.pure.u64(commissionAmount.quotient.toString()),
              tx.pure.address(recipient),
              tx.object(versionedObjectId),
            ],
          });
        });
      }

      return tx;
    };
}
