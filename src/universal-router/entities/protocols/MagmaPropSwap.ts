import { Transaction, TransactionResult } from '@mysten/sui/transactions';
import { Coin } from '../../../core';
import { Protocol } from '../../constants';
import { Swap, SwapConstructorOptions } from '../Swap';
import { SUI_CLOCK_OBJECT_ID } from '@mysten/sui/utils';

export interface MagmaPropSwapProtocolConfig {
  wrappedRouterPackageId: string;
}

export interface MagmaPropSwapOptions<CInput extends Coin, COutput extends Coin>
  extends SwapConstructorOptions<CInput, COutput, MagmaPropSwapProtocolConfig> {
  xForY: boolean;
}

export class MagmaPropSwap<
  CInput extends Coin,
  COutput extends Coin
> extends Swap<
  CInput,
  COutput,
  MagmaPropSwapProtocolConfig,
  MagmaPropSwapOptions<CInput, COutput>
> {
  public readonly xForY!: boolean;

  constructor(options: MagmaPropSwapOptions<CInput, COutput>) {
    super(options);
    this.xForY = options.xForY;
  }

  public override protocol(): Protocol {
    return Protocol.MAGMA_PROP_AMM;
  }

  public swap =
    (routeObject: TransactionResult) =>
    (tx: Transaction): void => {
      const { wrappedRouterPackageId } = this.protocolConfig;

      tx.moveCall({
        target: `${wrappedRouterPackageId}::swap_router::${
          this.xForY ? 'swap_exact_x_to_y' : 'swap_exact_y_to_x'
        }`,
        typeArguments: [
          this.xForY ? this.input.coinType : this.output.coinType,
          this.xForY ? this.output.coinType : this.input.coinType,
        ],
        arguments: [
          routeObject,
          tx.object(this.pool.id),
          tx.object(SUI_CLOCK_OBJECT_ID),
        ],
      });
    };
}
