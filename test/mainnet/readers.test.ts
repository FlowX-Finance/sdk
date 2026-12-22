import { SuiGrpcClient } from '@mysten/sui/grpc';
import { Transaction } from '@mysten/sui/transactions';
import { beforeAll, describe, expect, it } from 'vitest';

import {
  AMM_CONFIGS,
  CLMM_CONFIGS,
  DCA_CONFIGS,
  LIMIT_ORDER_CONFIGS,
  findClmmPools,
  getAllClmmPoolRefs,
  getAllDcaPlans,
  getAllOpenLimitOrders,
  getAmmPair,
  getClmmPendingRewards,
  getClmmPoolState,
  getClmmPoolTicks,
  getDcaAccountBalance,
  getFullnodeUrl,
  getUserAmmLpPositions,
  getUserClmmPositions,
  listAmmPairs,
  sqrtPriceX64ToPriceString,
  simulateReturnValues,
  getAmountsForLiquidity,
  ClmmPoolRef,
} from '../../src';

const SUI = '0x2::sui::SUI';
const USDC = '0xdba34672e30cb065b1f93e3ab55318768fd6fef66c15942c9f7cb846e2f900e7::usdc::USDC';
const GRAPHQL = 'https://graphql.mainnet.sui.io/graphql';

const client = new SuiGrpcClient({ network: 'mainnet', baseUrl: getFullnodeUrl('mainnet') });

async function gql<T = any>(query: string): Promise<T> {
  const res = await fetch(GRAPHQL, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ query }),
  });
  const body: any = await res.json();
  if (body.errors) throw new Error(JSON.stringify(body.errors));
  return body.data;
}

/** owner of some object of `type` (discovered via Sui GraphQL) */
async function findOwnersOf(type: string, n = 5): Promise<string[]> {
  const data = await gql(
    `{ objects(first: ${n}, filter: { type: "${type}" }) { nodes { owner { ... on AddressOwner { address { address } } } } } }`
  );
  return data.objects.nodes.map((x: any) => x.owner?.address?.address).filter(Boolean);
}

/** recent senders of a Move function (for limit order / DCA owners) */
async function findSendersOf(fn: string, n = 10): Promise<string[]> {
  const data = await gql(
    `{ transactions(last: ${n}, filter: { function: "${fn}" }) { nodes { sender { address } } } }`
  );
  return [...new Set<string>(data.transactions.nodes.map((x: any) => x.sender?.address).filter(Boolean))];
}

describe('mainnet configs are live objects', () => {
  it('shared objects exist', async () => {
    const ids = [
      AMM_CONFIGS.mainnet.containerObjectId,
      CLMM_CONFIGS.mainnet.poolRegistryObject,
      CLMM_CONFIGS.mainnet.positionRegistryObject,
      CLMM_CONFIGS.mainnet.versionObject,
      LIMIT_ORDER_CONFIGS.mainnet.orderbookObject,
      DCA_CONFIGS.mainnet.investmentObjectId,
    ];
    const { objects } = await client.getObjects({ objectIds: ids });
    for (const o of objects) expect(o).not.toBeInstanceOf(Error);
  });
});

describe('AMM v2 readers', () => {
  it('lists pairs and reads SUI/USDC-ish pair reserves', async () => {
    const page = await listAmmPairs(client, { limit: 50 });
    expect(page.pairs.length).toBeGreaterThan(0);
    const p = page.pairs[0];
    expect(p.lpCoinType).toContain('::pair::LP<');
    expect(BigInt(p.lpSupply)).toBeGreaterThanOrEqual(0n);

    const pair = await getAmmPair(client, p.coinTypeY, p.coinTypeX); // reversed order on purpose
    expect(pair).not.toBeNull();
    expect(pair!.pairId).toBe(p.pairId);
    expect(pair!.coinTypeX).toBe(p.coinTypeX);
    expect(pair!.feeRateBps).toBeGreaterThan(0);

    const missing = await getAmmPair(client, SUI, '0x1::string::String');
    expect(missing).toBeNull();
  });

  it('reads a real large pair (SUI/USDC-wormhole or first non-empty)', async () => {
    const pair = await getAmmPair(
      client,
      SUI,
      '0x5d4b302506645c37ff133b98c4b50a5ae14841659738d6d733d59d0d217a93bf::coin::COIN'
    );
    expect(pair).not.toBeNull();
    expect(BigInt(pair!.reserveX)).toBeGreaterThan(0n);
    expect(BigInt(pair!.reserveY)).toBeGreaterThan(0n);
    console.log('[v2] SUI/wUSDC', pair);
  });

  it('reads user LP balances', async () => {
    const pair = await getAmmPair(
      client,
      SUI,
      '0x5d4b302506645c37ff133b98c4b50a5ae14841659738d6d733d59d0d217a93bf::coin::COIN'
    );
    const owners = await findOwnersOf(`0x2::coin::Coin<${pair!.lpCoinType}>`, 5);
    expect(owners.length).toBeGreaterThan(0);
    const positions = await getUserAmmLpPositions(client, owners[0]);
    expect(positions.length).toBeGreaterThan(0);
    const pos = positions[0];
    expect(BigInt(pos.balance)).toBeGreaterThan(0n);
    expect(pos.shareOfPool).toBeGreaterThan(0);
    console.log('[v2] lp', owners[0], pos.lpCoinType, pos.balance, pos.amountX, pos.amountY);
  });
});

describe('CLMM v3 readers', () => {
  let refs: ClmmPoolRef[];
  beforeAll(async () => {
    refs = await getAllClmmPoolRefs(client);
  });

  it('lists the PoolRegistry', () => {
    expect(refs.length).toBeGreaterThan(500);
    expect(refs[0].poolId).toMatch(/^0x[0-9a-f]{64}$/);
  });

  it('reads SUI/USDC pools, state and ticks', async () => {
    const pools = await findClmmPools(client, USDC, SUI, { refs });
    expect(pools.length).toBeGreaterThan(0);
    const best = pools.sort((a, b) => (BigInt(b.liquidity) > BigInt(a.liquidity) ? 1 : -1))[0];
    expect(best.coinTypeX).toBe('0x0000000000000000000000000000000000000000000000000000000000000002::sui::SUI');
    expect(BigInt(best.sqrtPriceX64)).toBeGreaterThan(0n);
    const price = Number(sqrtPriceX64ToPriceString(best.sqrtPriceX64, 9, 6));
    console.log('[v3] SUI/USDC pool', best.poolId, 'fee', best.fee, 'price USDC per SUI', price);
    expect(price).toBeGreaterThan(0.01);
    expect(price).toBeLessThan(1000);

    const state = await getClmmPoolState(client, best.poolId);
    expect(state?.tickCurrent).toBe(best.tickCurrent);

    const ticks = await getClmmPoolTicks(client, best.ticksTableId);
    expect(ticks.length).toBeGreaterThan(0);
    // sum of liquidityNet over all initialized ticks is 0
    const net = ticks.reduce((acc, t) => acc + BigInt(t.liquidityNet), 0n);
    expect(net).toBe(0n);
    // active liquidity = sum of liquidityNet for ticks <= current
    const active = ticks.filter((t) => t.index <= best.tickCurrent).reduce((a, t) => a + BigInt(t.liquidityNet), 0n);
    expect(active).toBe(BigInt(best.liquidity));
  });

  it('reads user positions + pending fees/rewards (simulated collect)', async () => {
    const owners = await findOwnersOf(CLMM_CONFIGS.mainnet.positionType, 10);
    expect(owners.length).toBeGreaterThan(0);
    let checked = 0;
    for (const owner of owners) {
      const positions = await getUserClmmPositions(client, owner);
      if (!positions.length) continue;
      const p = positions[0];
      expect(p.state.poolId).toBe(p.pool.poolId);
      expect(p.position.tickLower).toBe(p.state.tickLower);
      const amounts = getAmountsForLiquidity({
        sqrtPriceX64: p.pool.sqrtPriceX64,
        tickLower: p.state.tickLower,
        tickUpper: p.state.tickUpper,
        liquidity: p.state.liquidity,
      });
      expect(amounts.amountX.toString()).toBe(p.position.amountX.quotient.toString());
      const pending = await getClmmPendingRewards(client, positions.slice(0, 5));
      const r = pending.get(p.state.positionId)!;
      expect(r).toBeDefined();
      expect(BigInt(r.feeX)).toBeGreaterThanOrEqual(0n);
      expect(r.rewards.length).toBe(p.pool.rewardInfos.length);
      console.log('[v3] position', p.state.positionId, 'liq', p.state.liquidity, 'pending', r);
      checked++;
      break;
    }
    expect(checked).toBe(1);
  });
});

describe('Limit order + DCA readers', () => {
  it('reads open limit orders of a recent maker', async () => {
    const makers = await findSendersOf(`${LIMIT_ORDER_CONFIGS.mainnet.packageId}::orderbook::place_order`, 20);
    console.log('[limit] makers', makers.length);
    // query works even for an address with no orders
    const none = await getAllOpenLimitOrders(client, '0x0000000000000000000000000000000000000000000000000000000000000001');
    expect(none).toEqual([]);
    let found = 0;
    for (const maker of makers) {
      const orders = await getAllOpenLimitOrders(client, maker);
      if (orders.length) {
        expect(orders[0].maker).toBe(maker);
        expect(BigInt(orders[0].makingAmount)).toBeGreaterThan(0n);
        console.log('[limit] orders of', maker, orders.length, orders[0]);
        found++;
        break;
      }
    }
    if (!makers.length) console.warn('[limit] no recent makers found; only empty query checked');
    else expect(found).toBe(1);
  });

  it('reads DCA plans of a recent creator and the config object', async () => {
    const { object } = await client.getObject({
      objectId: DCA_CONFIGS.mainnet.investmentObjectId,
      include: { json: true },
    });
    expect(object.type).toContain('::auto_invest::');
    const creators = await findSendersOf(`${DCA_CONFIGS.mainnet.packageId}::auto_invest::create_plan`, 20);
    console.log('[dca] creators', creators.length);
    const none = await getAllDcaPlans(client, '0x0000000000000000000000000000000000000000000000000000000000000001');
    expect(none).toEqual([]);
    for (const c of creators) {
      const plans = await getAllDcaPlans(client, c);
      if (plans.length) {
        expect(plans[0].owner).toBe(c);
        expect(plans[0].subscriptionInterval).toBeGreaterThan(0);
        const bal = await getDcaAccountBalance(client, plans[0].sourceAsset, c);
        expect(BigInt(bal)).toBeGreaterThanOrEqual(0n);
        console.log('[dca] plans of', c, plans.length, plans[0], 'balance', bal);
        break;
      }
    }
  });

  it('simulateReturnValues surfaces aborts', async () => {
    const tx = new Transaction();
    tx.moveCall({
      target: `${LIMIT_ORDER_CONFIGS.mainnet.packageId}::orderbook::get_order`,
      arguments: [tx.object(LIMIT_ORDER_CONFIGS.mainnet.orderbookObject), tx.pure.u64(2n ** 63n)],
    });
    await expect(simulateReturnValues(client, tx)).rejects.toThrow(/simulation failed/);
  });
});
