/**
 * Non-colliding re-exports of every module's on-chain configuration.
 * (`CONFIGS` at the package root is the universal-router one, as in 2.x.)
 */
import { CONFIGS as AGGREGATOR_CONFIGS } from './universal-router/constants';
import { CONFIGS as CLMM_CONFIGS } from './clmm/constants';
import { CONFIGS as LIMIT_ORDER_CONFIGS } from './limit-order/constants';
import {
  AMM_BAG_PAIRS_PARENT_ID,
  MAPPING_CONTAINER_OBJECT_ID,
  MAPPING_PACKAGE_ID as AMM_PACKAGE_ID,
} from './amm/constants';
import {
  MAPPING_INVESTMENT_OBJECT_ID,
  MAPPING_PACKAGE_ID as DCA_PACKAGE_ID,
} from './auto-invest/constants';
import type { NETWORK } from './core/constants';

export { AGGREGATOR_CONFIGS, CLMM_CONFIGS, LIMIT_ORDER_CONFIGS };
export {
  FeeAmount,
  TICK_SPACINGS,
  FeeAmount as ClmmFeeAmount,
  TICK_SPACINGS as CLMM_TICK_SPACINGS,
} from './clmm/constants';

export const AMM_CONFIGS: Record<
  NETWORK,
  { packageId: string; containerObjectId: string; pairsParentId: string }
> = {
  mainnet: {
    packageId: AMM_PACKAGE_ID.mainnet,
    containerObjectId: MAPPING_CONTAINER_OBJECT_ID.mainnet,
    pairsParentId: AMM_BAG_PAIRS_PARENT_ID.mainnet,
  },
  testnet: {
    packageId: AMM_PACKAGE_ID.testnet,
    containerObjectId: MAPPING_CONTAINER_OBJECT_ID.testnet,
    pairsParentId: AMM_BAG_PAIRS_PARENT_ID.testnet,
  },
};

export const DCA_CONFIGS: Record<NETWORK, { packageId: string; investmentObjectId: string }> = {
  mainnet: {
    packageId: DCA_PACKAGE_ID.mainnet,
    investmentObjectId: MAPPING_INVESTMENT_OBJECT_ID.mainnet,
  },
  testnet: {
    packageId: DCA_PACKAGE_ID.testnet,
    investmentObjectId: MAPPING_INVESTMENT_OBJECT_ID.testnet,
  },
};
