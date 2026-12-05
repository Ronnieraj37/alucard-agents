// What the agent API does, without HTTP: list pools, check and explain a strategy, replay it on history. Everything
// goes through the app's own code (lib/rules.ts validate/encode/describe, lib/route.ts, the Python backtest engine), so
// an agent gets exactly what the strategy builder would show and the contract would accept.

import { createPublicClient, encodeFunctionData, getAddress, http, maxUint256 } from "viem";
import { CHAIN, CHAIN_ID, CHAINS, rpcUrl } from "../chain";
import { conditionalOrdersAbi, rulesAbi, sharedPositionsAbi, testTokenAbi } from "../generated/abis";
import { CORE, POOLS, type Pool, amountsFor, liquidityFor, maxUsable, minUsable, poolByIndex, priceAtTick, sqrtFromX96, tickAtPrice } from "../pools";
import { routeOf } from "../route";
import { type Advanced, type LaneId, type Rules, allErrors, contractValid, createParams, describeBack, describeLane, encodeRules, sharedToken, validate } from "../rules";
import type { RangeInput } from "./schema";
import { exitCost } from "./uniswap";

export const API_VERSION = "1";
export const chainInfo = () => ({ chainId: CHAIN_ID, name: CHAINS[CHAIN_ID].label });

// ---------------------------------------------------------------- history the replay can use

/** Real swaps of Ethereum mainnet Uniswap v3 pools (api/_data), by pair. A testnet pool has no real traders, so a
 * replay uses the mainnet pool with the same two tokens. (The same table as components/Backtest.tsx.) */
export const RECORDED: { key: string; pair: [string, string]; feePct: number; label: string }[] = [
  { key: "eth_usdc_005", pair: ["WETH", "USDC"], feePct: 0.05, label: "Ethereum mainnet Uniswap v3 ETH/USDC 0.05%, every swap" },
  { key: "eth_usdc_030", pair: ["WETH", "USDC"], feePct: 0.3, label: "Ethereum mainnet Uniswap v3 ETH/USDC 0.30%, every swap" },
  { key: "wbtc_usdc_030", pair: ["WBTC", "USDC"], feePct: 0.3, label: "Ethereum mainnet Uniswap v3 WBTC/USDC 0.30%, every swap" },
  { key: "wbtc_eth_005", pair: ["WBTC", "WETH"], feePct: 0.05, label: "Ethereum mainnet Uniswap v3 WBTC/WETH 0.05%, every swap" },
  { key: "usdc_usdt_001", pair: ["USDC", "USDT"], feePct: 0.01, label: "Ethereum mainnet Uniswap v3 USDC/USDT 0.01%, every swap" },
  { key: "dai_usdc_001", pair: ["DAI", "USDC"], feePct: 0.01, label: "Ethereum mainnet Uniswap v3 DAI/USDC 0.01%, every swap" },
  { key: "link_eth_030", pair: ["LINK", "WETH"], feePct: 0.3, label: "Ethereum mainnet Uniswap v3 LINK/WETH 0.30%, every swap" },
];
/** The recorded swaps cover 5 April to 3 October 2026 (to the end of that day, UTC). */
export const RECORDED_FROM = 1775347200;
export const RECORDED_TO = 1791072000;
export const DAY_SECONDS = 86400;
const DAY = DAY_SECONDS;
const sym = (s: string) => (s === "ETH" ? "WETH" : s);

/** The recorded histories for a pool's pair, the matching fee tier first; "chainlink" is always possible. */
export function historiesFor(p: Pool) {
  const pair = [sym(p.base.symbol), sym(p.quote.symbol)];
  return RECORDED.filter((h) => h.pair.every((t) => pair.includes(t))).sort((a, b) => Math.abs(a.feePct * 1e4 - p.key.fee) - Math.abs(b.feePct * 1e4 - p.key.fee));
}

// ---------------------------------------------------------------- pools and their live state

export const client = () => createPublicClient({ chain: CHAIN, transport: http(rpcUrl()) });

/** `nearChainlink`: the pool's price is within its pair's band of Chainlink's (Rules.tickOf). While it is not, the
 * contracts take no deposit into the hook and run no step at it. */
export type LiveState = { tick: number; price: number; sqrtPrice: number; nearChainlink: boolean };

/** A pool's tick and price now (quote per base), read from Rules.poolState. */
export async function liveState(p: Pool): Promise<LiveState> {
  const c = client();
  const [[sqrtX96, tick], [near]] = await Promise.all([
    c.readContract({ address: CORE.rules, abi: rulesAbi, functionName: "poolState", args: [p.index] }),
    c.readContract({ address: CORE.rules, abi: rulesAbi, functionName: "tickOf", args: [p.index] }),
  ]);
  return { tick: Number(tick), price: priceAtTick(p, Number(tick)), sqrtPrice: sqrtFromX96(sqrtX96), nearChainlink: near };
}

export function findPool(x: unknown): Pool | undefined {
  if (typeof x === "number") return poolByIndex(x);
  if (typeof x !== "string") return undefined;
  const s = x.trim().toLowerCase();
  if (/^\d+$/.test(s)) return poolByIndex(Number(s));
  return POOLS.find((p) => p.name.toLowerCase() === s || p.label.toLowerCase() === s);
}

export function describePool(p: Pool, live?: LiveState | null) {
  return {
    index: p.index,
    name: p.name,
    label: p.label,
    base: p.base.symbol,
    quote: p.quote.symbol,
    priceMeans: `${p.quote.symbol} per 1 ${p.base.symbol}`,
    feePct: p.key.fee / 1e4,
    tickSpacing: p.key.tickSpacing,
    alucardHook: p.hooked,
    poolKey: p.key,
    price: live ? live.price : null,
    tick: live ? live.tick : null,
    nearChainlink: live ? live.nearChainlink : null,
    canMoveInto: POOLS.filter((q) => q.index !== p.index && sharedToken(p, q)).map((q) => q.index),
    histories: [...historiesFor(p).map((h) => ({ id: h.key, label: h.label })), { id: "chainlink", label: "This pool's tokens' Chainlink prices, last 180 days; fees are a lower bound" }],
  };
}

export async function listPools() {
  const live = await Promise.all(POOLS.map((p) => liveState(p).catch(() => null)));
  return POOLS.map((p, i) => describePool(p, live[i]));
}

// ---------------------------------------------------------------- ranges

/** The position's ticks for a range given around `price`, the same way the app's backtest makes them. */
export function ticksFor(p: Pool, range: RangeInput, price: number): [number, number] {
  const s = p.key.tickSpacing;
  if ("full" in range) return [minUsable(s), maxUsable(s)];
  const [a, b] = "lowPct" in range ? [price * (1 + range.lowPct / 100), price * (1 + range.highPct / 100)] : [range.low, range.high];
  const ta = tickAtPrice(p, a);
  const tb = tickAtPrice(p, b);
  return [Math.floor(Math.min(ta, tb) / s) * s, Math.floor(Math.max(ta, tb) / s) * s + s];
}

/** The same range as percent from `price`, which is how the replay engine takes it. */
export function pctRange(range: RangeInput, price: number): { loPct: number; hiPct: number } | { full: true } {
  if ("full" in range) return { full: true };
  if ("lowPct" in range) return { loPct: range.lowPct, hiPct: range.highPct };
  return { loPct: (range.low / price - 1) * 100, hiPct: (range.high / price - 1) * 100 };
}

// ---------------------------------------------------------------- check and explain

/** Everything the strategy builder would say about a strategy: contract errors by place, advice, plain English, and
 * whether the hook runs it inside swaps or keepers run it. */
export function checkStrategy(p: Pool, rules: Rules, ticks: [number, number], live: LiveState, depositUsd?: number) {
  const v = validate(p, rules, ticks);
  const errors = { down: v.down, up: v.up, general: v.general, plan: v.plan, backDown: v.backDown, backUp: v.backUp };
  const contractOk = contractValid(v);
  const explain: string[] = [];
  for (const id of ["down", "up"] as LaneId[]) {
    const line = describeLane(p, id, rules[id], rules.plan);
    if (line) explain.push(line);
  }
  if (rules.plan) explain.push(...describeBack(p, rules.plan));
  const route = routeOf(p, rules, ticks, live.tick, depositUsd);
  return {
    valid: contractOk && v.advice.length === 0,
    contractAccepts: contractOk,
    errors,
    advice: v.advice,
    allProblems: allErrors(v),
    explain,
    runsBy: route.by === "hook" ? { by: "hook", note: "a plain exit: the hook withdraws it inside the swap that crosses the price, no keeper" } : { by: "keepers", note: `keepers run it: ${route.why}` },
    range: { tickLower: ticks[0], tickUpper: ticks[1], low: priceAtTick(p, p.baseIs0 ? ticks[0] : ticks[1]), high: priceAtTick(p, p.baseIs0 ? ticks[1] : ticks[0]) },
    priceNow: live.price,
  };
}

// ---------------------------------------------------------------- replay

export type ReplayOptions = { history?: string; days: number; start?: number; depositUsd: number; windows?: boolean; windowDays?: number; everyDays?: number; from?: number; to?: number };

/** A research run trains on the recorded history before this moment and keeps the rest back for one final score. */
export const RESEARCH_SPLIT = 1785542400; // 2026-08-01 00:00 UTC

function backtestUrl(): string {
  if (process.env.BACKTEST_URL) return process.env.BACKTEST_URL;
  if (process.env.NODE_ENV === "development") return "http://127.0.0.1:8787/api/backtest";
  // production: the project's public address. VERCEL_URL is this deployment's own address, which Vercel's
  // Deployment Protection puts behind a login, so a server calling it gets a refusal instead of the engine.
  const vercel = process.env.VERCEL_ENV === "production" && process.env.VERCEL_PROJECT_PRODUCTION_URL ? process.env.VERCEL_PROJECT_PRODUCTION_URL : process.env.VERCEL_URL;
  const host = vercel ? `https://${vercel}` : "http://127.0.0.1:3000";
  return `${host}/api/backtest`;
}

/** Which history to use, and the replay period, or why not. */
export function resolveHistory(p: Pool, opts: ReplayOptions): { key: string; start: number } | { error: string } {
  const own = historiesFor(p);
  const key = opts.history ?? own[0]?.key ?? "chainlink";
  if (key === "chainlink") {
    const from = Math.floor(Date.now() / 3_600_000) * 3600 - 180 * DAY;
    const start = opts.start ?? Math.floor(Date.now() / 3_600_000) * 3600 - opts.days * DAY;
    if (start < from) return { error: `the Chainlink history covers the last 180 days: start after ${new Date(from * 1000).toISOString().slice(0, 10)}` };
    return { key: `sepolia:${p.index}`, start };
  }
  if (!own.some((h) => h.key === key)) return { error: `history “${key}” is not for this pair; use one of: ${[...own.map((h) => h.key), "chainlink"].join(", ")}` };
  const start = opts.start ?? RECORDED_FROM;
  if (start < RECORDED_FROM || start + opts.days * DAY > RECORDED_TO)
    return { error: `recorded history covers 2026-04-05 to 2026-10-03: ${opts.days} days from ${new Date(start * 1000).toISOString().slice(0, 10)} does not fit` };
  return { key, start };
}

/** The request the backtest engine takes: the exact order createOrder would get, made at today's price (the engine
 * moves its price levels to the replay window, so a level x% from today's price stays x% from the window's start). */
export function engineRequest(p: Pool, rules: Rules, range: RangeInput, live: LiveState, adv: Advanced, opts: ReplayOptions, hist: { key: string; start: number }, otherRefTick?: number) {
  const enc = encodeRules(p, rules, ticksFor(p, range, live.price));
  const park = rules.plan?.where === "park" && rules.plan.parkPool ? poolByIndex(rules.plan.parkPool) : undefined;
  return {
    pool: hist.key,
    days: opts.days,
    start: hist.start,
    depositUsd: opts.depositUsd,
    range: pctRange(range, live.price),
    order: {
      lower: enc.lower.toString(),
      upper: enc.upper.toString(),
      home: enc.home,
      away: { ...enc.away, shared: park ? sharedToken(p, park) : null },
      awayLower: enc.awayLower.toString(),
      awayUpper: enc.awayUpper.toString(),
    },
    refTick: live.tick,
    otherRefTick,
    homeIndex: p.index,
    chainId: CHAIN_ID,
    spacing: p.key.tickSpacing,
    baseIs0: p.baseIs0,
    keeperFeeBps: adv.keeperFeeBps,
    slippagePct: adv.slippagePct,
    delaySec: 12,
    ...(opts.windows ? { mode: "windows", windowDays: opts.windowDays ?? 30, everyDays: opts.everyDays ?? 7, from: opts.from, to: opts.to } : {}),
  };
}

/** The other pool a condition reads (its price is needed to place that level), if any. */
export function otherPoolOf(p: Pool, rules: Rules): Pool | undefined {
  const lanes = [rules.down, rules.up, rules.plan?.back.down, rules.plan?.back.up];
  const i = lanes.flatMap((l) => [l?.trigger, l?.trigger2]).find((t) => (t?.kind === "otherPool" || t?.kind === "trail") && t.poolIndex && t.poolIndex !== p.index)?.poolIndex;
  return i ? poolByIndex(i) : undefined;
}

export async function runEngine(req: object): Promise<Record<string, unknown>> {
  const res = await fetch(backtestUrl(), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(req), signal: AbortSignal.timeout(55_000) });
  const text = await res.text();
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(text);
  } catch {
    throw new Error("the replay engine is not available right now");
  }
  if (!res.ok) {
    const err = body.error as unknown;
    const msg = typeof err === "string" ? err : err && typeof err === "object" && "message" in err ? String((err as { message: unknown }).message) : JSON.stringify(err ?? null);
    throw new Error(err ? `the replay engine refused: ${msg} (${res.status})` : `replay failed (${res.status})`);
  }
  return body;
}

const r2 = (x: unknown) => (typeof x === "number" ? Math.round(x * 100) / 100 : x);

/** The engine's answer without the chart series, in the terms an agent compares strategies by. */
export function summarizeReplay(out: Record<string, unknown>, includeEvents: boolean) {
  if ("windows" in out) {
    const o = out as Record<string, number | unknown[] | unknown>;
    return {
      kind: "windows",
      windows: (o.windows as { start: number; rules: number; noRules: number; hold: number; runs: number }[]).map((w) => ({
        start: new Date(w.start * 1000).toISOString().slice(0, 10),
        strategy: r2(w.rules),
        noStrategy: r2(w.noRules),
        hold: r2(w.hold),
        runs: w.runs,
      })),
      period: typeof o.from === "number" ? { from: new Date((o.from as number) * 1000).toISOString().slice(0, 10), to: new Date((o.to as number) * 1000).toISOString().slice(0, 10) } : undefined,
      count: o.count,
      independentWindows: o.independent,
      windowDays: o.windowDays,
      everyDays: o.everyDays,
      beatNoStrategy: o.beatNoRules,
      beatHold: o.beatHold,
      stepRanIn: o.fired,
      whenItRanBeatNoStrategy: o.firedBeatNoRules,
      medianVsNoStrategy: r2(o.medianVsNoRules),
      worstVsNoStrategy: r2(o.worstVsNoRules),
      bestVsNoStrategy: r2(o.bestVsNoRules),
      caveats: o.caveats,
    };
  }
  const o = out as Record<string, unknown> & { rules: Record<string, number | boolean>; noRules: Record<string, number>; hold: Record<string, number>; events?: unknown[] };
  return {
    kind: "single",
    history: o.poolLabel,
    source: o.source,
    period: { from: new Date((o.start as number) * 1000).toISOString(), to: new Date((o.end as number) * 1000).toISOString(), swaps: o.swaps },
    price: { start: r2(o.entryPrice), end: r2(o.endPrice), unit: `${o.quote} per ${o.base}` },
    deposit: o.deposit,
    strategy: {
      final: r2(o.rules.final),
      fees: r2(o.rules.fees),
      keeperPaid: r2(o.rules.keeperPaid),
      runs: o.rules.runs,
      moves: o.rules.moves,
      refused: o.rules.refused,
      timeInRangePct: r2((o.rules.timeInRange as number) * 100),
      closed: o.rules.closed,
      movedAway: o.rules.away,
    },
    noStrategy: { final: r2(o.noRules.final), fees: r2(o.noRules.fees), timeInRangePct: r2(o.noRules.timeInRange * 100) },
    hold: { final: r2(o.hold.final) },
    keepInDollars: { final: o.deposit },
    vsNoStrategy: r2((o.rules.final as number) - o.noRules.final),
    vsHold: r2((o.rules.final as number) - o.hold.final),
    events: includeEvents ? o.events : undefined,
    eventCount: Array.isArray(o.events) ? o.events.length : 0,
    assumptions: o.assumptions,
    caveats: o.caveats,
  };
}

// ---------------------------------------------------------------- prepare: unsigned transactions for the owner

export type Amount = { token: "base" | "quote"; amount: number };

/** A position's value in dollars, when the pool's quote token is a dollar (raw token amounts in, at `price`). */
export function usdValue(p: Pool, a0: number, a1: number, price: number): number | undefined {
  if (!/^(USD|DAI)/.test(p.quote.symbol)) return undefined;
  const base = (p.base.address === p.token0.address ? a0 : a1) / 10 ** p.base.decimals;
  const quote = (p.quote.address === p.token0.address ? a0 : a1) / 10 ** p.quote.decimals;
  return base * price + quote;
}

export type Tx = { why: string; to: `0x${string}`; data: `0x${string}`; value: string };
export type OpenLimits = { liquidity: bigint; max0: bigint; max1: bigint };

/** The approvals still missing, then join (the hook runs it) or createOrder (keepers run it), for this liquidity and
 * these most-tokens-taken. Shared by opening a new position and by moving an existing Uniswap position in. */
export async function openTransactions(p: Pool, rules: Rules, ticks: [number, number], adv: Advanced, owner: `0x${string}`, live: LiveState, lim: OpenLimits, usd?: number) {
  const [tl, tu] = ticks;
  const { liquidity, max0, max1 } = lim;
  const value = p.token0.native ? max0 : 0n;
  const route = routeOf(p, rules, ticks, live.tick, usd);
  if (route.by === "hook" && !live.nearChainlink)
    return { error: "this pool's price is too far from Chainlink's right now, so the hook takes no deposit (join would revert with PriceMoved); try again when they agree, or use a strategy keepers run", field: "pool" } as const;
  // a trailing condition starts from the price of the pool it reads, and the contract takes that price only near
  // Chainlink's (createOrder reverts NoPrice otherwise)
  const trails = [rules.down, rules.up, rules.plan?.back.down, rules.plan?.back.up].flatMap((l) => [l?.trigger, l?.trigger2]).filter((t) => t?.kind === "trail");
  for (const i of new Set(trails.map((t) => t!.poolIndex ?? p.index))) {
    const q = poolByIndex(i);
    const near = i === p.index ? live.nearChainlink : q ? (await liveState(q)).nearChainlink : false;
    if (!near)
      return { error: `pool ${i}'s price is too far from Chainlink's right now, and a trailing condition starts from that price: createOrder would revert (NoPrice). Try again when they agree, or use a condition without a trail`, field: "strategy" } as const;
  }
  const spender = route.by === "hook" ? CORE.sharedPositions : CORE.conditionalOrders;
  const txs: Tx[] = [];
  for (const [t, need] of [
    [p.token0, max0],
    [p.token1, max1],
  ] as const) {
    if (t.native || need === 0n) continue;
    const allowance = await client().readContract({ address: t.address, abi: testTokenAbi, functionName: "allowance", args: [owner, spender] });
    if (allowance >= need) continue;
    txs.push({ why: `approve ${t.symbol} for ${route.by === "hook" ? "SharedPositions" : "ConditionalOrders"}`, to: t.address, data: encodeFunctionData({ abi: testTokenAbi, functionName: "approve", args: [spender, maxUint256] }), value: "0" });
  }
  if (route.by === "hook")
    txs.push({
      why: "open the position; the hook exits it inside the swap that crosses an exit price",
      to: CORE.sharedPositions,
      data: encodeFunctionData({ abi: sharedPositionsAbi, functionName: "join", args: [{ key: p.key, tickLower: tl, tickUpper: tu, lowerLevel: route.lowerLevel, upperLevel: route.upperLevel, liquidity, amount0Max: max0, amount1Max: max1 }] }),
      value: value.toString(),
    });
  else
    txs.push({
      why: `open the position with the strategy; keepers run it (${route.why})`,
      to: CORE.conditionalOrders,
      data: encodeFunctionData({ abi: conditionalOrdersAbi, functionName: "createOrder", args: [createParams(p, ticks, { liquidity, amount0Max: max0, amount1Max: max1 }, adv, rules)] }),
      value: value.toString(),
    });
  return { route, txs };
}

/** The transactions that open this position with this strategy, unsigned: approvals still missing, then join (the
 * hook runs it) or createOrder (keepers run it). The API never signs; the owner's wallet does, and becomes the owner.
 * Amounts get the app's 2% headroom; liquidity is taken 0.01% under what the tokens buy, as the app does. */
/** What a deposit of `amt` buys in this range at the price now: the liquidity (0.01% under what the tokens buy), the
 * expected raw amounts, and the most of each token to let the contract take (2% headroom), as the app does. */
export function sizeDeposit(p: Pool, ticks: [number, number], amt: Amount, live: LiveState) {
  const [tl, tu] = ticks;
  const tok = amt.token === "base" ? p.base : p.quote;
  const L = liquidityFor(live.sqrtPrice, tl, tu, amt.amount * 10 ** tok.decimals, tok.address === p.token0.address);
  if (!isFinite(L) || L <= 0)
    return { field: "amount.token", error: `this range is entirely on one side of the price: it takes only ${amt.token === "base" ? p.quote.symbol : p.base.symbol}; give the amount in that token` };
  const [a0, a1] = amountsFor(live.sqrtPrice, tl, tu, L);
  return { L, a0, a1, max0: BigInt(Math.ceil(a0 * 1.02)) + 1n, max1: BigInt(Math.ceil(a1 * 1.02)) + 1n, liquidity: BigInt(Math.floor(L * 0.9999)) };
}

export async function prepareOpen(p: Pool, rules: Rules, range: RangeInput, adv: Advanced, amt: Amount, owner: `0x${string}`, live: LiveState) {
  const ticks = ticksFor(p, range, live.price);
  const [tl, tu] = ticks;
  const size = sizeDeposit(p, ticks, amt, live);
  if ("error" in size) return size;
  const { L, a0, a1, max0, max1, liquidity } = size;
  const usd = usdValue(p, a0, a1, live.price);
  const open = await openTransactions(p, rules, ticks, adv, owner, live, { liquidity, max0, max1 }, usd);
  if ("error" in open) return open;
  const { route, txs } = open;
  const cost = await exitCost(client() as never, p, rules, ticks, L * 0.9999, live.price).catch((e: Error) => ({ error: e.message.split("\n")[0] }));
  const human = (raw: number, d: number) => raw / 10 ** d;
  return {
    chainId: CHAIN_ID,
    from: getAddress(owner),
    runsBy: route.by,
    deposit: {
      [p.token0.symbol]: { expected: human(a0, p.token0.decimals), atMost: human(Number(max0), p.token0.decimals) },
      [p.token1.symbol]: { expected: human(a1, p.token1.decimals), atMost: human(Number(max1), p.token1.decimals) },
    },
    range: { tickLower: tl, tickUpper: tu },
    exitCost: cost,
    transactions: txs,
    note: "Send these in order from the owner's wallet. Whoever sends the last one owns the position; nobody else can withdraw it.",
    warnings: live.nearChainlink ? [] : ["this pool's price is too far from Chainlink's right now: the order opens, but no step runs until they agree again"],
  };
}
