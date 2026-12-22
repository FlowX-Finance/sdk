import invariant from 'tiny-invariant';
import { DEADLINE_TIME_SECONDS } from '../constants';

export const getDeadlineAtTimestampMs = (
  ttlSeconds: number = DEADLINE_TIME_SECONDS
): number => {
  const now = Date.now();

  return now + ttlSeconds * 1000;
};

/** Upper bound for a "sane" deadline: one year ahead. */
export const MAX_DEADLINE_AHEAD_MS = 365 * 24 * 60 * 60 * 1000;

/**
 * Resolve a tx deadline (ms timestamp). `undefined` -> now + DEADLINE_TIME_SECONDS.
 * Rejects past values, non-integers, and absurd values such as
 * `Number.MAX_SAFE_INTEGER` (which disabled deadline protection in 2.x).
 */
export const resolveDeadline = (deadline?: number, now = Date.now()): number => {
  if (deadline === undefined || deadline === null) {
    return now + DEADLINE_TIME_SECONDS * 1000;
  }
  invariant(
    Number.isSafeInteger(deadline) &&
      deadline > now &&
      deadline <= now + MAX_DEADLINE_AHEAD_MS,
    'INVALID_DEADLINE'
  );
  return deadline;
};
