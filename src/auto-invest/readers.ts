/**
 * On-chain readers for FlowX DCA (auto-invest): `plan_query::query_plans`
 * and `auto_invest::get_account_balance` via simulate.
 */
import { bcs } from '@mysten/sui/bcs';
import type { SuiGrpcClient } from '@mysten/sui/grpc';
import { Transaction } from '@mysten/sui/transactions';
import { normalizeStructTag, normalizeSuiAddress } from '@mysten/sui/utils';

import { NETWORK } from '../core';
import { isMissingDynamicFieldAbort, simulateReturnValues } from '../core/utils/simulate';
import {
  FLOAT_SCALING,
  MAPPING_INVESTMENT_OBJECT_ID,
  MAPPING_PACKAGE_ID,
  MODULE_AUTO_INVEST,
  MODULE_PLAN_QUERY,
} from './constants';
import { PlanStatus } from './plan/types';
import { QueryResultBCS } from './types';

export interface DcaPlanState {
  planId: string;
  owner: string;
  receiver: string;
  /** coin spent each execution */
  sourceAsset: string;
  /** coin bought */
  targetAsset: string;
  /** raw source amount per execution */
  subscriptionAmount: string;
  /** ms between executions */
  subscriptionInterval: number;
  nextExecutionTime: number;
  firstExecutionTime: number;
  executionCount: number;
  /** 0 = unlimited */
  executionLimit: number;
  /** raw on-chain average price (scaled by FLOAT_SCALING = 1e9; target per source in raw units) */
  averagePriceRaw: string;
  /** averagePriceRaw / 1e9 (raw-unit ratio, not decimal-adjusted) */
  averagePrice: string;
  totalPurchasedAmount: string;
  creationTime: number;
  paused: boolean;
  status: PlanStatus;
}

export interface DcaPlanPage {
  plans: DcaPlanState[];
  nextCursor: string | null;
  hasNextPage: boolean;
  total: number;
}

const dcaConfig = (network: NETWORK) => ({
  packageId: MAPPING_PACKAGE_ID[network],
  investmentObjectId: MAPPING_INVESTMENT_OBJECT_ID[network],
});

const divFloat = (raw: string): string => {
  const v = BigInt(raw);
  const s = BigInt(FLOAT_SCALING);
  const int = v / s;
  const frac = (v % s).toString().padStart(9, '0').replace(/0+$/, '');
  return frac ? `${int}.${frac}` : int.toString();
};

/** One page of a user's active (ongoing or paused) DCA plans. */
export async function getDcaPlans(
  client: SuiGrpcClient,
  owner: string,
  options: { network?: NETWORK; cursor?: string | null; limit?: number; desc?: boolean } = {}
): Promise<DcaPlanPage> {
  const cfg = dcaConfig(options.network ?? 'mainnet');
  const tx = new Transaction();
  const opt = (type: 'u64' | 'bool', value?: string | boolean | null) =>
    tx.moveCall({
      target: `0x1::option::${value === undefined || value === null ? 'none' : 'some'}`,
      typeArguments: [type],
      arguments:
        value === undefined || value === null
          ? []
          : [type === 'bool' ? tx.pure.bool(value as boolean) : tx.pure.u64(value as string)],
    });
  const cursor = opt('u64', options.cursor ?? null);
  const limit = opt('u64', String(options.limit ?? 100));
  const desc = opt('bool', options.desc ?? false);
  tx.moveCall({
    target: `${cfg.packageId}::${MODULE_PLAN_QUERY}::query_plans`,
    arguments: [tx.object(cfg.investmentObjectId), tx.pure.address(owner), cursor, limit, desc],
  });
  let results: Uint8Array[][];
  try {
    results = await simulateReturnValues(client, tx);
  } catch (e) {
    // owner never placed anything -> the per-owner index does not exist
    if (isMissingDynamicFieldAbort(e)) return { plans: [], nextCursor: null, hasNextPage: false, total: 0 };
    throw e;
  }
  const last = results[results.length - 1]?.[0];
  if (!last) return { plans: [], nextCursor: null, hasNextPage: false, total: 0 };
  const parsed = QueryResultBCS.parse(last);
  return {
    plans: parsed.plans.map((p) => {
      const interval = Number(p.subscription_interval);
      const count = Number(p.execution_count);
      const next = Number(p.next_execution_time);
      return {
        planId: p.plan_id,
        owner: normalizeSuiAddress(p.owner),
        receiver: normalizeSuiAddress(p.receiver),
        sourceAsset: normalizeStructTag(p.source_asset.name),
        targetAsset: normalizeStructTag(p.target_asset.name),
        subscriptionAmount: p.subscription_amount,
        subscriptionInterval: interval,
        nextExecutionTime: next,
        firstExecutionTime: next - interval * count,
        executionCount: count,
        executionLimit: Number(p.execution_limit),
        averagePriceRaw: p.average_price,
        averagePrice: divFloat(p.average_price),
        totalPurchasedAmount: p.total_purchased_amount,
        creationTime: Number(p.creation_time),
        paused: p.paused,
        status: p.paused ? PlanStatus.PAUSED : PlanStatus.ONGOING,
      };
    }),
    nextCursor: parsed.cursor ?? null,
    hasNextPage: parsed.has_nex_page,
    total: Number(parsed.total),
  };
}

/** Every active plan of `owner` (follows `hasNextPage`). */
export async function getAllDcaPlans(
  client: SuiGrpcClient,
  owner: string,
  options: { network?: NETWORK; pageSize?: number; maxPages?: number } = {}
): Promise<DcaPlanState[]> {
  const out: DcaPlanState[] = [];
  let cursor: string | null = null;
  for (let i = 0; i < (options.maxPages ?? 50); i++) {
    const page = await getDcaPlans(client, owner, {
      network: options.network,
      cursor,
      limit: options.pageSize ?? 100,
    });
    out.push(...page.plans);
    if (!page.hasNextPage || !page.nextCursor || page.nextCursor === cursor) break;
    cursor = page.nextCursor;
  }
  return out;
}

/** Remaining (undeployed) deposit of `account` in coin `coinType` held by the investment object. */
export async function getDcaAccountBalance(
  client: SuiGrpcClient,
  coinType: string,
  account: string,
  options: { network?: NETWORK } = {}
): Promise<string> {
  const cfg = dcaConfig(options.network ?? 'mainnet');
  const tx = new Transaction();
  tx.moveCall({
    target: `${cfg.packageId}::${MODULE_AUTO_INVEST}::get_account_balance`,
    typeArguments: [coinType],
    arguments: [tx.object(cfg.investmentObjectId), tx.pure.address(account)],
  });
  const [[bytes]] = await simulateReturnValues(client, tx);
  return bytes ? bcs.U64.parse(bytes) : '0';
}
