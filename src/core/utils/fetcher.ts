import { chunk } from './internal';
import { pLimit } from './internal';
import invariant from 'tiny-invariant';

import { DEFAULT_CONCURRENCY, MAX_OBJECTS_PER_QUERY } from '../constants';
import { sdkCache } from '../cache';
import { Coin } from '../entities';
import { SuiClientAdapter } from '../entities/SuiClientAdapter';
import { SuiGrpcClient } from '@mysten/sui/grpc';
import { IncludeOptions } from '../types/IncludeOption';

export const getAllOwnedObjects = async (
  { owner, objectType }: { owner: string; objectType: string },
  client: SuiGrpcClient
) => {
  let cursor: string | undefined,
    hasNextPage = false;
  const results: any[] = [];
  const adapter = new SuiClientAdapter(client);
  do {
    const reps = await adapter.getOwnedObjects({
      owner,
      type: objectType,
      cursor,
      options: {
        showContent: true,
      },
    });

    cursor = reps.nextCursor ?? undefined;
    hasNextPage = reps.hasNextPage;
    results.push(...reps.data.map((it) => it.data!));
  } while (hasNextPage);

  return results;
};

export const getAllDynamicFields = async (
  parentId: string,
  client: SuiGrpcClient
) => {
  let cursor: string | undefined,
    hasNextPage = false;
  const results: any[] = [];
  const adapter = new SuiClientAdapter(client);
  do {
    const reps = await adapter.getDynamicFields({
      parentId,
      cursor,
    });

    cursor = reps.nextCursor ?? undefined;
    hasNextPage = reps.hasNextPage;
    results.push(...reps.data);
  } while (hasNextPage);

  return results;
};

const limit = pLimit(DEFAULT_CONCURRENCY);
export const multiGetObjects = async (
  client: SuiGrpcClient,
  objectIds: string[],
  options?: IncludeOptions
) => {
  const batches = chunk(objectIds, MAX_OBJECTS_PER_QUERY);
  const adapter = new SuiClientAdapter(client);
  const results = await Promise.all(
    batches.map((batch) =>
      limit(() =>
        adapter.multiGetObjects({
          ids: batch,
          options: options ?? {
            showContent: true,
          },
        })
      )
    )
  );

  return results
    .flat()
    .filter((item) => !!item.data)
    .map((item) => item.data!);
};

// export const queryAllEvents = async (
//   query: SuiEventFilter,
//   client: SuiClient
// ) => {
//   let result: SuiEvent[] = [];
//   let hasNextPage = true;
//   let nextCursor;

//   do {
//     const res: PaginatedEvents = await client.queryEvents({
//       query,
//       cursor: nextCursor,
//     });
//     if (res.data) {
//       result = [...result, ...res.data];
//       hasNextPage = res.hasNextPage;
//       nextCursor = res.nextCursor;
//     } else {
//       hasNextPage = false;
//     }
//   } while (hasNextPage);

//   return result;
// };

export const fetchCoin =
  (coinType: string) =>
  async (client: SuiGrpcClient): Promise<Coin> => {
    const cached = sdkCache.get<Coin>(coinType);
    if (cached) {
      return cached;
    }
    const adapter = new SuiClientAdapter(client);
    const metadata = await adapter.getCoinMetadata({
      coinType: coinType,
    });
    invariant(metadata, 'coin not found');

    const token = new Coin(
      coinType,
      metadata.decimals,
      metadata.symbol,
      metadata.name
    );
    sdkCache.set(coinType, token, 0);

    return token;
  };
