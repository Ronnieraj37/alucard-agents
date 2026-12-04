// Bring an existing Uniswap position under a strategy (built during ETHGlobal Agentic Markets).
// Most LPs already hold a Uniswap position NFT: a v4 one on Uniswap's PositionManager, or a v3 one on the
// NonfungiblePositionManager. This prepares, unsigned, the owner's calls that close it on Uniswap's own contract and
// reopen the same tokens in an Alucard pool with a strategy (join: the hook runs it; createOrder: keepers run it).
// Nothing here signs or holds funds: the NFT's owner sends every call from their own wallet.

import { createPublicClient, getAddress, http } from "viem";
import { CHAIN, CHAIN_ID, rpcUrl } from "../chain";
import { POOLS, type Pool, amountsFor, liquidityFor, maxUsable, minUsable, priceAtTick } from "../pools";
import type { Advanced, Rules } from "../rules";
import { type LiveState, checkStrategy, openTransactions, ticksFor, usdValue } from "./core";
import type { RangeInput } from "./schema";
import { type Existing, type Source, closeExisting, exitCost, readExisting } from "./uniswap";

const client = () => createPublicClient({ chain: CHAIN, transport: http(rpcUrl()) });
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export async function readSource(src: Source) {
  return readExisting(client() as never, src);
}

/** Alucard pools with the position's two tokens: its own pool first, then the same fee, then pools with the hook. */
export function targetsFor(e: Existing): Pool[] {
  const fits = POOLS.filter((p) => same(p.key.currency0, e.token0) && same(p.key.currency1, e.token1));
  const score = (p: Pool) => (e.alucardPool?.index === p.index ? 0 : 10) + (p.key.fee === e.fee ? 0 : 2) + (p.hooked ? 0 : 1);
  return fits.sort((a, b) => score(a) - score(b));
}

/** The position's own range, on the target pool's tick spacing (widened to the nearest usable ticks). */
export function keptTicks(e: Existing, p: Pool): [number, number] {
  const s = p.key.tickSpacing;
  const lo = Math.max(minUsable(s), Math.floor(e.tickLower / s) * s);
  const hi = Math.min(maxUsable(s), Math.ceil(e.tickUpper / s) * s);
  return [lo, hi === lo ? lo + s : hi];
}

export type MigrateIn = { source: Existing; pool: Pool; rules: Rules; range?: RangeInput; advanced: Advanced; live: LiveState };

export async function prepareMigrate(m: MigrateIn) {
  const { source: e, pool: p, rules, advanced, live } = m;
  const ticks = m.range ? ticksFor(p, m.range, live.price) : keptTicks(e, p);
  const [tl, tu] = ticks;
  const chk = checkStrategy(p, rules, ticks, live);
  if (!chk.contractAccepts) return { status: 422, errors: chk.allProblems.map((message) => ({ path: "strategy", message })) };

  // 1. close it: each token must come back at least (1 - slippage) of what it holds at its pool's price now
  const slip = advanced.slippagePct / 100;
  const min0 = BigInt(Math.floor(e.amount0 * (1 - slip)));
  const min1 = BigInt(Math.floor(e.amount1 * (1 - slip)));
  const deadline = BigInt(Math.floor(Date.now() / 1000) + 30 * 60);
  const close = closeExisting(e, min0, min1, deadline);
  // the close is the one call that depends on nothing before it, so it can be tried now from the owner. Closing frees
  // storage, and the refund makes a bare estimate too tight (a v3 burn then runs out of gas): send 30% over it.
  let closeGas: bigint;
  try {
    closeGas = (await client().estimateGas({ account: e.owner, to: close.to, data: close.data })) * 13n / 10n;
  } catch (x) {
    return { status: 409, errors: [{ path: "position", message: `closing it would fail right now (${(x as Error).message.split("\n")[0].slice(0, 160)}); if the price is moving, raise settings.slippagePct` }] };
  }

  // 2. reopen: never take more than the close is sure to return; size the liquidity 2% under what that buys at the
  // Alucard pool's price, so a small price move between the calls does not make the last one revert
  const fit0 = liquidityFor(live.sqrtPrice, tl, tu, Number(min0), true);
  const fit1 = liquidityFor(live.sqrtPrice, tl, tu, Number(min1), false);
  const L = Math.min(fit0, fit1) * 0.98;
  if (!isFinite(L) || L <= 0) {
    const need = !isFinite(fit0) ? p.token1.symbol : !isFinite(fit1) ? p.token0.symbol : `${p.token0.symbol} and ${p.token1.symbol}`;
    return {
      status: 400,
      errors: [{ path: m.range ? "range" : "pool", message: `at the Alucard pool's price this range takes ${need}, and the position would return none: choose a range that contains the price (or send range to override)` }],
    };
  }
  const [n0, n1] = amountsFor(live.sqrtPrice, tl, tu, L);
  const usd = usdValue(p, n0, n1, live.price);
  const open = await openTransactions(p, rules, ticks, advanced, e.owner, live, { liquidity: BigInt(Math.floor(L)), max0: min0, max1: min1 }, usd);
  if ("error" in open) return { status: 409, errors: [{ path: open.field, message: open.error }] };
  const cost = await exitCost(client() as never, p, rules, ticks, L, live.price).catch((x: Error) => ({ error: x.message.split("\n")[0] }));

  const h = (raw: number | bigint, d: number) => Number(raw) / 10 ** d;
  const t0 = p.token0;
  const t1 = p.token1;
  const warnings: string[] = [];
  if (!e.alucardPool) warnings.push(`the position's pool (${e.poolLabel}) is not the Alucard pool it moves into: the two prices can differ, and any gap is the owner's`);
  const gap = Math.abs(Math.pow(1.0001, live.tick - e.tick) - 1) * 100;
  if (gap > 1) warnings.push(`the two pools' prices are ${gap.toFixed(1)}% apart right now: more of one token is left in the wallet`);
  if (!live.nearChainlink) warnings.push("this Alucard pool's price is too far from Chainlink's right now: the order opens, but no step runs until they agree again");
  if (open.route.by === "keepers") warnings.push("keepers run this strategy: they are paid from the position when a step runs (settings.keeperFeeBps)");
  return {
    status: 200,
    body: {
      chainId: CHAIN_ID,
      from: getAddress(e.owner),
      existing: {
        version: e.version,
        tokenId: e.tokenId.toString(),
        manager: e.manager,
        pool: e.poolLabel,
        range: { tickLower: e.tickLower, tickUpper: e.tickUpper },
        liquidity: e.liquidity.toString(),
        holds: { [t0.symbol]: h(e.amount0, t0.decimals), [t1.symbol]: h(e.amount1, t1.decimals) },
        feesAlsoReturned:
          e.version === "v3"
            ? { [t0.symbol]: `at least ${h(e.feesKnown0, t0.decimals)}`, [t1.symbol]: `at least ${h(e.feesKnown1, t1.decimals)}`, note: "v3 reports fees settled so far; fees earned since are also collected" }
            : "the close collects every fee the position earned; they stay in the wallet",
      },
      into: {
        pool: { index: p.index, label: p.label, alucardHook: p.hooked },
        runsBy: open.route.by,
        range: { tickLower: tl, tickUpper: tu, low: priceAtTick(p, p.baseIs0 ? tl : tu), high: priceAtTick(p, p.baseIs0 ? tu : tl), kept: !m.range },
        deposits: { [t0.symbol]: { expected: h(n0, t0.decimals), atMost: h(min0, t0.decimals) }, [t1.symbol]: { expected: h(n1, t1.decimals), atMost: h(min1, t1.decimals) } },
        leftInWallet: { [t0.symbol]: Math.max(0, h(e.amount0 - n0, t0.decimals)), [t1.symbol]: Math.max(0, h(e.amount1 - n1, t1.decimals)), note: `settings.slippagePct (${advanced.slippagePct}%) plus 2% is held back so a price move between the calls cannot make the last one fail; fees come on top` },
      },
      explain: chk.explain,
      advice: chk.advice,
      exitCost: cost,
      transactions: [{ ...close, value: "0", gas: closeGas.toString() }, ...open.txs],
      note: "Send these in order from the wallet that holds the Uniswap position: only it can close it, and whoever sends the last one owns the new position. The first call carries a gas limit: use it (closing earns a storage refund, so a wallet's own estimate can be too low). If it reverts, the price moved past settings.slippagePct; prepare again.",
      warnings,
    },
  };
}
