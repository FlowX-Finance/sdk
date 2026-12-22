import { TtlCache } from './utils/internal';

/** In-memory cache shared by SDK readers (node-cache compatible subset). */
export const sdkCache = new TtlCache(100);
