import {
  Transaction,
  TransactionArgument,
  TransactionResult,
} from '@mysten/sui/transactions';
import {
  BigintIsh,
  MODULE_OPTION,
  NETWORK,
  STD_PACKAGE_ID,
} from '../constants';
import { cloneDeep, isNil } from '../utils/internal';
import { SuiGrpcClient } from '@mysten/sui/grpc';
import { getFullnodeUrl } from '../constants';
import { SuiClientAdapter } from './SuiClientAdapter';
import { IncludeOptions } from '../types/IncludeOption';

export class TxBuilder {
  static _client: SuiGrpcClient;
  // public _client: SuiClient;
  public _tx: Transaction;
  public _coinIn!: TransactionArgument;
  public _sender!: string;

  constructor(public network: NETWORK) {
    this._tx = new Transaction();
  }

  static createInstance<T>(network: NETWORK): T {
    const ins = new this(network);

    return ins as T;
  }

  static setClient(client: SuiGrpcClient) {
    TxBuilder._client = client;
  }

  /** Per-instance client (takes precedence over the static one). */
  private _ownClient?: SuiGrpcClient;
  private static _defaultClients: Partial<Record<NETWORK, SuiGrpcClient>> = {};

  get _client(): SuiGrpcClient {
    if (this._ownClient) return this._ownClient;
    if (TxBuilder._client) return TxBuilder._client;
    // 2.x created a fresh client on every access; cache one per network.
    return (TxBuilder._defaultClients[this.network] ??= new SuiGrpcClient({
      baseUrl: getFullnodeUrl(this.network),
      network: this.network,
    }));
  }

  /**
   * Use `client` for this instance only (no global side effect, unlike
   * `suiClient()` / `TxBuilder.setClient()`).
   */
  withClient(client: SuiGrpcClient): this {
    this._ownClient = client;
    return this;
  }

  clone() {
    // never deep-clone the gRPC client
    const client = this._ownClient;
    this._ownClient = undefined;
    try {
      const copy = cloneDeep(this);
      copy._ownClient = client;
      return copy;
    } finally {
      this._ownClient = client;
    }
  }

  suiClient(client: SuiGrpcClient) {
    TxBuilder._client = client;

    return this;
  }

  tx(tx: Transaction) {
    this._tx = tx;

    return this;
  }

  getTx() {
    return this._tx;
  }

  get _adapter() {
    return new SuiClientAdapter(this._client);
  }

  coinIn(coinIn: TransactionArgument) {
    this._coinIn = coinIn;

    return this;
  }

  sender(sender: string) {
    this._sender = sender;

    return this;
  }

  protected createU64Option(
    value?: string | TransactionResult
  ): TransactionResult {
    const tx = this._tx;
    return tx.moveCall({
      package: STD_PACKAGE_ID,
      module: MODULE_OPTION,
      function: !isNil(value) ? 'some' : 'none',
      typeArguments: ['u64'],
      arguments: !isNil(value)
        ? [typeof value === 'string' ? tx.pure.u64(value) : value]
        : [],
    });
  }

  protected createAddressOption(
    value?: string | TransactionResult
  ): TransactionResult {
    const tx = this._tx;
    return tx.moveCall({
      package: STD_PACKAGE_ID,
      module: MODULE_OPTION,
      function: !isNil(value) ? 'some' : 'none',
      typeArguments: ['address'],
      arguments: !isNil(value)
        ? [typeof value === 'string' ? tx.pure.address(value) : value]
        : [],
    });
  }

  protected createBooleanOption(
    value?: boolean | TransactionResult
  ): TransactionResult {
    const tx = this._tx;
    return tx.moveCall({
      package: STD_PACKAGE_ID,
      module: MODULE_OPTION,
      function: !isNil(value) ? 'some' : 'none',
      typeArguments: ['bool'],
      arguments: !isNil(value)
        ? [typeof value === 'boolean' ? tx.pure.bool(value) : value]
        : [],
    });
  }

  async getFullyOwnedObjects(
    account: string,
    type?: string,
    options?: IncludeOptions,
  ) {
    let hasNextPage = false;
    const data: any[] = [];
    let cursor: string | undefined;
    do {
      const results =
        await this._adapter.getOwnedObjects({
          owner: account,
          options,
          cursor,
          type,
        });

      cursor = results.nextCursor ?? undefined;
      hasNextPage = results.hasNextPage;

      data.push(...results.data);
    } while (hasNextPage);

    return data;
  }

  async getMultipleIds(lpObjectIds: string[]) {
    const splitObjectIds: string[][] = [];
    for (let i = 0; i < lpObjectIds.length; i += 50) {
      splitObjectIds.push(lpObjectIds.slice(i, i + 50));
    }

    const splitContentInfos = await Promise.all(
      splitObjectIds.map((items) =>
        this._adapter.multiGetObjects({
          ids: items,
        })
      )
    );

    return splitContentInfos.flat();
  }

  async getFullyDynamicFields(parentId: string) {
    let cursor: string | undefined,
      hasNextPage = false;

    const data: any[] = [];
    do {
      const result = await this._adapter.getDynamicFields({
        parentId,
        cursor,
      });

      cursor = result.nextCursor ?? undefined;
      hasNextPage = result.hasNextPage;
      data.push(...result.data);
    } while (hasNextPage);

    return data;
  }
}
