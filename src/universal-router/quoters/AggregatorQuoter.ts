import { normalizeStructTag, normalizeSuiObjectId } from '@mysten/sui/utils';
import invariant from 'tiny-invariant';

import BigNumber from 'bignumber.js';
import BN from 'bn.js';
import { ClmmTickMath } from '../../clmm/utils';
import {
  Coin,
  NETWORK,
  ONE,
  ObjectId,
  Percent,
  Coin as Token,
  maxBn,
  minBn,
  removeEmptyFields,
} from '../../core';
import {
  BPS,
  CONFIGS,
  CommissionType,
  DEFAULT_EXCLUDED_SOURCES,
  Protocol,
} from '../constants';
import { Route } from '../entities';
import {
  AftermathLsdSwap,
  AftermathSwap,
  AlphaFiSwap,
  BlueMoveFunSwap,
  BluefinSwap,
  BluemoveSwap,
  CetusSwap,
  DeepbookSwap,
  DeepbookV3Swap,
  DipCoinDexSwap,
  FlowxPmmSwap,
  FlowxV2Swap,
  FlowxV3Swap,
  FullSailSwap,
  HaedalPMMSwap,
  HaedalSwap,
  HopFunSwap,
  IpxTideSwap,
  KriyaDexSwap,
  KriyaV3Swap,
  MagmaFinanceSwap,
  MetastableSwap,
  MomentumFinanceSwap,
  ObricSwap,
  SevenKFunSwap,
  SevenKV1DexSwap,
  SpringSuiSwap,
  SteammSwap,
  TradeportSwap,
  TurbosFunSwap,
  TurbosSwap,
  VoloLsdSwap,
  CetusDlmmSwap,
} from '../entities/protocols';
import { FerraClmmSwap } from '../entities/protocols/FerraClmmSwap';
import { OracleInfo, SteammQuoterType } from '../types';
import JsonBigInt from '../utils/JsonBigInt';
import { IBatchQuoter } from './IBatchQuoter';
import { IQuoter } from './IQuoter';
import {
  BatchQuoteQueryParams,
  GetRoutesResult,
  SingleQuoteQueryParams,
} from './types';
import { FerraDlmmSwap } from '../entities/protocols/FerraDlmmSwap';
import { MagmaAlmmSwap } from '../entities/protocols/MagmaAlmmSwap';
import { SuiRewardsMeSwap } from '../entities/protocols/SuiRewardsMeSwap';
import { BoltSwap } from '../entities/protocols/BoltSwap';
import { MagmaPropSwap } from '../entities/protocols/MagmaPropSwap';

interface AggregatorQuoterResponse {
  code: number;
  message: string;
  data: AggregatorQuoterResult;
  requestId: string;
}

interface AggregatorQuoterResult {
  tokenIn: string;
  tokenOut: string;
  amountIn: string;
  amountOut: string;
  amountInUsd: string;
  amountOutUsd: string;
  priceImpact: string;
  feeToken: string;
  feeAmount: string;
  paths: Path[][];
  protocolConfig: Record<string, any>;
}

interface Path {
  poolId: string;
  source: string;
  sourceType: string;
  tokenIn: string;
  tokenOut: string;
  amountIn: string;
  amountOut: string;
  extra:
    | ExtraInfoDefault
    | UniswapV3Extra
    | AftermathExtra
    | FlowxV3Extra
    | FlowxPmmExtra
    | DeepbookExtra
    | DeepbookV3Extra
    | ObricExtra
    | OracleExtra;
}

interface ExtraInfoDefault {
  swapXToY: boolean;
}

interface OracleExtra extends ExtraInfoDefault {
  oracles: OracleInfo[];
}

interface UniswapV3Extra extends ExtraInfoDefault {
  nextStateSqrtRatioX64: string;
  nextStateLiquidity: string;
  nextStateTickCurrent: string;
  minSqrtPriceHasLiquidity: string;
  maxSqrtPriceHasLiquidity: string;
}

interface AftermathExtra extends ExtraInfoDefault {
  lpCoinType: string;
}

interface FlowxV3Extra extends ExtraInfoDefault, UniswapV3Extra {
  fee: number;
}

interface TurbosExtra extends ExtraInfoDefault, UniswapV3Extra {
  poolStructTag: string;
}

interface FlowxPmmExtra extends ExtraInfoDefault {
  swapTimestampMs: number;
  amountInUnused: number;
  signatures: string[];
}

interface DeepbookExtra extends ExtraInfoDefault {
  lotSize: string;
}

interface DeepbookV3Extra extends ExtraInfoDefault {
  deepFee: string;
}

interface ObricExtra extends ExtraInfoDefault, OracleExtra {
  xPriceId: string;
  yPriceId: string;
}

interface SteammExtra extends ExtraInfoDefault, OracleExtra {
  quoterType: string;
  bankX: string;
  bankY: string;
  bankXStructTag: string;
  bankYStructTag: string;
  lendingMarketX: string;
  lendingMarketY: string;
  poolStructTag: string;
}

interface SevenKV1DexExtra extends ExtraInfoDefault, OracleExtra {
  poolStructTag: string;
}

const AGGREGATOR_BPS = 10000;
export class AggregatorQuoter
  implements IQuoter<Coin, Coin>, IBatchQuoter<Coin, Coin>
{
  constructor(
    public readonly network: NETWORK,
    public readonly apiKey?: string
  ) {}

  /** Append `apiKey` only when one is configured (2.x sent `apiKey=undefined`). */
  private withApiKey(url: string): string {
    if (!this.apiKey) return url;
    const sep = url.includes('?') ? '&' : '?';
    return `${url}${sep}${new URLSearchParams({ apiKey: this.apiKey })}`;
  }

  private buildPath(path: Path, protocolConfig: any) {
    switch (path.source) {
      case Protocol.FLOWX_V2:
        return new FlowxV2Swap({
          network: this.network,
          pool: new ObjectId(path.poolId),
          input: new Coin(path.tokenIn),
          output: new Coin(path.tokenOut),
          amountIn: path.amountIn.toString(),
          amountOut: path.amountOut.toString(),
          protocolConfig,
        });
      case Protocol.FLOWX_V3: {
        const extra = path.extra as FlowxV3Extra;
        const [minSqrtPriceX64HasLiquidity, maxSqrtPriceX64HasLiquidity] = [
          new BN(
            extra.minSqrtPriceHasLiquidity?.toString() ||
              ClmmTickMath.MIN_SQRT_RATIO
          ),
          new BN(
            extra.maxSqrtPriceHasLiquidity?.toString() ||
              ClmmTickMath.MAX_SQRT_RATIO
          ),
        ];
        return new FlowxV3Swap({
          network: this.network,
          pool: new ObjectId(path.poolId),
          input: new Coin(path.tokenIn),
          output: new Coin(path.tokenOut),
          amountIn: path.amountIn.toString(),
          amountOut: path.amountOut.toString(),
          xForY: !!extra.swapXToY,
          poolFee: extra.fee || '0',
          sqrtPriceX64Limit: extra.nextStateSqrtRatioX64?.toString() || '0',
          maxSqrtPriceX64HasLiquidity: minBn(
            ClmmTickMath.MAX_SQRT_RATIO.sub(ONE),
            maxSqrtPriceX64HasLiquidity
          ),
          minSqrtPriceX64HasLiquidity: maxBn(
            ClmmTickMath.MIN_SQRT_RATIO.add(ONE),
            minSqrtPriceX64HasLiquidity
          ),
          protocolConfig,
        });
      }
      case Protocol.AFTERMATH: {
        const extra = path.extra as AftermathExtra;
        return new AftermathSwap({
          network: this.network,
          pool: new ObjectId(path.poolId),
          input: new Coin(path.tokenIn),
          output: new Coin(path.tokenOut),
          amountIn: path.amountIn.toString(),
          amountOut: path.amountOut.toString(),
          lpCoinType: extra.lpCoinType || '',
          protocolConfig,
        });
      }
      case Protocol.CETUS: {
        const extra = path.extra as FlowxV3Extra;
        const [minSqrtPriceX64HasLiquidity, maxSqrtPriceX64HasLiquidity] = [
          new BN(
            extra.minSqrtPriceHasLiquidity?.toString() ||
              ClmmTickMath.MIN_SQRT_RATIO
          ),
          new BN(
            extra.maxSqrtPriceHasLiquidity?.toString() ||
              ClmmTickMath.MAX_SQRT_RATIO
          ),
        ];
        return new CetusSwap({
          network: this.network,
          pool: new ObjectId(path.poolId),
          input: new Coin(path.tokenIn),
          output: new Coin(path.tokenOut),
          amountIn: path.amountIn.toString(),
          amountOut: path.amountOut.toString(),
          xForY: !!extra.swapXToY,
          sqrtPriceX64Limit: extra.nextStateSqrtRatioX64?.toString() || '0',
          maxSqrtPriceX64HasLiquidity: minBn(
            ClmmTickMath.MAX_SQRT_RATIO.sub(ONE),
            maxSqrtPriceX64HasLiquidity
          ),
          minSqrtPriceX64HasLiquidity: maxBn(
            ClmmTickMath.MIN_SQRT_RATIO.add(ONE),
            minSqrtPriceX64HasLiquidity
          ),
          protocolConfig,
        });
      }
      case Protocol.DEEPBOOK: {
        const extra = path.extra as DeepbookExtra;
        return new DeepbookSwap({
          network: this.network,
          pool: new ObjectId(path.poolId),
          input: new Coin(path.tokenIn),
          output: new Coin(path.tokenOut),
          amountIn: path.amountIn.toString(),
          amountOut: path.amountOut.toString(),
          xForY: !!extra.swapXToY,
          lotSize: extra.lotSize || '0',
          protocolConfig,
        });
      }
      case Protocol.KRIYA_DEX:
        return new KriyaDexSwap({
          network: this.network,
          pool: new ObjectId(path.poolId),
          input: new Coin(path.tokenIn),
          output: new Coin(path.tokenOut),
          amountIn: path.amountIn.toString(),
          amountOut: path.amountOut.toString(),
          xForY: !!path.extra.swapXToY,
          protocolConfig,
        });
      case Protocol.TURBOS_FIANCE: {
        const extra = path.extra as TurbosExtra;
        const [minSqrtPriceX64HasLiquidity, maxSqrtPriceX64HasLiquidity] = [
          new BN(
            extra.minSqrtPriceHasLiquidity?.toString() ||
              ClmmTickMath.MIN_SQRT_RATIO
          ),
          new BN(
            extra.maxSqrtPriceHasLiquidity?.toString() ||
              ClmmTickMath.MAX_SQRT_RATIO
          ),
        ];
        return new TurbosSwap({
          network: this.network,
          pool: new ObjectId(path.poolId),
          input: new Coin(path.tokenIn),
          output: new Coin(path.tokenOut),
          amountIn: path.amountIn.toString(),
          amountOut: path.amountOut.toString(),
          xForY: !!extra.swapXToY,
          sqrtPriceX64Limit: extra.nextStateSqrtRatioX64?.toString() || '0',
          maxSqrtPriceX64HasLiquidity: minBn(
            ClmmTickMath.MAX_SQRT_RATIO.sub(ONE),
            maxSqrtPriceX64HasLiquidity
          ),
          minSqrtPriceX64HasLiquidity: maxBn(
            ClmmTickMath.MIN_SQRT_RATIO.add(ONE),
            minSqrtPriceX64HasLiquidity
          ),
          poolStructTag: extra.poolStructTag,
          protocolConfig,
        });
      }
      case Protocol.KRIYA_V3: {
        const extra = path.extra as TurbosExtra;
        const [minSqrtPriceX64HasLiquidity, maxSqrtPriceX64HasLiquidity] = [
          new BN(
            extra.minSqrtPriceHasLiquidity?.toString() ||
              ClmmTickMath.MIN_SQRT_RATIO
          ),
          new BN(
            extra.maxSqrtPriceHasLiquidity?.toString() ||
              ClmmTickMath.MAX_SQRT_RATIO
          ),
        ];
        return new KriyaV3Swap({
          network: this.network,
          pool: new ObjectId(path.poolId),
          input: new Coin(path.tokenIn),
          output: new Coin(path.tokenOut),
          amountIn: path.amountIn.toString(),
          amountOut: path.amountOut.toString(),
          xForY: !!extra.swapXToY,
          sqrtPriceX64Limit: extra.nextStateSqrtRatioX64?.toString() || '0',
          maxSqrtPriceX64HasLiquidity: minBn(
            ClmmTickMath.MAX_SQRT_RATIO.sub(ONE),
            maxSqrtPriceX64HasLiquidity
          ),
          minSqrtPriceX64HasLiquidity: maxBn(
            ClmmTickMath.MIN_SQRT_RATIO.add(ONE),
            minSqrtPriceX64HasLiquidity
          ),
          protocolConfig,
        });
      }
      case Protocol.DEEPBOOK_V3: {
        const extra = path.extra as DeepbookV3Extra;
        return new DeepbookV3Swap({
          network: this.network,
          pool: new ObjectId(path.poolId),
          input: new Coin(path.tokenIn),
          output: new Coin(path.tokenOut),
          amountIn: path.amountIn.toString(),
          amountOut: path.amountOut.toString(),
          xForY: !!extra.swapXToY,
          deepFeeAmount: extra.deepFee || '0',
          protocolConfig,
        });
      }
      case Protocol.BLUEMOVE:
        return new BluemoveSwap({
          network: this.network,
          pool: new ObjectId(path.poolId),
          input: new Coin(path.tokenIn),
          output: new Coin(path.tokenOut),
          amountIn: path.amountIn.toString(),
          amountOut: path.amountOut.toString(),
          protocolConfig,
        });
      case Protocol.BLUEFIN: {
        const extra = path.extra as TurbosExtra;
        const [minSqrtPriceX64HasLiquidity, maxSqrtPriceX64HasLiquidity] = [
          new BN(
            extra.minSqrtPriceHasLiquidity?.toString() ||
              ClmmTickMath.MIN_SQRT_RATIO
          ),
          new BN(
            extra.maxSqrtPriceHasLiquidity?.toString() ||
              ClmmTickMath.MAX_SQRT_RATIO
          ),
        ];
        return new BluefinSwap({
          network: this.network,
          pool: new ObjectId(path.poolId),
          input: new Coin(path.tokenIn),
          output: new Coin(path.tokenOut),
          amountIn: path.amountIn.toString(),
          amountOut: path.amountOut.toString(),
          xForY: !!extra.swapXToY,
          sqrtPriceX64Limit: extra.nextStateSqrtRatioX64?.toString() || '0',
          maxSqrtPriceX64HasLiquidity: minBn(
            ClmmTickMath.MAX_SQRT_RATIO.sub(ONE),
            maxSqrtPriceX64HasLiquidity
          ),
          minSqrtPriceX64HasLiquidity: maxBn(
            ClmmTickMath.MIN_SQRT_RATIO.add(ONE),
            minSqrtPriceX64HasLiquidity
          ),
          protocolConfig,
        });
      }
      case Protocol.FLOWX_PMM: {
        const extra = path.extra as FlowxPmmExtra;
        return new FlowxPmmSwap({
          network: this.network,
          pool: new ObjectId(path.poolId),
          input: new Coin(path.tokenIn),
          output: new Coin(path.tokenOut),
          amountIn: path.amountIn.toString(),
          amountOut: path.amountOut.toString(),
          xForY: path.extra.swapXToY,
          signatures: extra.signatures,
          swapTimestampMs: extra.swapTimestampMs,
          protocolConfig,
        });
      }
      case Protocol.BLUEMOVE_FUN:
        return new BlueMoveFunSwap({
          network: this.network,
          pool: new ObjectId(path.poolId),
          input: new Coin(path.tokenIn),
          output: new Coin(path.tokenOut),
          amountIn: path.amountIn.toString(),
          amountOut: path.amountOut.toString(),
          xForY: !!path.extra?.swapXToY,
          protocolConfig,
        });
      case Protocol.HOP_FUN:
        return new HopFunSwap({
          network: this.network,
          pool: new ObjectId(path.poolId),
          input: new Coin(path.tokenIn),
          output: new Coin(path.tokenOut),
          amountIn: path.amountIn.toString(),
          amountOut: path.amountOut.toString(),
          xForY: !!path.extra.swapXToY,
          protocolConfig,
        });
      case Protocol.SEVEN_K_FUN:
        return new SevenKFunSwap({
          network: this.network,
          pool: new ObjectId(path.poolId),
          input: new Coin(path.tokenIn),
          output: new Coin(path.tokenOut),
          amountIn: path.amountIn.toString(),
          amountOut: path.amountOut.toString(),
          xForY: !!path.extra.swapXToY,
          protocolConfig,
        });
      case Protocol.TURBOS_FUN:
        return new TurbosFunSwap({
          network: this.network,
          pool: new ObjectId(path.poolId),
          input: new Coin(path.tokenIn),
          output: new Coin(path.tokenOut),
          amountIn: path.amountIn.toString(),
          amountOut: path.amountOut.toString(),
          xForY: !!path.extra.swapXToY,
          protocolConfig,
        });
      case Protocol.OBRIC: {
        const extra = path.extra as ObricExtra;
        return new ObricSwap({
          network: this.network,
          pool: new ObjectId(path.poolId),
          input: new Coin(path.tokenIn),
          output: new Coin(path.tokenOut),
          amountIn: path.amountIn.toString(),
          amountOut: path.amountOut.toString(),
          xForY: !!extra.swapXToY,
          xPriceId: extra.xPriceId ?? '',
          yPriceId: extra.yPriceId ?? '',
          protocolConfig,
        });
      }
      case Protocol.HAEDAL_PMM: {
        const extra = path.extra as OracleExtra;
        return new HaedalPMMSwap({
          network: this.network,
          pool: new ObjectId(path.poolId),
          input: new Coin(path.tokenIn),
          output: new Coin(path.tokenOut),
          amountIn: path.amountIn.toString(),
          amountOut: path.amountOut.toString(),
          xForY: !!extra.swapXToY,
          oracles: extra.oracles,
          protocolConfig,
        });
      }
      case Protocol.HAEDAL:
        return new HaedalSwap({
          network: this.network,
          pool: new ObjectId(path.poolId),
          input: new Coin(path.tokenIn),
          output: new Coin(path.tokenOut),
          amountIn: path.amountIn.toString(),
          amountOut: path.amountOut.toString(),
          xForY: !!path.extra.swapXToY,
          protocolConfig,
        });
      case Protocol.SPRING_SUI:
        return new SpringSuiSwap({
          network: this.network,
          pool: new ObjectId(path.poolId),
          input: new Coin(path.tokenIn),
          output: new Coin(path.tokenOut),
          amountIn: path.amountIn.toString(),
          amountOut: path.amountOut.toString(),
          xForY: !!path.extra.swapXToY,
          protocolConfig,
        });
      case Protocol.ALPHA_FI:
        return new AlphaFiSwap({
          network: this.network,
          pool: new ObjectId(path.poolId),
          input: new Coin(path.tokenIn),
          output: new Coin(path.tokenOut),
          amountIn: path.amountIn.toString(),
          amountOut: path.amountOut.toString(),
          xForY: !!path.extra.swapXToY,
          protocolConfig,
        });
      case Protocol.VOLO_LSD:
        return new VoloLsdSwap({
          network: this.network,
          pool: new ObjectId(path.poolId),
          input: new Coin(path.tokenIn),
          output: new Coin(path.tokenOut),
          amountIn: path.amountIn.toString(),
          amountOut: path.amountOut.toString(),
          xForY: !!path.extra.swapXToY,
          protocolConfig,
        });
      case Protocol.AFTERMATH_LSD:
        return new AftermathLsdSwap({
          network: this.network,
          pool: new ObjectId(path.poolId),
          input: new Coin(path.tokenIn),
          output: new Coin(path.tokenOut),
          amountIn: path.amountIn.toString(),
          amountOut: path.amountOut.toString(),
          xForY: !!path.extra.swapXToY,
          protocolConfig,
        });
      case Protocol.STEAMM: {
        const extra = path.extra as SteammExtra;
        return new SteammSwap({
          network: this.network,
          pool: new ObjectId(path.poolId),
          input: new Coin(path.tokenIn),
          output: new Coin(path.tokenOut),
          amountIn: path.amountIn.toString(),
          amountOut: path.amountOut.toString(),
          xForY: !!extra.swapXToY,
          quoterType: extra.quoterType as SteammQuoterType,
          oracles: extra.oracles,
          bankX: extra.bankX,
          bankY: extra.bankY,
          bankXStructTag: extra.bankXStructTag,
          bankYStructTag: extra.bankYStructTag,
          lendingMarketX: extra.lendingMarketX,
          lendingMarketY: extra.lendingMarketY,
          poolStructTag: extra.poolStructTag,
          protocolConfig,
        });
      }
      case Protocol.METASTABLE: {
        const extra = path.extra as OracleExtra;
        return new MetastableSwap({
          network: this.network,
          pool: new ObjectId(path.poolId),
          input: new Coin(path.tokenIn),
          output: new Coin(path.tokenOut),
          amountIn: path.amountIn.toString(),
          amountOut: path.amountOut.toString(),
          oracles: extra.oracles,
          protocolConfig,
        });
      }
      case Protocol.MAGMA_FINANCE: {
        const extra = path.extra as UniswapV3Extra;
        const [minSqrtPriceX64HasLiquidity, maxSqrtPriceX64HasLiquidity] = [
          new BN(
            extra.minSqrtPriceHasLiquidity?.toString() ||
              ClmmTickMath.MIN_SQRT_RATIO
          ),
          new BN(
            extra.maxSqrtPriceHasLiquidity?.toString() ||
              ClmmTickMath.MAX_SQRT_RATIO
          ),
        ];
        return new MagmaFinanceSwap({
          network: this.network,
          pool: new ObjectId(path.poolId),
          input: new Coin(path.tokenIn),
          output: new Coin(path.tokenOut),
          amountIn: path.amountIn.toString(),
          amountOut: path.amountOut.toString(),
          xForY: !!extra.swapXToY,
          sqrtPriceX64Limit: extra.nextStateSqrtRatioX64?.toString() || '0',
          maxSqrtPriceX64HasLiquidity: minBn(
            ClmmTickMath.MAX_SQRT_RATIO.sub(ONE),
            maxSqrtPriceX64HasLiquidity
          ),
          minSqrtPriceX64HasLiquidity: maxBn(
            ClmmTickMath.MIN_SQRT_RATIO.add(ONE),
            minSqrtPriceX64HasLiquidity
          ),
          protocolConfig,
        });
      }
      case Protocol.MOMENTUM_FINANCE: {
        const extra = path.extra as UniswapV3Extra;
        const [minSqrtPriceX64HasLiquidity, maxSqrtPriceX64HasLiquidity] = [
          new BN(
            extra.minSqrtPriceHasLiquidity?.toString() ||
              ClmmTickMath.MIN_SQRT_RATIO
          ),
          new BN(
            extra.maxSqrtPriceHasLiquidity?.toString() ||
              ClmmTickMath.MAX_SQRT_RATIO
          ),
        ];
        return new MomentumFinanceSwap({
          network: this.network,
          pool: new ObjectId(path.poolId),
          input: new Coin(path.tokenIn),
          output: new Coin(path.tokenOut),
          amountIn: path.amountIn.toString(),
          amountOut: path.amountOut.toString(),
          xForY: !!extra.swapXToY,
          sqrtPriceX64Limit: extra.nextStateSqrtRatioX64?.toString() || '0',
          maxSqrtPriceX64HasLiquidity: minBn(
            ClmmTickMath.MAX_SQRT_RATIO.sub(ONE),
            maxSqrtPriceX64HasLiquidity
          ),
          minSqrtPriceX64HasLiquidity: maxBn(
            ClmmTickMath.MIN_SQRT_RATIO.add(ONE),
            minSqrtPriceX64HasLiquidity
          ),
          protocolConfig,
        });
      }
      case Protocol.FULL_SAIL: {
        const extra = path.extra as UniswapV3Extra;
        const [minSqrtPriceX64HasLiquidity, maxSqrtPriceX64HasLiquidity] = [
          new BN(
            extra.minSqrtPriceHasLiquidity?.toString() ||
              ClmmTickMath.MIN_SQRT_RATIO
          ),
          new BN(
            extra.maxSqrtPriceHasLiquidity?.toString() ||
              ClmmTickMath.MAX_SQRT_RATIO
          ),
        ];
        return new FullSailSwap({
          network: this.network,
          pool: new ObjectId(path.poolId),
          input: new Coin(path.tokenIn),
          output: new Coin(path.tokenOut),
          amountIn: path.amountIn.toString(),
          amountOut: path.amountOut.toString(),
          xForY: !!extra.swapXToY,
          sqrtPriceX64Limit: extra.nextStateSqrtRatioX64?.toString() || '0',
          maxSqrtPriceX64HasLiquidity: minBn(
            ClmmTickMath.MAX_SQRT_RATIO.sub(ONE),
            maxSqrtPriceX64HasLiquidity
          ),
          minSqrtPriceX64HasLiquidity: maxBn(
            ClmmTickMath.MIN_SQRT_RATIO.add(ONE),
            minSqrtPriceX64HasLiquidity
          ),
          protocolConfig,
        });
      }
      case Protocol.SEVENK_V1: {
        const extra = path.extra as SevenKV1DexExtra;
        return new SevenKV1DexSwap({
          network: this.network,
          pool: new ObjectId(path.poolId),
          input: new Coin(path.tokenIn),
          output: new Coin(path.tokenOut),
          amountIn: path.amountIn.toString(),
          amountOut: path.amountOut.toString(),
          xForY: !!extra.swapXToY,
          oracles: extra.oracles,
          poolStructTag: extra.poolStructTag,
          protocolConfig,
        });
      }
      case Protocol.IPX_TIDE: {
        const extra = path.extra as OracleExtra;
        return new IpxTideSwap({
          network: this.network,
          pool: new ObjectId(path.poolId),
          input: new Coin(path.tokenIn),
          output: new Coin(path.tokenOut),
          amountIn: path.amountIn.toString(),
          amountOut: path.amountOut.toString(),
          oracles: extra.oracles,
          protocolConfig,
        });
      }
      case Protocol.TRADEPORT: {
        const extra = path.extra as FlowxV3Extra;
        const [minSqrtPriceX64HasLiquidity, maxSqrtPriceX64HasLiquidity] = [
          new BN(
            extra.minSqrtPriceHasLiquidity?.toString() ||
              ClmmTickMath.MIN_SQRT_RATIO
          ),
          new BN(
            extra.maxSqrtPriceHasLiquidity?.toString() ||
              ClmmTickMath.MAX_SQRT_RATIO
          ),
        ];
        return new TradeportSwap({
          network: this.network,
          pool: new ObjectId(path.poolId),
          input: new Coin(path.tokenIn),
          output: new Coin(path.tokenOut),
          amountIn: path.amountIn.toString(),
          amountOut: path.amountOut.toString(),
          xForY: !!extra.swapXToY,
          poolFee: extra.fee || '0',
          sqrtPriceX64Limit: extra.nextStateSqrtRatioX64?.toString() || '0',
          maxSqrtPriceX64HasLiquidity: minBn(
            ClmmTickMath.MAX_SQRT_RATIO.sub(ONE),
            maxSqrtPriceX64HasLiquidity
          ),
          minSqrtPriceX64HasLiquidity: maxBn(
            ClmmTickMath.MIN_SQRT_RATIO.add(ONE),
            minSqrtPriceX64HasLiquidity
          ),
          protocolConfig,
        });
      }
      case Protocol.DIPCOIN: {
        return new DipCoinDexSwap({
          network: this.network,
          pool: new ObjectId(path.poolId),
          input: new Coin(path.tokenIn),
          output: new Coin(path.tokenOut),
          amountIn: path.amountIn.toString(),
          amountOut: path.amountOut.toString(),
          xForY: !!path.extra.swapXToY,
          protocolConfig,
        });
      }
      case Protocol.FERRA_DLMM: {
        return new FerraDlmmSwap({
          network: this.network,
          pool: new ObjectId(path.poolId),
          input: new Coin(path.tokenIn),
          output: new Coin(path.tokenOut),
          amountIn: path.amountIn.toString(),
          amountOut: path.amountOut.toString(),
          xForY: !!path.extra.swapXToY,
          protocolConfig,
        });
      }
      case Protocol.FERRA_CLMM: {
        const extra = path.extra as FlowxV3Extra;
        const [minSqrtPriceX64HasLiquidity, maxSqrtPriceX64HasLiquidity] = [
          new BN(
            extra.minSqrtPriceHasLiquidity?.toString() ||
              ClmmTickMath.MIN_SQRT_RATIO
          ),
          new BN(
            extra.maxSqrtPriceHasLiquidity?.toString() ||
              ClmmTickMath.MAX_SQRT_RATIO
          ),
        ];
        return new FerraClmmSwap({
          network: this.network,
          pool: new ObjectId(path.poolId),
          input: new Coin(path.tokenIn),
          output: new Coin(path.tokenOut),
          amountIn: path.amountIn.toString(),
          amountOut: path.amountOut.toString(),
          xForY: !!extra.swapXToY,
          sqrtPriceX64Limit: extra.nextStateSqrtRatioX64?.toString() || '0',
          maxSqrtPriceX64HasLiquidity: minBn(
            ClmmTickMath.MAX_SQRT_RATIO.sub(ONE),
            maxSqrtPriceX64HasLiquidity
          ),
          minSqrtPriceX64HasLiquidity: maxBn(
            ClmmTickMath.MIN_SQRT_RATIO.add(ONE),
            minSqrtPriceX64HasLiquidity
          ),
          protocolConfig,
        });
      }
      case Protocol.MAGMA_ALMM: {
        return new MagmaAlmmSwap({
          network: this.network,
          pool: new ObjectId(path.poolId),
          input: new Coin(path.tokenIn),
          output: new Coin(path.tokenOut),
          amountIn: path.amountIn.toString(),
          amountOut: path.amountOut.toString(),
          xForY: path.extra.swapXToY,
          protocolConfig,
        });
      }
      case Protocol.SUI_REWARDS:
        return new SuiRewardsMeSwap({
          network: this.network,
          pool: new ObjectId(path.poolId),
          input: new Coin(path.tokenIn),
          output: new Coin(path.tokenOut),
          amountIn: path.amountIn.toString(),
          amountOut: path.amountOut.toString(),
          xForY: !!path.extra.swapXToY,
          protocolConfig,
        });
      case Protocol.CETUS_DLMM: {
        return new CetusDlmmSwap({
          network: this.network,
          pool: new ObjectId(path.poolId),
          input: new Coin(path.tokenIn),
          output: new Coin(path.tokenOut),
          amountIn: path.amountIn.toString(),
          amountOut: path.amountOut.toString(),
          xForY: path.extra.swapXToY,
          protocolConfig,
        });
      }
      case Protocol.BOLT: {
        const extra = path.extra as OracleExtra;
        return new BoltSwap({
          network: this.network,
          pool: new ObjectId(path.poolId),
          input: new Coin(path.tokenIn),
          output: new Coin(path.tokenOut),
          amountIn: path.amountIn.toString(),
          amountOut: path.amountOut.toString(),
          xForY: path.extra.swapXToY,
          oracles: extra.oracles,
          protocolConfig,
        });
      }
      case Protocol.MAGMA_PROP_AMM: {
        return new MagmaPropSwap({
          network: this.network,
          pool: new ObjectId(path.poolId),
          input: new Coin(path.tokenIn),
          output: new Coin(path.tokenOut),
          amountIn: path.amountIn.toString(),
          amountOut: path.amountOut.toString(),
          xForY: path.extra.swapXToY,
          protocolConfig,
        });
      }
      default:
        throw new Error(`${path.source} protocol not supported yet`);
    }
  }

  public fromRawQuote(
    rawQuote: AggregatorQuoterResult
  ): GetRoutesResult<Coin, Coin> & { rawQuote?: AggregatorQuoterResult } {
    const priceImpact = new BigNumber(rawQuote.priceImpact)
      .multipliedBy(BPS.toString())
      .div(100)
      .toFixed(0);

    return {
      rawQuote: rawQuote,
      coinIn: new Coin(rawQuote.tokenIn),
      coinOut: new Coin(rawQuote.tokenOut),
      amountIn: rawQuote.amountIn,
      amountOut: rawQuote.amountOut,
      priceImpact: new Percent(priceImpact, BPS),
      routes: rawQuote.paths.map(
        (paths) =>
          new Route(
            this.network,
            paths.map((path) =>
              this.buildPath(
                path,
                rawQuote.protocolConfig[path.source.toLowerCase()]
              )
            )
          )
      ),
    };
  }

  async getRoutes(
    params: SingleQuoteQueryParams
  ): Promise<
    GetRoutesResult<Coin, Coin> & { rawQuote?: AggregatorQuoterResult }
  > {
    const coinIn = new Coin(params.tokenIn);
    const coinOut = new Token(params.tokenOut);
    const sources = params.includeSources || Object.values(Protocol);
    const excludeSources = params.excludeSources ?? DEFAULT_EXCLUDED_SOURCES;
    const queryParams: any = {
      apiKey: this.apiKey,
      tokenIn: coinIn.coinType,
      tokenOut: coinOut.coinType,
      amountIn: params.amountIn,
      includeSources: sources.join(','),
      excludeSources: excludeSources.join(','),
      excludePools: params.excludePools
        ?.map((pool) => normalizeSuiObjectId(pool))
        .join(','),
      maxHops: params.maxHops ?? 0,
      splitDistributionPercent: params.splitDistributionPercent ?? 0,
    };

    if (
      params.commission &&
      (params.commission.coin.equals(coinIn) ||
        params.commission.coin.equals(coinOut))
    ) {
      queryParams['feeToken'] = params.commission.coin.coinType;
      if (params.commission.type === CommissionType.PERCENTAGE) {
        queryParams['feeInBps'] = new BN(params.commission.value)
          .mul(new BN(AGGREGATOR_BPS))
          .div(BPS)
          .toString();
      } else {
        queryParams['feeAmount'] = params.commission.value.toString();
      }
    }

    const resp = await fetch(
      `${CONFIGS[this.network].quoter.singleQuoteURI}?` +
        new URLSearchParams(removeEmptyFields(queryParams)).toString(),
      {
        method: 'GET',
        signal: AbortSignal.timeout(
          CONFIGS[this.network].quoter.requestTimeout
        ),
        keepalive: true,
      }
    );
    const rawResp = await resp.text();
    invariant(resp.ok, rawResp);

    try {
      const quoteResponse: AggregatorQuoterResponse = JsonBigInt.parse(rawResp);
      invariant(quoteResponse.code === 0, quoteResponse.message);
      return this.fromRawQuote(quoteResponse.data);
    } catch (error: any) {
      throw new Error(`Get quote failed due to error ${error.message}`);
    }
  }

  async batchQuote(
    params: BatchQuoteQueryParams
  ): Promise<GetRoutesResult<Coin, Coin>> {
    invariant(params.amountIns.length > 0, 'AMOUNT_INS');
    invariant(
      params.amountIns.length === params.amountExpectedOuts.length,
      'LENGTH_MISMATCH'
    );

    const coinIn = new Coin(params.tokenIn);
    const coinOut = new Token(params.tokenOut);
    const reqBody: any = {
      tokenIn: coinIn.coinType,
      tokenOut: coinOut.coinType,
      amountIns: params.amountIns,
      amountExpectedOuts: params.amountExpectedOuts,
      includeSources: params.includeSources?.join(','),
      excludeSources: params.excludeSources?.join(','),
    };

    const resp = await fetch(
      this.withApiKey(CONFIGS[this.network].quoter.batchQuoteURI),
      {
        method: 'POST',
        signal: AbortSignal.timeout(
          CONFIGS[this.network].quoter.requestTimeout
        ),
        body: JSON.stringify(removeEmptyFields(reqBody)),
        headers: {
          'Content-Type': 'application/json',
        },
      }
    );

    const batchQuoteResponse: AggregatorQuoterResponse = JsonBigInt.parse(
      await resp.text()
    );
    invariant(batchQuoteResponse.code === 0, batchQuoteResponse.message);

    const priceImpact = new BigNumber(batchQuoteResponse.data.priceImpact)
      .multipliedBy(BPS.toString())
      .div(100)
      .toFixed(0);

    return {
      coinIn,
      coinOut,
      amountIn: batchQuoteResponse.data.amountIn,
      amountOut: batchQuoteResponse.data.amountOut,
      priceImpact: new Percent(priceImpact, BPS),
      routes: batchQuoteResponse.data.paths.map(
        (paths) =>
          new Route(
            this.network,
            paths.map((path) =>
              this.buildPath(
                path,
                batchQuoteResponse.data.protocolConfig[
                  path.source.toLowerCase()
                ]
              )
            )
          )
      ),
    };
  }

  async getMultipleRoutes(
    params: SingleQuoteQueryParams[],
    externalSignal?: AbortSignal
  ): Promise<GetRoutesResult<Coin, Coin>[]> {
    invariant(params.length > 0, 'PARAMS_EMPTY');
    invariant(
      params.every(
        (p) =>
          p.tokenIn &&
          p.tokenOut &&
          p.amountIn &&
          p.includeSources &&
          p.includeSources.length > 0
      ),
      'INVALID_PARAMS'
    );

    const requestBody = params.map((p) => {
      const coinIn = new Coin(p.tokenIn);
      const coinOut = new Token(p.tokenOut);
      const r: any = {
        tokenIn: normalizeStructTag(p.tokenIn),
        tokenOut: normalizeStructTag(p.tokenOut),
        amountIn: p.amountIn,
        includeSources: p.includeSources?.join(',') || '',
        excludeSources: p.excludeSources?.join(',') || '',
        excludePools:
          p.excludePools?.map((pool) => normalizeSuiObjectId(pool)).join(',') ||
          '',
        maxHops: p.maxHops ?? 0,
        splitDistributionPercent: p.splitDistributionPercent ?? 0,
      };

      if (
        p.commission &&
        (p.commission.coin.equals(coinIn) || p.commission.coin.equals(coinOut))
      ) {
        r['feeToken'] = p.commission.coin.coinType;
        if (p.commission.type === CommissionType.PERCENTAGE) {
          r['feeInBps'] = new BN(p.commission.value)
            .mul(new BN(AGGREGATOR_BPS))
            .div(BPS)
            .toNumber();
        } else {
          r['feeAmount'] = p.commission.value.toString();
        }
      }

      return r;
    });

    const resp = await fetch(
      this.withApiKey(CONFIGS[this.network].quoter.multipleQuotesURI),
      {
        method: 'POST',
        signal:
          externalSignal ??
          AbortSignal.timeout(CONFIGS[this.network].quoter.requestTimeout),
        body: JSON.stringify(requestBody),
        headers: {
          'Content-Type': 'application/json',
        },
      }
    );

    const rawResp = JsonBigInt.parse(await resp.text());
    invariant(rawResp.code === 0, rawResp.message);
    return rawResp.data.response.map((data: AggregatorQuoterResult) => {
      data.protocolConfig = rawResp.data.protocolConfig;
      return this.fromRawQuote(data);
    });
  }
}
