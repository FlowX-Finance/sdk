import type { SuiGrpcClient } from '@mysten/sui/grpc';
import type { Transaction } from '@mysten/sui/transactions';
import { ADDRESS_ZERO } from '../constants';

/**
 * Read-only "devInspect": simulate `tx` (checks disabled) and return the BCS
 * return values of every command. Throws if the simulated tx aborts.
 */
export async function simulateReturnValues(
  client: SuiGrpcClient,
  tx: Transaction,
  sender: string = ADDRESS_ZERO
): Promise<Uint8Array[][]> {
  tx.setSenderIfNotSet(sender);
  const sim = await client.simulateTransaction({
    transaction: tx,
    checksEnabled: false,
    include: { commandResults: true },
  });
  if (sim.$kind !== 'Transaction') {
    throw new Error(
      `simulation failed: ${sim.FailedTransaction.status.error?.message ?? 'unknown error'}`
    );
  }
  return (sim.commandResults ?? []).map((r) => r.returnValues.map((v) => v.bcs));
}

/**
 * True when a simulation failed because a dynamic field (e.g. a per-user
 * table entry) does not exist — `query_*` functions abort this way for
 * addresses that never interacted, which callers treat as "no results".
 */
export const isMissingDynamicFieldAbort = (e: unknown): boolean =>
  /dynamic_field::borrow_child_object|EFieldDoesNotExist/.test(String((e as Error)?.message ?? e));
