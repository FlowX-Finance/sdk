/**
 * Aggregator regression tests.
 *
 * test/fixtures/routes/<name>.json           raw `data` of a live routing-API quote
 * test/fixtures/routes/<name>.expected.json  `tx.getData()` produced for that quote by the
 *                                             PUBLISHED @flowx-finance/sdk@2.1.0 (generator:
 *                                             scratch script, sender 0x…a11ce, fixed deadline,
 *                                             slippage 1% and 100%)
 *
 * The 3.x builder must emit the same PTB: same Move calls, type arguments and argument
 * values (pure bytes + object ids). This pins every per-DEX adapter (sqrt-price limits,
 * amount encodings, package / object ids from `protocolConfig`) to the 2.x behaviour.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { bcs } from '@mysten/sui/bcs';
import { normalizeSuiAddress } from '@mysten/sui/utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  AggregatorQuoter,
  DEFAULT_EXCLUDED_SOURCES,
  Protocol,
  TradeBuilder,
} from '../../src';
import JsonBigInt from '../../src/universal-router/utils/JsonBigInt';

const dir = join(__dirname, '../fixtures/routes');
const names = readdirSync(dir)
  .filter((f) => f.endsWith('.json') && !f.endsWith('.expected.json'))
  .map((f) => f.replace(/\.json$/, ''))
  .sort();

type Norm = [string, ...unknown[]];
const str = (v: unknown) => JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? x.toString() : x));

/** Commands with their arguments replaced by the referenced input values. */
function normalize(data: any): Norm[] {
  const inputs: any[] = data.inputs;
  const arg = (a: any): unknown => {
    if (a && typeof a === 'object' && 'Input' in a) {
      const x = inputs[a.Input];
      if (x.Pure) return ['pure', x.Pure.bytes];
      if (x.UnresolvedObject) return ['object', normalizeSuiAddress(x.UnresolvedObject.objectId)];
      if (x.Object) return ['object', JSON.stringify(x.Object)];
      return ['input', JSON.stringify(x)];
    }
    if (a && typeof a === 'object' && 'Result' in a) return ['result', a.Result];
    if (a && typeof a === 'object' && 'NestedResult' in a) return ['nested', ...a.NestedResult];
    if (a && typeof a === 'object' && 'GasCoin' in a) return ['gas'];
    return a;
  };
  return data.commands.map((c: any): Norm => {
    const kind = Object.keys(c).find((k) => k !== '$kind')!;
    const v = c[kind];
    if (kind === 'MoveCall') {
      return [
        'MoveCall',
        `${normalizeSuiAddress(v.package)}::${v.module}::${v.function}`,
        v.typeArguments,
        v.arguments.map(arg),
      ];
    }
    if (kind === '$Intent') return ['Intent', v.name, str(v.data)];
    if (kind === 'TransferObjects') return ['TransferObjects', v.objects.map(arg), arg(v.address)];
    return [kind, str(v)];
  });
}

const load = (file: string) => JsonBigInt.parse(readFileSync(join(dir, file), 'utf8'));
// expected files are plain JSON (written by the 2.1.0 generator)
const loadExpected = (file: string) => JSON.parse(readFileSync(join(dir, file), 'utf8'));

describe('aggregator golden PTBs (3.x == published 2.1.0)', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  expect(names.length).toBeGreaterThan(0);

  for (const name of names) {
    it(`${name}`, async () => {
      const expected = loadExpected(`${name}.expected.json`);
      vi.setSystemTime(expected.now);
      for (const slippage of Object.keys(expected.txData)) {
        const quote = new AggregatorQuoter('mainnet').fromRawQuote(load(`${name}.json`));
        const tx = await new TradeBuilder('mainnet', quote.routes)
          .sender(expected.sender)
          .slippage(Number(slippage))
          .deadline(expected.now + 600_000)
          .build()
          .buildTransaction({ client: {} as any });
        expect(normalize(tx.getData()), `slippage ${slippage}`).toEqual(
          normalize(expected.txData[slippage])
        );
      }
    });
  }
});

describe('CLMM sqrt-price limit under the 100% "probe" slippage (symptom 1)', () => {
  it('Bluefin x->y hop: 1% -> next*(1-1%), 100% -> minSqrtPriceHasLiquidity', async () => {
    const raw = load('cetus-bluefin-stale-btc.json');
    const hop = raw.paths[0][1];
    expect(hop.source).toBe('BLUEFIN');
    const limitFor = async (slippage: number) => {
      const quote = new AggregatorQuoter('mainnet').fromRawQuote(load('cetus-bluefin-stale-btc.json'));
      const tx = await new TradeBuilder('mainnet', quote.routes)
        .sender(normalizeSuiAddress('0xa11ce'))
        .slippage(slippage)
        .build()
        .buildTransaction({ client: {} as any });
      const data = tx.getData();
      const call = data.commands.find(
        (c) => c.MoveCall?.function === 'swap_exact_x_to_y' && c.MoveCall.module === 'swap_router'
      )!.MoveCall!;
      expect(normalizeSuiAddress(call.package)).toBe(
        normalizeSuiAddress(raw.protocolConfig.bluefin.wrappedRouterPackageId)
      );
      const a = call.arguments[3] as any;
      return BigInt(bcs.u128().fromBase64(data.inputs[a.Input].Pure!.bytes));
    };
    const next = BigInt(hop.extra.nextStateSqrtRatioX64);
    expect(await limitFor(10_000)).toBe((next * 99n) / 100n);
    // probe: no price protection -> the dry-run shows the real on-chain output
    expect(await limitFor(1_000_000)).toBe(BigInt(hop.extra.minSqrtPriceHasLiquidity));
  });
});

describe('quoter request parameters', () => {
  const text = () => readFileSync(join(dir, 'flowx-v2.json'), 'utf8');
  const okQuote = () => new Response(`{"code":0,"message":"ok","data":${text()}}`, { status: 200 });
  const okBatch = okQuote;
  afterEach(() => vi.unstubAllGlobals());

  it('getRoutes: no apiKey param when unset, default excludes FLOWX_PMM + AFTERMATH', async () => {
    const fetchMock = vi.fn(async () => okQuote());
    vi.stubGlobal('fetch', fetchMock);
    const raw = load('flowx-v2.json');
    await new AggregatorQuoter('mainnet').getRoutes({
      tokenIn: raw.tokenIn,
      tokenOut: raw.tokenOut,
      amountIn: raw.amountIn,
    });
    const url = new URL(String((fetchMock.mock.calls[0] as any[])[0]));
    expect(url.searchParams.has('apiKey')).toBe(false);
    expect(url.searchParams.get('excludeSources')!.split(',').sort()).toEqual(
      [...DEFAULT_EXCLUDED_SOURCES].sort()
    );
    expect(DEFAULT_EXCLUDED_SOURCES).toEqual([Protocol.FLOWX_PMM]);

    await new AggregatorQuoter('mainnet', 'k3y').getRoutes({
      tokenIn: raw.tokenIn,
      tokenOut: raw.tokenOut,
      amountIn: raw.amountIn,
      excludeSources: [],
    });
    const url2 = new URL(String((fetchMock.mock.calls[1] as any[])[0]));
    expect(url2.searchParams.get('apiKey')).toBe('k3y');
    expect(url2.searchParams.has('excludeSources')).toBe(false); // explicit [] overrides
  });

  it('batchQuote: no `apiKey=undefined`, apiKey sent when set, no default excludeSources', async () => {
    const fetchMock = vi.fn(async () => okBatch());
    vi.stubGlobal('fetch', fetchMock);
    const raw = load('flowx-v2.json');
    const params = {
      tokenIn: raw.tokenIn,
      tokenOut: raw.tokenOut,
      amountIns: [raw.amountIn],
      amountExpectedOuts: [raw.amountOut],
    };
    await new AggregatorQuoter('mainnet').batchQuote(params);
    const [url1, init1] = fetchMock.mock.calls[0] as any[];
    expect(String(url1)).not.toContain('apiKey');
    expect(JSON.parse(init1.body)).not.toHaveProperty('excludeSources');

    await new AggregatorQuoter('mainnet', 'a b&c').batchQuote(params);
    const url2 = new URL(String((fetchMock.mock.calls[1] as any[])[0]));
    expect(url2.searchParams.get('apiKey')).toBe('a b&c');
  });

  it('getMultipleRoutes: apiKey only when set', async () => {
    const raw = load('flowx-v2.json');
    const pc = JSON.stringify(JSON.parse(text()).protocolConfig);
    const fetchMock = vi.fn(
      async () =>
        new Response(
          `{"code":0,"message":"ok","data":{"response":[${text()}],"protocolConfig":${pc}}}`,
          { status: 200 }
        )
    );
    vi.stubGlobal('fetch', fetchMock);
    const p = [
      { tokenIn: raw.tokenIn, tokenOut: raw.tokenOut, amountIn: raw.amountIn, includeSources: [Protocol.FLOWX_V2] },
    ];
    await new AggregatorQuoter('mainnet').getMultipleRoutes(p);
    expect(String((fetchMock.mock.calls[0] as any[])[0])).not.toContain('apiKey');
    const body = JSON.parse((fetchMock.mock.calls[0] as any[])[1].body);
    expect(body[0].excludeSources).toBe('');
    await new AggregatorQuoter('mainnet', 'k').getMultipleRoutes(p);
    expect(String((fetchMock.mock.calls[1] as any[])[0])).toContain('apiKey=k');
  });
});
