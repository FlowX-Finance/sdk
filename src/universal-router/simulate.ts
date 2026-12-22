/**
 * Swap dry-run + MEV-protection helpers shared by the web app and widget.
 */
import type { SuiGrpcClient } from '@mysten/sui/grpc';
import type { Transaction } from '@mysten/sui/transactions';
import { normalizeStructTag } from '@mysten/sui/utils';

import { NETWORK } from '../core';
import { CONFIGS, MODULE_UNIVERSAL_ROUTER } from './constants';

export const getSwapEventType = (network: NETWORK = 'mainnet'): string =>
  `${CONFIGS[network].packageIdOld}::${MODULE_UNIVERSAL_ROUTER}::Swap`;

export const getPartnerCommissionEventType = (network: NETWORK = 'mainnet'): string =>
  CONFIGS[network].partnerCommissionCollectEvent;

export interface SwapEventLike {
  eventType: string;
  json?: Record<string, unknown> | null;
}

export interface SwapSimulationSummary {
  /** sum of `amount_out` over universal_router::Swap events (one per route) */
  amountOut: string;
  /** per-route amounts */
  pathsAmountOut: string[];
  /** partner commission collected in `coinOutType` */
  commissionOut: string;
  /** amountOut - commissionOut (never negative) */
  netAmountOut: string;
}

/** Aggregate swap output from simulated / executed events (legacy dry-run logic). */
export function summarizeSwapEvents(
  events: readonly SwapEventLike[],
  options: { network?: NETWORK; coinOutType?: string } = {}
): SwapSimulationSummary {
  const network = options.network ?? 'mainnet';
  const swapType = normalizeStructTag(getSwapEventType(network));
  const commissionType = normalizeStructTag(getPartnerCommissionEventType(network));
  const coinOut = options.coinOutType ? normalizeStructTag(options.coinOutType) : undefined;
  const paths: string[] = [];
  let commission = 0n;
  for (const ev of events) {
    const type = normalizeStructTag(ev.eventType);
    const json = (ev.json ?? {}) as Record<string, any>;
    if (type === swapType) {
      paths.push(String(json['amount_out'] ?? '0'));
    } else if (type === commissionType && coinOut) {
      const ct = json['coin_type'];
      const name = typeof ct === 'string' ? ct : ct?.name;
      if (name && normalizeStructTag(name) === coinOut) commission += BigInt(json['amount'] ?? 0);
    }
  }
  const amountOut = paths.reduce((acc, v) => acc + BigInt(v), 0n);
  const net = amountOut - commission;
  return {
    amountOut: amountOut.toString(),
    pathsAmountOut: paths,
    commissionOut: commission.toString(),
    netAmountOut: (net > 0n ? net : 0n).toString(),
  };
}

export interface SimulateSwapResult extends SwapSimulationSummary {
  success: boolean;
  error?: string;
  /** computation + storage - rebate, in MIST (can be negative) */
  gasFeeMist: string;
}

/**
 * Dry-run a swap transaction (checks disabled, like devInspect) and summarize it.
 * Build the tx with `slippage(SLIPPAGE_BPS)` for the probe, then rebuild with
 * the user slippage and the simulated `amountOut`.
 */
export async function simulateSwap(
  client: SuiGrpcClient,
  transaction: Transaction,
  options: { sender: string; network?: NETWORK; coinOutType?: string }
): Promise<SimulateSwapResult> {
  transaction.setSenderIfNotSet(options.sender);
  const sim = await client.simulateTransaction({
    transaction,
    checksEnabled: false,
    include: { effects: true, events: true },
  });
  const executed = sim.$kind === 'Transaction' ? sim.Transaction : sim.FailedTransaction;
  const gas = executed.effects?.gasUsed;
  const gasFeeMist = gas
    ? (
        BigInt(gas.computationCost) +
        BigInt(gas.storageCost) -
        BigInt(gas.storageRebate)
      ).toString()
    : '0';
  const summary = summarizeSwapEvents(executed.events ?? [], options);
  return {
    ...summary,
    success: sim.$kind === 'Transaction' && executed.status.success,
    error: executed.status.error?.message ?? undefined,
    gasFeeMist,
  };
}

/* ---------------------------------- Shio --------------------------------- */

export const SHIO_RPC_URL = 'https://rpc.getshio.com';

/**
 * Notify Shio (MEV auction, SIP-19 soft bundle) about a signed tx before
 * executing it. Mirrors `shio-sdk.executeAuction`: resolves after
 * `maxDelayMs` regardless of the response (or 300 ms after a response);
 * never rejects (best-effort), returns whether Shio acknowledged.
 *
 * @param txBytesBase64 base64 TransactionData bytes (as signed)
 * @param signatures base64 signature(s)
 */
export async function executeShioAuction(
  txBytesBase64: string,
  signatures: string | string[],
  options: { maxDelayMs?: number; auctionDelayMs?: number; url?: string; fetch?: typeof fetch } = {}
): Promise<boolean> {
  const maxDelay = options.maxDelayMs ?? 500;
  const auctionDelay = options.auctionDelayMs ?? 300;
  const doFetch = options.fetch ?? fetch;
  const controller = new AbortController();
  const timer = new Promise<boolean>((resolve) =>
    setTimeout(() => {
      controller.abort();
      resolve(false);
    }, maxDelay)
  );
  const request = doFetch(options.url ?? SHIO_RPC_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      method: 'shio_executeAuction',
      params: [txBytesBase64, signatures],
      id: 1,
    }),
    signal: controller.signal,
  })
    .then(async (res) => {
      const ok = res.ok;
      await new Promise((r) => setTimeout(r, auctionDelay));
      return ok;
    })
    .catch(() => false);
  return Promise.race([request, timer]);
}
