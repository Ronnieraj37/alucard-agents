// Playbooks (built during ETHGlobal Agentic Markets): an LP approves a few exact strategies for one position, and an
// agent may switch the position between them, within a cooldown and a daily limit, and never while the live strategy
// is acting (src/agents/PlaybookVault.sol). The agent cannot write a strategy, move tokens, or touch anything else.
//
// Three operations, shared by the HTTP API and the MCP server:
//  - preparePlaybook: the owner's unsigned calls (approve the factory for the exact amounts, then PlaybookFactory.create)
//  - readPlaybook: a vault's book, which strategy is live, what the agent may do now, and the position
//  - prepareSwitch: the agent's own unsigned switchTo, simulated from the agent's address first
import { type Hex, decodeEventLog, encodeFunctionData, getAddress, isAddress } from "viem";
import { CHAIN_ID } from "../chain";
import { conditionalOrdersAbi, playbookFactoryAbi, playbookVaultAbi, rulesAbi, testTokenAbi } from "../generated/abis";
import { CORE, POOLS, type Pool, poolByIndex } from "../pools";
import { type Advanced, type Rules, createParams, decodeStrategy, describeLane } from "../rules";
import { type Amount, type LiveState, type Tx, checkStrategy, client, sizeDeposit, ticksFor, usdValue } from "./core";
import type { RangeInput } from "./schema";
import { exitCost } from "./uniswap";

export const MIN_COOLDOWN_MINUTES = 10;
export const MAX_SWITCHES_PER_DAY = 24;
export const MIN_STRATEGIES = 2;
export const MAX_STRATEGIES = 8;
const OWN_RULE = 255;

type Problem = { path: string; message: string };
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** What the agent may and may not do with a vault: said the same way everywhere. */
export const AGENT_POWERS = {
  can: ["switch the position to another strategy in the book (switchTo), once the cooldown has passed and within the daily limit"],
  cannot: [
    "write or change a strategy, or switch to one outside the book",
    "switch while a side of the live strategy is true or its hold is counting: a stop that has triggered runs as approved",
    "move, take or withdraw any token, change the range, the expiry or the agent",
  ],
  owner: "can switch without limits, set any rule by hand (which takes the agent off), replace or remove the agent, cancel the position and take every token out, at any time",
  caveat: "a switch restarts the new strategy's trailing conditions from the price at that moment",
};

/** The owner's calls to open a playbook: approvals still missing (exact amounts, to the factory), then create. */
export async function preparePlaybook(
  p: Pool,
  book: Rules[],
  range: RangeInput,
  adv: Advanced,
  amt: Amount,
  owner: Hex,
  agent: Hex,
  cooldownMinutes: number,
  maxSwitchesPerDay: number,
  live: LiveState,
): Promise<{ problems: Problem[]; status: number } | Record<string, unknown>> {
  const factory = CORE.playbookFactory;
  if (!factory) return { problems: [{ path: "", message: `there is no PlaybookFactory on chain ${CHAIN_ID} yet` }], status: 501 };
  const ticks = ticksFor(p, range, live.price);
  const size = sizeDeposit(p, ticks, amt, live);
  if ("error" in size) return { problems: [{ path: size.field, message: size.error }], status: 400 };
  const { L, a0, a1, max0, max1, liquidity } = size;

  // every strategy: accepted by the contract for this range, one leg only, not empty
  const problems: Problem[] = [];
  const checked = book.map((r, i) => {
    const path = `strategies[${i}]`;
    if (r.plan) problems.push({ path: `${path}.plan`, message: "a playbook strategy stays in its pool: a plan (moving to another pool) cannot be in a book" });
    if (!r.down.trigger && !r.up.trigger) problems.push({ path, message: "the strategy is empty: set a step for when the price falls or rises" });
    const chk = checkStrategy(p, r, ticks, live);
    if (!chk.contractAccepts) for (const m of chk.allProblems) problems.push({ path, message: m });
    return chk;
  });
  if (problems.length) return { problems, status: 422 };

  const amounts = { liquidity, amount0Max: max0, amount1Max: max1 };
  const params = createParams(p, ticks, amounts, adv, book[0]);
  const strategies = book.map((r) => {
    const c = createParams(p, ticks, amounts, adv, r);
    return { keeperFeeBps: c.keeperFeeBps, maxSlippage: c.maxSlippage, lower: c.lower, upper: c.upper, condition: c.condition };
  });
  const warnings: string[] = [];
  const words = strategies.map((s) => `${s.lower}:${s.upper}:${s.keeperFeeBps}:${s.maxSlippage}:${s.condition}`);
  words.forEach((w, i) => {
    const j = words.indexOf(w);
    if (j !== i) warnings.push(`strategies ${j} and ${i} are the same rule: switching between them only restarts holds and trails`);
  });
  if (same(agent, owner)) warnings.push("the agent is the owner's own wallet: the limits apply only to switchTo, and the owner can switch without them anyway");
  if (!live.nearChainlink) {
    const trails = book[0].down.trigger?.kind === "trail" || book[0].up.trigger?.kind === "trail" || book[0].down.trigger2?.kind === "trail" || book[0].up.trigger2?.kind === "trail";
    if (trails) return { problems: [{ path: "strategies[0]", message: "this pool's price is too far from Chainlink's right now, and the first strategy has a trailing condition, which starts from that price: create would revert (NoPrice). Try again when they agree, or put a strategy without a trail first" }], status: 409 };
    warnings.push("this pool's price is too far from Chainlink's right now: the position opens, but no step runs until they agree again");
  }

  const txs: Tx[] = [];
  for (const [t, need] of [
    [p.token0, max0],
    [p.token1, max1],
  ] as const) {
    if (t.native || need === 0n) continue;
    const allowance = await client().readContract({ address: t.address, abi: testTokenAbi, functionName: "allowance", args: [owner, factory] });
    if (allowance >= need) continue;
    txs.push({ why: `approve ${t.symbol} for PlaybookFactory: exactly what create moves into the new vault`, to: t.address, data: encodeFunctionData({ abi: testTokenAbi, functionName: "approve", args: [factory, need] }), value: "0" });
  }
  txs.push({
    why: "make your vault and open the position with strategy 0; the agent can then only switch between the book's strategies",
    to: factory,
    data: encodeFunctionData({ abi: playbookFactoryAbi, functionName: "create", args: [agent, cooldownMinutes * 60, maxSwitchesPerDay, strategies, params] }),
    value: (p.token0.native ? max0 : 0n).toString(),
  });

  const costs = await Promise.all(book.map((r) => exitCost(client() as never, p, r, ticks, L * 0.9999, live.price).catch((e: Error) => ({ error: e.message.split("\n")[0] }))));
  const human = (raw: number, d: number) => raw / 10 ** d;
  return {
    chainId: CHAIN_ID,
    from: getAddress(owner),
    runsBy: "keepers",
    deposit: {
      [p.token0.symbol]: { expected: human(a0, p.token0.decimals), atMost: human(Number(max0), p.token0.decimals) },
      [p.token1.symbol]: { expected: human(a1, p.token1.decimals), atMost: human(Number(max1), p.token1.decimals) },
    },
    depositUsd: usdValue(p, a0, a1, live.price),
    range: { tickLower: ticks[0], tickUpper: ticks[1] },
    book: checked.map((c, i) => ({ index: i, live: i === 0, explain: c.explain, advice: c.advice, exitCost: costs[i] })),
    agent: { address: getAddress(agent), cooldownMinutes, maxSwitchesPerDay, ...AGENT_POWERS },
    transactions: txs,
    note: "Send these in order from the owner's wallet. The last one makes the vault (its address is in the VaultCreated event) and opens the position with strategy 0. Payouts of steps go to the vault; the owner takes them out (sweep, or cancel).",
    warnings,
  };
}

// ---------------------------------------------------------------- reading a vault

export type VaultCheck = { vault: Hex } | { problems: Problem[]; status: number };

/** A vault made by this chain's PlaybookFactory (a contract can only claim to be one: the factory's list decides). */
export async function knownVault(x: unknown, path = "vault"): Promise<VaultCheck> {
  if (typeof x !== "string" || !isAddress(x, { strict: false })) return { problems: [{ path, message: "the vault's address: 0x and 40 hex digits" }], status: 400 };
  const factory = CORE.playbookFactory;
  if (!factory) return { problems: [{ path: "", message: `there is no PlaybookFactory on chain ${CHAIN_ID} yet` }], status: 501 };
  const vault = getAddress(x.toLowerCase());
  const c = client();
  const owner = await c.readContract({ address: vault, abi: playbookVaultAbi, functionName: "owner" }).catch(() => null);
  const list = owner ? await c.readContract({ address: factory, abi: playbookFactoryAbi, functionName: "vaultsOf", args: [owner] }) : [];
  if (!owner || !list.some((v) => same(v, vault))) return { problems: [{ path, message: "not a playbook vault made by Alucard's PlaybookFactory on this chain" }], status: 404 };
  return { vault };
}

/** Everything an agent (or the owner) needs to know about a vault now. */
export async function readPlaybook(vault: Hex) {
  const c = client();
  const r = <T>(functionName: string, args: unknown[] = []) => c.readContract({ address: vault, abi: playbookVaultAbi, functionName: functionName as never, args: args as never }) as Promise<T>;
  const [owner, agent, orderId, current, cooldown, perDay, allowance, lastSwitch, expiry, book, poolIndex] = await Promise.all([
    r<Hex>("owner"),
    r<Hex>("agent"),
    r<bigint>("orderId"),
    r<number>("current"),
    r<number>("cooldown"),
    r<number>("maxSwitchesPerDay"),
    r<readonly [bigint, number]>("agentAllowance"),
    r<number>("lastSwitch"),
    r<number>("expiry"),
    r<readonly { keeperFeeBps: number; maxSlippage: number; lower: bigint; upper: bigint; condition: Hex }[]>("book"),
    r<number>("poolIndex"), // kept by the vault: the order forgets it once it closes
  ]);
  const order = await c.readContract({ address: CORE.conditionalOrders, abi: conditionalOrdersAbi, functionName: "getOrder", args: [orderId] });
  const open = !same(order.owner, "0x0000000000000000000000000000000000000000");
  const pool = poolByIndex(poolIndex) ?? POOLS.find((q) => q.index === poolIndex);
  const now = Number((await c.getBlock()).timestamp);

  let acting: { lower: boolean; upper: boolean } | null = null;
  let amounts: Record<string, number> | null = null;
  if (open) {
    const sides = await Promise.all(
      [false, true].map(async (upper) => {
        const armed = await c.readContract({ address: CORE.conditionalOrders, abi: conditionalOrdersAbi, functionName: "armedAt", args: [orderId, upper] });
        const met = await c.readContract({ address: CORE.rules, abi: rulesAbi, functionName: "met", args: [CORE.conditionalOrders, orderId, poolIndex, order.lowerState, order.upperState, upper] });
        return armed !== 0 || met;
      }),
    );
    acting = { lower: sides[0], upper: sides[1] };
    if (pool) {
      const [x0, x1] = await c.readContract({ address: CORE.rules, abi: rulesAbi, functionName: "orderAmounts", args: [CORE.conditionalOrders, orderId] });
      amounts = { [pool.token0.symbol]: Number(x0) / 10 ** pool.token0.decimals, [pool.token1.symbol]: Number(x1) / 10 ** pool.token1.decimals };
    }
  }
  // payouts of steps wait in the vault for the owner
  const held: Record<string, number> = {};
  if (pool)
    for (const t of [pool.token0, pool.token1]) {
      const raw = t.native ? await c.getBalance({ address: vault }) : await c.readContract({ address: t.address, abi: testTokenAbi, functionName: "balanceOf", args: [vault] });
      if (raw > 0n) held[t.symbol] = Number(raw) / 10 ** t.decimals;
    }

  const explainOf = (lower: bigint, upper: bigint) => {
    if (!pool) return [];
    const { rules } = decodeStrategy(pool, pool.index, lower, upper);
    return [describeLane(pool, "down", rules.down), describeLane(pool, "up", rules.up)].filter(Boolean) as string[];
  };
  const [nextAt, leftToday] = allowance;
  const reasons: string[] = [];
  if (same(agent, "0x0000000000000000000000000000000000000000")) reasons.push("no agent: the owner removed it, or set a rule by hand");
  if (!open) reasons.push("the position is closed");
  if (Number(nextAt) > now) reasons.push(`cooling down until ${new Date(Number(nextAt) * 1000).toISOString()}`);
  if (leftToday === 0) reasons.push("no switches left today (UTC)");
  if (acting?.lower || acting?.upper) reasons.push(`the live strategy is acting (${[acting.lower && "falling side", acting.upper && "rising side"].filter(Boolean).join(", ")}): it runs before anything can change`);
  if (open && expiry <= now) reasons.push("the position has expired: only the owner can extend it");

  return {
    chainId: CHAIN_ID,
    vault,
    owner,
    agent,
    orderId: orderId.toString(),
    open,
    pool: pool ? { index: pool.index, name: pool.label } : { index: poolIndex },
    live: current === OWN_RULE ? { index: null, note: "the owner set a rule by hand: no book strategy is live" } : { index: current, explain: book[current] ? explainOf(book[current].lower, book[current].upper) : [] },
    liveRule: open ? explainOf(order.lowerState, order.upperState) : [],
    book: book.map((s, i) => ({ index: i, live: i === current, explain: explainOf(s.lower, s.upper), keeperFeePct: s.keeperFeeBps / 100, slippagePct: s.maxSlippage / 10, condition: s.condition })),
    agentNow: { canSwitch: reasons.length === 0, why: reasons, nextSwitchAt: Number(nextAt), leftToday, cooldownMinutes: cooldown / 60, maxSwitchesPerDay: perDay, lastSwitch },
    acting,
    position: amounts,
    heldInVault: held,
    expiry,
    powers: AGENT_POWERS,
  };
}

// ---------------------------------------------------------------- the agent's switch

/** The agent's unsigned switchTo, simulated from the agent's address: refused with the contract's reason if it would fail. */
export async function prepareSwitch(vault: Hex, to: number) {
  const state = await readPlaybook(vault);
  const problems: Problem[] = [];
  if (!Number.isInteger(to) || to < 0 || to >= state.book.length) problems.push({ path: "to", message: `a strategy of the book: 0 to ${state.book.length - 1}` });
  else if (state.live.index === to) problems.push({ path: "to", message: `strategy ${to} is already live` });
  for (const w of state.agentNow.why) problems.push({ path: "", message: w });
  if (problems.length) return { problems, status: 409, state };
  const data = encodeFunctionData({ abi: playbookVaultAbi, functionName: "switchTo", args: [to] });
  try {
    await client().call({ account: state.agent, to: vault, data });
  } catch (e) {
    return { problems: [{ path: "", message: `the vault refuses it now: ${(e as Error).message.split("\n")[0]}` }], status: 409, state };
  }
  return {
    chainId: CHAIN_ID,
    from: state.agent,
    transactions: [{ why: `switch the position from strategy ${state.live.index} to ${to}`, to: vault, data, value: "0" }],
    switching: { from: state.live, to: state.book[to] },
    note: "Sign and send this with the agent's own key (the vault's agent). Nothing else in the vault changes: the position, its tokens and the owner's rights stay as they are.",
  };
}

/** The vault a create transaction made (VaultCreated), for scripts that send it. */
export function vaultFromLogs(logs: { address: string; data: Hex; topics: [Hex, ...Hex[]] | [] }[]): Hex | null {
  for (const l of logs) {
    if (!CORE.playbookFactory || !same(l.address, CORE.playbookFactory)) continue;
    try {
      const e = decodeEventLog({ abi: playbookFactoryAbi, data: l.data, topics: l.topics });
      if (e.eventName === "VaultCreated") return (e.args as { vault: Hex }).vault;
    } catch {}
  }
  return null;
}

export const describeBookLine = (p: Pool, s: { lower: bigint; upper: bigint }) => {
  const { rules } = decodeStrategy(p, p.index, s.lower, s.upper);
  return [describeLane(p, "down", rules.down), describeLane(p, "up", rules.up)].filter(Boolean).join(" ") || "no step";
};
