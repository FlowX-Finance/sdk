/**
 * Tx builders produce the expected Move calls. Pure: transactions are only
 * inspected with `tx.getData()` (never built/resolved), so no network.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { Transaction } from '@mysten/sui/transactions';
import { normalizeSuiAddress } from '@mysten/sui/utils';
import { bcs } from '@mysten/sui/bcs';
import { describe, expect, it } from 'vitest';

import {
  AggregatorQuoter,
  AMM_CONFIGS,
  AmmPosition,
  AmmPositionManager,
  AutoInvest,
  CLMM_CONFIGS,
  CONFIGS,
  ClmmPool,
  ClmmPoolManager,
  ClmmPosition,
  ClmmPositionManager,
  ClmmTickMath,
  Coin,
  CoinAmount,
  Commission,
  CommissionType,
  DCA_CONFIGS,
  DEADLINE_TIME_SECONDS,
  FeeAmount,
  LIMIT_ORDER_CONFIGS,
  LimitOrderBuilder,
  MaxUint64,
  Percent,
  PlanBuilder,
  SLIPPAGE_BPS,
  SubscriptionCycle,
  TradeBuilder,
  resolveDeadline,
  toAmmPool,
} from '../../src';
import JsonBigInt from '../../src/universal-router/utils/JsonBigInt';

const SUI = '0x0000000000000000000000000000000000000000000000000000000000000002::sui::SUI';
const USDC = '0xdba34672e30cb065b1f93e3ab55318768fd6fef66c15942c9f7cb846e2f900e7::usdc::USDC';
const WUSDC = '0x5d4b302506645c37ff133b98c4b50a5ae14841659738d6d733d59d0d217a93bf::coin::COIN';
const USER = normalizeSuiAddress('0xa11ce');
const fakeClient = {} as any; // never used: no Pyth oracles in fixtures, no tx.build()

type Call = { target: string; typeArguments: string[]; args: any[] };

function moveCalls(tx: Transaction): Call[] {
  return tx
    .getData()
    .commands.filter((c) => c.$kind === 'MoveCall')
    .map((c) => ({
      target: `${normalizeSuiAddress(c.MoveCall!.package)}::${c.MoveCall!.module}::${c.MoveCall!.function}`,
      typeArguments: c.MoveCall!.typeArguments,
      args: c.MoveCall!.arguments,
    }));
}

const short = (target: string) => target.split('::').slice(1).join('::');
const pkg = (id: string) => normalizeSuiAddress(id);

/** read a u64 Pure input passed as argument */
function pureU64(tx: Transaction, arg: any): bigint {
  const input = tx.getData().inputs[arg.Input];
  return BigInt(bcs.u64().fromBase64(input.Pure!.bytes));
}

const fixture = (name: string) =>
  JsonBigInt.parse(readFileSync(join(__dirname, '../fixtures', name), 'utf8'));

describe('deadline handling', () => {
  it('defaults to now + 20 min and rejects MAX_SAFE_INTEGER / past values', () => {
    const now = 1_700_000_000_000;
    expect(resolveDeadline(undefined, now)).toBe(now + DEADLINE_TIME_SECONDS * 1000);
    expect(resolveDeadline(now + 60_000, now)).toBe(now + 60_000);
    expect(() => resolveDeadline(Number.MAX_SAFE_INTEGER, now)).toThrow('INVALID_DEADLINE');
    expect(() => resolveDeadline(now - 1, now)).toThrow('INVALID_DEADLINE');
    expect(() => resolveDeadline(1.5 + now, now)).toThrow('INVALID_DEADLINE');
  });
});

describe('aggregator: TradeBuilder -> universal_router', () => {
  const quoter = new AggregatorQuoter('mainnet');

  it('builds build -> flowx_clmm swap -> settle with slippage, deadline, recipient', async () => {
    const quote = quoter.fromRawQuote(fixture('quote-flowx-v3.json'));
    expect(quote.routes).toHaveLength(1);
    const before = Date.now();
    const trade = new TradeBuilder('mainnet', quote.routes)
      .sender(USER)
      .recipient(normalizeSuiAddress('0xb0b'))
      .slippage(5_000)
      .build();
    expect(trade.recipient).toBe(normalizeSuiAddress('0xb0b')); // 2.x dropped it
    expect(trade.deadline).toBeGreaterThanOrEqual(before + DEADLINE_TIME_SECONDS * 1000);
    expect(trade.deadline).toBeLessThan(before + DEADLINE_TIME_SECONDS * 1000 + 5_000);

    const tx = await trade.buildTransaction({ client: fakeClient });
    const calls = moveCalls(tx);
    const routerPkg = pkg(CONFIGS.mainnet.packageId);
    const build = calls.find((c) => c.target === `${routerPkg}::universal_router::build`)!;
    expect(build).toBeDefined();
    expect(build.typeArguments).toEqual([SUI, USDC]);
    // build(treasury, tracker, partnerRegistry, coinIn, amountOut, slippage, deadline, amounts, commission, versioned)
    expect(pureU64(tx, build.args[4])).toBe(BigInt(quote.amountOut.toString()));
    expect(pureU64(tx, build.args[5])).toBe(5_000n);
    expect(pureU64(tx, build.args[6])).toBe(BigInt(trade.deadline));
    expect(calls.some((c) => c.target.endsWith('::universal_router::settle'))).toBe(true);
    expect(calls.some((c) => short(c.target) === 'swap_router::swap_exact_input')).toBe(true);
    // coin out is transferred to the recipient
    expect(tx.getData().commands.at(-1)!.$kind).toBe('TransferObjects');
  });

  it('FlowX v2 route + output commission', async () => {
    const quote = quoter.fromRawQuote(fixture('quote-flowx-v2.json'));
    const commission = new Commission(USER, new Coin(WUSDC), CommissionType.PERCENTAGE, 1_000, true);
    const tx = await new TradeBuilder('mainnet', quote.routes)
      .sender(USER)
      .slippage(SLIPPAGE_BPS) // dry-run probe slippage
      .commission(commission)
      .build()
      .buildTransaction({ client: fakeClient });
    const targets = moveCalls(tx).map((c) => short(c.target));
    expect(targets).toContain('commission::new');
    expect(targets).toContain('universal_router::build');
    expect(targets).toContain('swap_router::swap_exact_input');
    expect(targets).toContain('universal_router::settle');
  });

  it('rejects bad inputs', () => {
    const quote = quoter.fromRawQuote(fixture('quote-flowx-v2.json'));
    expect(() => new TradeBuilder('mainnet', quote.routes).slippage(SLIPPAGE_BPS + 1).build()).toThrow('SLIPPAGE');
    expect(() =>
      new TradeBuilder('mainnet', quote.routes).deadline(Number.MAX_SAFE_INTEGER).build()
    ).toThrow('INVALID_DEADLINE');
    expect(() => new TradeBuilder('mainnet', [])).toThrow('ROUTES');
  });
});

describe('CLMM position manager', () => {
  const sqrtPriceX64 = ClmmTickMath.tickIndexToSqrtPriceX64(-73592);
  const pool = new ClmmPool(
    normalizeSuiAddress('0x325239132e2b619147c00052986461cea02815172ea9d000c58e68484f514a90'),
    [new Coin(SUI, 9), new Coin(USDC, 6)],
    [],
    ['1000', '1000'],
    FeeAmount.MEDIUM,
    sqrtPriceX64,
    -73592,
    '2928346360',
    '0',
    '0'
  );
  const position = ClmmPosition.fromAmounts({
    owner: USER,
    pool,
    tickLower: -76800,
    tickUpper: -70200,
    amountX: '1000000000',
    amountY: '1000000',
    useFullPrecision: true,
  });
  const cfg = CLMM_CONFIGS.mainnet;

  it('open + increase liquidity (createPosition)', () => {
    const tx = new Transaction();
    tx.setSender(USER);
    const pm = new ClmmPositionManager('mainnet', new ClmmPoolManager('mainnet')).tx(tx);
    pm.increaseLiquidity(position, { slippageTolerance: new Percent(1, 100), createPosition: true });
    const calls = moveCalls(tx);
    const targets = calls.map((c) => short(c.target));
    expect(targets).toEqual([
      'i32::neg_from',
      'i32::neg_from',
      'position_manager::open_position',
      'position_manager::increase_liquidity',
    ]);
    for (const c of calls) expect(c.target.startsWith(pkg(cfg.packageId))).toBe(true);
    const inc = calls[3];
    expect(inc.typeArguments).toEqual([SUI, USDC]);
    const deadline = pureU64(tx, inc.args[6]);
    expect(Number(deadline)).toBeGreaterThan(Date.now());
    expect(Number(deadline)).toBeLessThanOrEqual(Date.now() + DEADLINE_TIME_SECONDS * 1000);
  });

  it('decrease + collect + collect reward + close', () => {
    const tx = new Transaction();
    const pm = new ClmmPositionManager('mainnet', new ClmmPoolManager('mainnet')).tx(tx);
    const p = new ClmmPosition({
      objectId: normalizeSuiAddress('0x1234'),
      owner: USER,
      pool,
      tickLower: -76800,
      tickUpper: -70200,
      liquidity: position.liquidity,
      coinsOwedX: 0,
      coinsOwedY: 0,
      feeGrowthInsideXLast: 0,
      feeGrowthInsideYLast: 0,
      rewardInfos: [],
    });
    pm.decreaseLiquidity(p, {
      slippageTolerance: new Percent(1, 100),
      collectOptions: {
        expectedCoinOwedX: CoinAmount.fromRawAmount(p.amountX.coin, MaxUint64),
        expectedCoinOwedY: CoinAmount.fromRawAmount(p.amountY.coin, MaxUint64),
        recipient: USER,
      },
    });
    pm.collectPoolReward(p, {
      expectedRewardOwed: CoinAmount.fromRawAmount(new Coin(SUI), MaxUint64),
      recipient: USER,
    });
    pm.closePosition(p);
    expect(moveCalls(tx).map((c) => short(c.target))).toEqual([
      'position_manager::decrease_liquidity',
      'position_manager::collect',
      'position_manager::collect_pool_reward',
      'position_manager::close_position',
    ]);
    expect(moveCalls(tx)[2].typeArguments).toEqual([SUI, USDC, SUI]);
  });

  it('createPoolFromPrice sorts X/Y (v3 entry)', () => {
    const tx = new Transaction();
    const args = new ClmmPoolManager('mainnet').tx(tx).createPoolFromPrice({
      coinTypeA: USDC,
      coinTypeB: SUI,
      decimalsA: 6,
      decimalsB: 9,
      priceBPerA: '1.5',
      fee: FeeAmount.MEDIUM,
    });
    const [call] = moveCalls(tx);
    expect(short(call.target)).toBe('pool_manager::create_and_initialize_pool_v3');
    expect(call.typeArguments).toEqual([SUI, USDC]);
    expect(args.reversed).toBe(true);
  });
});

describe('AMM v2 position manager', () => {
  it('add / remove liquidity via router', async () => {
    const pool = toAmmPool({
      pairId: normalizeSuiAddress('0x5986'),
      fieldId: normalizeSuiAddress('0x0873'),
      coinTypeX: SUI,
      coinTypeY: WUSDC,
      lpCoinType: '',
      reserveX: '8531735657306',
      reserveY: '5529632559',
      lpSupply: '157403809065',
      kLast: '47144510243565504910922',
      feeRateBps: 30,
      feeRate: 0.003,
    });
    const position = new AmmPosition({ owner: USER, pool, liquidity: '1000000' });
    const tx = new Transaction();
    tx.setSender(USER);
    const pm = new AmmPositionManager('mainnet').tx(tx);
    await pm.increaseLiquidity(position, { slippageTolerance: new Percent(1, 100) });
    await pm.decreaseLiquidity(position, { slippageTolerance: new Percent(1, 100) });
    const calls = moveCalls(tx);
    expect(calls.map((c) => short(c.target))).toEqual(['router::add_liquidity', 'router::remove_liquidity']);
    for (const c of calls) {
      expect(c.target.startsWith(pkg(AMM_CONFIGS.mainnet.packageId))).toBe(true);
      expect(c.typeArguments).toEqual([SUI, WUSDC]);
    }
    const deadline = pureU64(tx, calls[0].args[7]);
    expect(Number(deadline)).toBeGreaterThan(Date.now());
  });
});

describe('limit order builder', () => {
  const cfg = LIMIT_ORDER_CONFIGS.mainnet;

  it('placeOrder with an explicit coin (2.x rejected this) + cancel', async () => {
    const tx = new Transaction();
    const [coin] = tx.splitCoins(tx.gas, [1_000_000_000]);
    const b = new LimitOrderBuilder('mainnet').tx(tx).coinMaker(new Coin(SUI)).coinTaker(new Coin(USDC)).coinIn(coin);
    await b.placeOrder({ amountOutExpected: '700000', expiredTimestamp: Date.now() + 3_600_000 });
    const refunded = await b.cancelOrder({ orderId: '42' });
    tx.transferObjects([refunded], USER);
    const calls = moveCalls(tx);
    expect(calls.map((c) => short(c.target))).toEqual([
      'option::none',
      'option::none',
      'orderbook::place_order',
      'orderbook::cancel_order',
    ]);
    expect(calls[2].target.startsWith(pkg(cfg.packageId))).toBe(true);
    expect(calls[2].typeArguments).toEqual([SUI, USDC]);
    expect(calls[3].typeArguments).toEqual([SUI]);
  });

  it('validates inputs', async () => {
    const b = new LimitOrderBuilder('mainnet').tx(new Transaction()).coinMaker(new Coin(SUI)).coinTaker(new Coin(USDC));
    await expect(b.placeOrder({ amountOutExpected: '0', expiredTimestamp: 0 })).rejects.toThrow('INVALID_EXPECTED_AMOUNT');
    await expect(b.placeOrder({ amountOutExpected: '1', expiredTimestamp: Date.now() - 1 })).rejects.toThrow(
      'INVALID_EXPIRED_TIMESTAMP'
    );
    await expect(b.placeOrder({ amountOutExpected: '1', expiredTimestamp: 0 })).rejects.toThrow('INVALID_INPUT_AMOUNT');
    await expect(b.placeOrder({ amountIn: '5', amountOutExpected: '1', expiredTimestamp: 0 })).rejects.toThrow(
      'SENDER_NOT_FOUND'
    );
  });
});

describe('DCA (auto-invest)', () => {
  it('deposit + create_plan + remove_plan_and_withdraw', () => {
    const tx = new Transaction();
    const ai = new AutoInvest('mainnet').tx(tx);
    const [coin] = tx.splitCoins(tx.gas, [5_000_000_000]);
    ai.deposit({ type: SUI, object: coin });
    const plan = new PlanBuilder()
      .setSourceAsset(SUI)
      .setTargetAsset(USDC)
      .setSubscriptionAmount('1000000000')
      .setSubscriptionCycle(SubscriptionCycle.DAY, 1n)
      .setExecutionLimit(5)
      .setReceiver(USER)
      .build();
    ai.createPlan(plan);
    const withdrawn = ai.removePlanAndWithdraw({ planId: '7' }, SUI);
    tx.transferObjects([withdrawn], USER);
    const calls = moveCalls(tx).filter((c) => !c.target.startsWith(normalizeSuiAddress('0x1')));
    expect(calls.map((c) => short(c.target))).toEqual([
      'auto_invest::deposit',
      'auto_invest::create_plan',
      'auto_invest::remove_plan_and_withdraw',
    ]);
    for (const c of calls) expect(c.target.startsWith(pkg(DCA_CONFIGS.mainnet.packageId))).toBe(true);
    expect(calls[1].typeArguments).toEqual([SUI, USDC]);
    // interval = 1 day in ms
    expect(pureU64(tx, calls[1].args[2])).toBe(86_400_000n);
  });
});
