import { bcs } from "@mysten/sui/bcs";
import { SuiClientTypes } from "@mysten/sui/client";
import { SuiGrpcClient } from "@mysten/sui/grpc";
import { Transaction } from "@mysten/sui/transactions";
import { toHex } from "@mysten/sui/utils";
import { IncludeOptions } from "../types/IncludeOption";

export class SuiClientAdapter {
  private suiGrpcClient: SuiGrpcClient;

  constructor(client: SuiGrpcClient) {
    this.suiGrpcClient = client;
  }

  getClient() {
    return this.suiGrpcClient;
  }

  async getObject({id, options} :{id: string, options?: IncludeOptions}) {
    const { object } = await this.suiGrpcClient.getObject({
      objectId: id,
      include: {
        json: options?.showJson ?? true,
        content: options?.showContent ?? false,
        previousTransaction: options?.showPreviousTransaction ?? false,
        display: options?.showDisplay ?? false,
      }
    });
    if (!object) {
      return { data: null as any, error: { code: 'notExists', object_id: id } };
    }
    return {
      data: {
        objectId: object.objectId,
        version: object.version,
        digest: object.digest,
        type: object.type,
        owner: object.owner,
        previousTransaction: object.previousTransaction,
        content: {
          ...(object.json || {}),
          type: object.type,
          dataType: object.type === 'package' ? 'package' : 'moveObject'
        },
        display: object.display,
      }
    }
  }

  async getCoinMetadata({coinType}:{coinType: string}) {
    const { coinMetadata } = await this.suiGrpcClient.getCoinMetadata({
      coinType
    });
    if(!coinMetadata) return null;
    return {
      ...coinMetadata
    }
  }

  async resolveNameServiceNames({address} :{address: string}) {
    const { response } = await this.suiGrpcClient.nameService.reverseLookupName({
      address
    });
    return {
      data: response.record?.name ? [response.record.name] : []
    }
  }

  async multiGetObjects({ids, options} : {ids: string[], options?: IncludeOptions}) {
    const { objects } = await this.suiGrpcClient.getObjects({
      objectIds: ids,
      include: {
        json: options?.showJson ?? true,
        content: options?.showContent ?? false,
        previousTransaction: options?.showPreviousTransaction ?? false,
        display: options?.showDisplay ?? false
      }
    });
    return objects.map((obj) => {
      if(obj instanceof Error) {
        return {
          error: {
            code: 'notExists',
            object_id: null as any
          },
          data: null as any
        }
      }
      return {
        data: {
          objectId: obj.objectId,
          version: obj.version,
          digest: obj.digest,
          type: obj.type,
          owner: obj.owner,
          previousTransaction: obj.previousTransaction,
          display: obj.display,
          content: {
            ...(obj.json || {}),
            type: obj.type
          }
        }
      }
    })
  }

  async getOwnedObjects({
    owner, 
    options,
    type,
    cursor,
    limit
  }: {
    owner: string;
    options?: IncludeOptions;
    type?: string | undefined;
    cursor?: string;
    limit?: number;
  }) {
    const resp = await this.suiGrpcClient.listOwnedObjects({
      owner,
      type,
      include: {
        json: options?.showJson ?? true,
        content: options?.showContent ?? false,
        previousTransaction: options?.showPreviousTransaction ?? false,
        display: options?.showDisplay ?? false,
      },
      cursor,
      limit: limit ?? 50
    });
    return {
      data: resp.objects.map((obj) => {
        if(obj instanceof Error) {
          return {
            error: {
              code: 'notExists',
              object_id: null as any,
            },
            data: null as any,
          }
        }
        return {
          data: {
            objectId: obj.objectId,
            version: obj.version,
            digest: obj.digest,
            type: obj.type,
            owner: obj.owner,
            previousTransaction: obj.previousTransaction,
            display: obj.display,
            content: {
              ...(obj.json || {}),
              type: obj.type,
            },
          },
        };
      }),
      nextCursor: resp.cursor ?? null,
      hasNextPage: resp.hasNextPage ?? false,
    }
  }

  async getDynamicFieldObject({parentId, name, options}:{
    parentId: string, 
    name: {
      type: string;
      value: any;
    },
    options?: IncludeOptions,
  }) {
    let dynamicField;
    try {
      ({ dynamicField } = await this.suiGrpcClient.getDynamicField({
        parentId,
        name: {
          type: name.type,
          bcs: name.value,
        },
      }));
    } catch (e: any) {
      // v3 gRPC throws for a missing field; JSON-RPC returned an error object
      if (/not.?found|does not exist/i.test(String(e?.message ?? e))) {
        return {
          error: { code: 'notExists', object_id: null as any },
          data: null as any,
        };
      }
      throw e;
    }
    if (!dynamicField) {
      return {
        error: {
          code: 'notExists',
          object_id: null as any,
        },
        data: null as any,
      };
    }
    const { object } = await this.suiGrpcClient.getObject({
      objectId: dynamicField.fieldId,
      include: {
        json: options?.showJson ?? true,
        content: options?.showContent ?? false,
        previousTransaction: options?.showPreviousTransaction ?? false,
        display: options?.showDisplay ?? false,
      },
    });
    if (!object) {
      return {
        error: {
          code: 'notExists',
          object_id: dynamicField.fieldId,
        },
        data: null,
      };
    }
    return {
      data: {
        objectId: object.objectId,
        version: object.version,
        digest: object.digest,
        type: object.type,
        owner: object.owner,
        previousTransaction: object.previousTransaction,
        display: object.display,
        content: {
          ...(object.json || {}),
          type: object.type,
          dataType: object.type === 'package' ? 'package' : 'moveObject'
        },
      },
    };
  }

  decodeDynamicFieldName = (type: string, bcsBytes: Uint8Array) => {
    switch (type) {
      case 'u8':   return bcs.u8().parse(bcsBytes);
      case 'u16':  return bcs.u16().parse(bcsBytes);
      case 'u32':  return bcs.u32().parse(bcsBytes);
      case 'u64':  return bcs.u64().parse(bcsBytes);
      case 'u128': return bcs.u128().parse(bcsBytes);
      case 'u256': return bcs.u256().parse(bcsBytes);
      case 'bool': return bcs.bool().parse(bcsBytes);
      case '0x1::string::String':
      case '0x1::ascii::String':
        return bcs.string().parse(bcsBytes);
      case 'address':
      case '0x2::object::ID':
        return bcs.Address.parse(bcsBytes);
      default:
        return toHex(bcsBytes);
    }
  }

  async getDynamicFields({
    parentId,
    cursor,
    limit
  }: {
    parentId: string;
    cursor?: string;
    limit?: number;
  }) {
    const result = await this.suiGrpcClient.listDynamicFields({
      parentId,
      cursor,
      limit: limit ?? 50,
    });
    return {
      data: result.dynamicFields.map((item) => ({
        ...item,
        objectId: item.childId ?? item.fieldId,
        objectType: item.valueType,
        name: {
          type: item.name.type,
          value: item.name.bcs && item.name.type
            ? this.decodeDynamicFieldName(item.name.type, item.name.bcs)
            : item.name.bcs,
        },
      })),
      nextCursor: result.cursor ?? null,
      hasNextPage: result.hasNextPage,
    };
  }

  async devInspectTransactionBlock({
    sender,
    transactionBlock
  }: {
    sender: string;
    transactionBlock: Transaction
  }) {
    transactionBlock.setSender(sender);
    const result = await this.suiGrpcClient.core.simulateTransaction({
      transaction: transactionBlock,
      checksEnabled: false,
      include: {
        effects: true,
        events: true,
        commandResults: true,
      },
    });
    if(result.FailedTransaction) {
      return {
        effects: {
          status: {
            status: 'failure',
            error: result.FailedTransaction.effects.status.error?.message
          },
          gasUsed: result.FailedTransaction.effects.gasUsed,
        },
        events: result.FailedTransaction.events.map((item) => {
          return {
            ...item,
            type: item.eventType,
            parsedJson: item.json
          }
        }),
        results: [] as any
      }
    }
    let results: any = [];
    if ((result.commandResults)?.length > 0) {
      results = result.commandResults.map(item => ({
        returnValues: (item?.returnValues ?? []).map(rv => [Array.from(rv?.bcs ?? [])]),
      }));
    }
    return {
      effects: {
        status: {
          status: result.Transaction.status.success ? 'success' : 'failure',
          error: result.Transaction.status.error?.message
        },
        gasUsed: result.Transaction.effects.gasUsed,
      },
      events: result.Transaction.events.map((item) => {
        return {
          ...item,
          type: item.eventType,
          parsedJson: item.json
        }
      }),
      results,
    };
  }

  async getAllBalances({ owner} : {
    owner: string
  }) {
    let hasNextPage = false, cursor: string | null = null;
    const balances: SuiClientTypes.Balance[] = [];
    do {
      const res = await this.suiGrpcClient.listBalances({
        owner,
        cursor,
      });
      cursor = res.cursor;
      hasNextPage = res.hasNextPage;
      balances.push(...res.balances);
    } while(hasNextPage);
    return balances.map((item) => {
      return {
        coinType: item.coinType,
        totalBalance: item.balance,
      };
    });
  }

  async getCoins({
    owner,
    coinType,
    cursor,
  }: {
    owner: string,
    coinType?: string,
    cursor?: string
  }) {
    const resp = await this.suiGrpcClient.listCoins({
      owner,
      coinType,
      cursor
    });
    return {
      data: resp.objects.map((coin) => ({
        ...coin,
        coinObjectId: coin.objectId,
        coinType: coin.type
      })),
      nextCursor: resp.cursor ?? null,
      hasNextPage: resp.hasNextPage
    }
  }
  async getBalance({ coinType, owner }: {
    coinType: string;
    owner: string;
  }) {
    const { balance } = await this.suiGrpcClient.getBalance({
      owner,
      coinType
    });
    return {
      totalBalance: balance.balance
    }
  }
}