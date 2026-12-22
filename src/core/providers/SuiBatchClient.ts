import { SuiGrpcClient } from '@mysten/sui/grpc';
import type { SuiClientTypes } from '@mysten/sui/client';
import { normalizeSuiObjectId } from '@mysten/sui/utils';
import { chunk } from '../utils/internal';
import { pLimit } from '../utils/internal';
import { DEFAULT_CONCURRENCY, MAX_OBJECTS_PER_QUERY } from '../constants';

const limit = pLimit(DEFAULT_CONCURRENCY);
type SuiBatchClientOptions = {
  scheduleTimeMs: number;
  network: 'mainnet' | 'testnet' | 'devnet' | 'localnet';
  baseUrl: string;
};

export class SuiBatchClient extends SuiGrpcClient {
  #queue: Array<{
    request: string;
    resolve:
      | ((value: any) => void)
      | null;
    reject: ((reason?: any) => void) | null;
  }> | null = [];
  #pendingAggregator: ReturnType<typeof setTimeout> | null = null;
  scheduleTimeMs: number;

  constructor(options: SuiBatchClientOptions) {
    super({
      network: options.network,
      baseUrl: options.baseUrl
    });
    this.scheduleTimeMs = options.scheduleTimeMs;
  }

  override async getObject<Include extends SuiClientTypes.ObjectInclude>(input: SuiClientTypes.GetObjectOptions<Include>): Promise<SuiClientTypes.GetObjectResponse<Include>> {
    if (this.#queue == null) {
      this.#queue = [];
    }

    const inflightRequest: {
      request: string;
      resolve:
        | ((value: any) => void)
        | null;
      reject: ((reason?: any) => void) | null;
    } = {
      request: normalizeSuiObjectId(input.objectId),
      resolve: null,
      reject: null,
    };
    const promise = new Promise<any>((resolve, reject) => {
      inflightRequest.resolve = resolve;
      inflightRequest.reject = reject;
    });
    this.#queue.push(inflightRequest);

    if (!this.#pendingAggregator) {
      // Schedule batch for next event loop + short duration
      this.#pendingAggregator = setTimeout(async () => {
        // Get the current batch and clear it, so new requests
        // go into the next batch
        const batches = chunk(this.#queue?.slice() ?? [], MAX_OBJECTS_PER_QUERY);
        this.#queue = null;
        this.#pendingAggregator = null;

        await Promise.all(
          batches.map((batch) =>
            limit(async () => {
              const mappingRequestToResult: Record<string, number> = {};
              const uniqueRequests = new Set<string>();

              batch.forEach((inflight) => {
                if (!uniqueRequests.has(inflight.request)) {
                  uniqueRequests.add(inflight.request);
                  mappingRequestToResult[inflight.request] =
                    uniqueRequests.size - 1;
                }
              });

              const { objects } = await this.core.getObjects({
                objectIds:  [...uniqueRequests],
                include: {
                  json: true,
                }
              });

              // For each result, feed it to the correct Promise, depending
              // on whether it was a success or error
              batch.forEach((inflight) => {
                const result = objects[mappingRequestToResult[inflight.request]];
                if (result instanceof Error) {
                  inflight.reject?.(result);
                } else {
                  inflight.resolve?.({ object: result });
                }
              });
            })
          )
        );
      }, this.scheduleTimeMs);
    }

    return promise;
  }
}
