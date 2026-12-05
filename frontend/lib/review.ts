// What an agent asks the owner to sign, read back from the calls themselves (built during ETHGlobal Agentic Markets).
//
// The agent API returns unsigned transactions and a link to /sign carrying them in the URL's #fragment (never sent to
// any server). Anyone can make such a link, so the page trusts nothing in it but the calls: each one is decoded here
// against the contracts Alucard knows, explained in the app's own words, and refused if it is anything else. No
// React here: the API uses encodeReview to make the link, the page uses reviewCalls to read it.

import { type Hex, decodeAbiParameters, decodeFunctionData, getAddress, isAddress, maxUint256 } from "viem";
import { CHAIN_ID } from "./chain";
import { positionManagerAbi } from "./abis-extra";
import { conditionalOrdersAbi, playbookFactoryAbi, sharedPositionsAbi, testTokenAbi } from "./generated/abis";
import { NO_LOWER, NO_UPPER } from "./levels";
import { CORE, POOLS, type Pool, fmt, priceAtTick, tokenByAddress } from "./pools";
import { type ChainPlan, decodeStrategy, describeBack, describeLane } from "./rules";
import { UNISWAP, v3ManagerAbi } from "./agent/uniswap";

export type ReviewTx = { to: Hex; data: Hex; value: string; gas?: string };
export type ReviewPayload = { v: 1; chainId: number; from: Hex; txs: ReviewTx[] };

const MAX_TXS = 8;

// ---------------------------------------------------------------- the link

const b64url = (s: string) => btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64url = (s: string) => atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4));

/** A review's JSON text: what a short link's id is the hash of, and what the long link's #fragment encodes. */
export function reviewJson(chainId: number, from: string, txs: { to: string; data: string; value: string; gas?: string }[]): string {
  const p: ReviewPayload = { v: 1, chainId, from: getAddress(from), txs: txs.map((t) => ({ to: t.to as Hex, data: t.data as Hex, value: t.value, ...(t.gas ? { gas: t.gas } : {}) })) };
  return JSON.stringify(p);
}

/** The #fragment of a review link for these transactions. */
export function encodeReview(chainId: number, from: string, txs: { to: string; data: string; value: string; gas?: string }[]): string {
  return b64url(reviewJson(chainId, from, txs));
}

const DAMAGED = "This link is damaged: it carries no transactions Alucard can read. It was probably changed while being copied: ask your agent for the short link (/sign/ and 16 characters), and to give it exactly as the tool returned it.";

/** The transactions in a link's #fragment, or why it cannot be read. Only the shape is checked here. */
export function decodeReview(fragment: string): { payload: ReviewPayload } | { error: string } {
  try {
    return parseReview(unb64url(fragment.replace(/^#/, "")));
  } catch {
    return { error: DAMAGED };
  }
}

/** The transactions in a review's JSON text, or why it cannot be read. Only the shape is checked here. */
export function parseReview(json: string): { payload: ReviewPayload } | { error: string } {
  let x: unknown;
  try {
    x = JSON.parse(json);
  } catch {
    return { error: DAMAGED };
  }
  const o = x as Partial<ReviewPayload>;
  const hex = (s: unknown) => typeof s === "string" && /^0x[0-9a-fA-F]*$/.test(s);
  const int = (s: unknown) => typeof s === "string" && /^\d{1,78}$/.test(s);
  if (o?.v !== 1 || typeof o.chainId !== "number" || typeof o.from !== "string" || !isAddress(o.from) || !Array.isArray(o.txs)) return { error: "This link is not a transaction review from Alucard." };
  if (o.txs.length === 0 || o.txs.length > MAX_TXS) return { error: `A review holds 1 to ${MAX_TXS} transactions.` };
  for (const t of o.txs) if (!t || !isAddress(t.to) || !hex(t.data) || !int(t.value) || (t.gas !== undefined && !int(t.gas))) return { error: "This link has a transaction Alucard cannot read." };
  return { payload: { v: 1, chainId: o.chainId, from: getAddress(o.from), txs: o.txs.map((t) => ({ ...t, to: getAddress(t.to) })) } };
}

// ---------------------------------------------------------------- reading each call

export type Kind = "approve" | "openKeepers" | "openHook" | "openPlaybook" | "closeV4" | "closeV3" | "unknown";

export type Step = {
  kind: Kind;
  title: string;
  lines: string[];
  /** Why this call must not be signed. A step with problems is never sent. */
  problems: string[];
  tx: ReviewTx;
  /** For the page to tell whether it is done already (after a reload, say). */
  check?: { approve?: { token: Hex; spender: Hex; amount: bigint }; nft?: { manager: Hex; tokenId: bigint } };
};

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const poolOfKey = (k: { currency0: string; currency1: string; fee: number; tickSpacing: number; hooks: string }) =>
  POOLS.find((p) => same(p.key.currency0, k.currency0) && same(p.key.currency1, k.currency1) && p.key.fee === k.fee && p.key.tickSpacing === k.tickSpacing && same(p.key.hooks, k.hooks));
const amount = (raw: bigint, t: { symbol: string; decimals: number }) => `${fmt(Number(raw) / 10 ** t.decimals)} ${t.symbol}`;
const rangeText = (p: Pool, tl: number, tu: number) => {
  const [a, b] = [priceAtTick(p, tl), priceAtTick(p, tu)].sort((x, y) => x - y);
  return `${fmt(a)} – ${fmt(b)} ${p.quote.symbol} per ${p.base.symbol}`;
};

function spenderName(a: string): string | null {
  if (same(a, CORE.conditionalOrders)) return "ConditionalOrders (keeper-run strategies)";
  if (same(a, CORE.sharedPositions)) return "SharedPositions (exits the hook runs)";
  if (CORE.playbookFactory && same(a, CORE.playbookFactory)) return "PlaybookFactory (moves it into your new playbook vault)";
  return null;
}

/** Every call in the review, in order, each explained or refused. `problems` covers the review as a whole. */
export function reviewCalls(p: ReviewPayload, signer?: string): { steps: Step[]; problems: string[] } {
  const problems: string[] = [];
  if (p.chainId !== CHAIN_ID) problems.push(`These transactions are for chain ${p.chainId}; the app is on ${CHAIN_ID}. Switch network first.`);
  if (signer && !same(signer, p.from)) problems.push(`They are meant to be sent from ${p.from}; your wallet is ${getAddress(signer)}. Connect that wallet.`);
  const steps = p.txs.map((tx) => readCall(tx, p.from));
  return { steps, problems };
}

function readCall(tx: ReviewTx, from: Hex): Step {
  const value = BigInt(tx.value);
  const step = (kind: Kind, title: string, lines: string[], problems: string[] = [], check?: Step["check"]): Step => ({ kind, title, lines, problems, tx, check });
  const unknown = (why: string) => step("unknown", "A call Alucard does not recognise", [why], ["Do not sign this: it is not one of the calls Alucard makes. Whoever sent you the link may be trying to take your funds."]);

  // a token approval, only to Alucard's own contracts
  const token = POOLS.flatMap((q) => [q.token0, q.token1]).find((t) => !t.native && same(t.address, tx.to));
  if (token) {
    try {
      const d = decodeFunctionData({ abi: testTokenAbi, data: tx.data });
      if (d.functionName !== "approve") return unknown(`${d.functionName} on ${token.symbol}`);
      const [spender, amt] = d.args as [Hex, bigint];
      const name = spenderName(spender);
      const probs = name ? [] : [`It lets ${spender} spend your ${token.symbol}: that is not an Alucard contract.`];
      if (value !== 0n) probs.push("An approval should not send ETH.");
      return step(
        "approve",
        `Let ${name ? name.split(" ")[0] : spender} use your ${token.symbol}`,
        [`Spender: ${name ?? spender}`, `Amount: ${amt === maxUint256 ? "unlimited (the app does the same; you can revoke it any time)" : amount(amt, token)}`, "No tokens move in this step."],
        probs,
        { approve: { token: token.address, spender, amount: amt === maxUint256 ? maxUint256 / 2n : amt } },
      );
    } catch {
      return unknown(`unreadable call to the ${token.symbol} token`);
    }
  }

  // open with a strategy keepers run
  if (same(tx.to, CORE.conditionalOrders)) {
    try {
      const d = decodeFunctionData({ abi: conditionalOrdersAbi, data: tx.data });
      if (d.functionName !== "createOrder") return unknown(`ConditionalOrders.${d.functionName}`);
      const c = d.args[0] as {
        key: Pool["key"]; tickLower: number; tickUpper: number; amount0Max: bigint; amount1Max: bigint; expiry: number; keeperFeeBps: number; maxSlippage: number;
        lower: bigint; upper: bigint; home: ChainPlan["here"]; away: ChainPlan["there"]; awayLower: bigint; awayUpper: bigint; condition: Hex;
      };
      const pool = poolOfKey(c.key);
      if (!pool) return unknown("createOrder in a pool Alucard does not list");
      const plan: ChainPlan | undefined = Number(c.away.kind) === 0 ? undefined : { here: { ...c.home, poolIndex: pool.index }, there: c.away, thereLower: c.awayLower, thereUpper: c.awayUpper, held0: 0n, held1: 0n };
      const { rules } = decodeStrategy(pool, pool.index, c.lower, c.upper, plan);
      const explain = [describeLane(pool, "down", rules.down, rules.plan), describeLane(pool, "up", rules.up, rules.plan), ...(rules.plan ? describeBack(pool, rules.plan) : [])].filter(Boolean) as string[];
      const probs: string[] = [];
      if (value !== 0n && !(pool.token0.native && value <= c.amount0Max)) probs.push("It sends more ETH than the position can take.");
      return step("openKeepers", `Open a position in ${pool.label}, with a strategy keepers run`, [
        `Range: ${rangeText(pool, c.tickLower, c.tickUpper)}`,
        `Takes at most ${amount(c.amount0Max, pool.token0)} and ${amount(c.amount1Max, pool.token1)} from your wallet`,
        ...explain.map((s) => `Strategy: ${s}`),
        `Keeper fee ${c.keeperFeeBps / 100}% of what a step takes out · swaps stop ${c.maxSlippage / 10}% past the price · ends ${new Date(Number(c.expiry) * 1000).toISOString().slice(0, 10)}`,
        ...(same(c.condition, "0x0000000000000000000000000000000000000000") ? [] : [`Reads your condition contract ${c.condition}`]),
        "You own the position: only your wallet can change, cancel or withdraw it.",
      ], probs);
    } catch {
      return unknown("unreadable call to ConditionalOrders");
    }
  }

  // open with a plain exit the hook runs
  if (same(tx.to, CORE.sharedPositions)) {
    try {
      const d = decodeFunctionData({ abi: sharedPositionsAbi, data: tx.data });
      if (d.functionName !== "join") return unknown(`SharedPositions.${d.functionName}`);
      const j = d.args[0] as { key: Pool["key"]; tickLower: number; tickUpper: number; lowerLevel: number; upperLevel: number; amount0Max: bigint; amount1Max: bigint };
      const pool = poolOfKey(j.key);
      if (!pool) return unknown("join in a pool Alucard does not list");
      // the lower level is a fall of the base token's price only when the base is token0
      const exits: string[] = [];
      if (j.lowerLevel !== NO_LOWER) exits.push(`withdraw everything if the price ${pool.baseIs0 ? "falls" : "rises"} to ${fmt(priceAtTick(pool, j.lowerLevel))} ${pool.quote.symbol}`);
      if (j.upperLevel !== NO_UPPER) exits.push(`withdraw everything if the price ${pool.baseIs0 ? "rises" : "falls"} to ${fmt(priceAtTick(pool, j.upperLevel))} ${pool.quote.symbol}`);
      const probs: string[] = [];
      if (value !== 0n && !(pool.token0.native && value <= j.amount0Max)) probs.push("It sends more ETH than the position can take.");
      return step("openHook", `Open a position in ${pool.label}; the hook exits it inside swaps`, [
        `Range: ${rangeText(pool, j.tickLower, j.tickUpper)}`,
        `Takes at most ${amount(j.amount0Max, pool.token0)} and ${amount(j.amount1Max, pool.token1)} from your wallet`,
        ...exits.map((e) => `Strategy: ${e[0].toUpperCase()}${e.slice(1)}.`),
        "No keeper fee: the swap that crosses the price runs the exit. Only your wallet can leave or claim.",
      ], probs);
    } catch {
      return unknown("unreadable call to SharedPositions");
    }
  }

  // a playbook: the owner's own vault, a book of strategies, and an agent that may only switch between them
  if (CORE.playbookFactory && same(tx.to, CORE.playbookFactory)) {
    try {
      const d = decodeFunctionData({ abi: playbookFactoryAbi, data: tx.data });
      if (d.functionName !== "create") return unknown(`PlaybookFactory.${d.functionName}`);
      const [agent, cooldown, perDay, book, c] = d.args as unknown as [
        Hex,
        number,
        number,
        readonly { keeperFeeBps: number; maxSlippage: number; lower: bigint; upper: bigint; condition: Hex }[],
        { key: Pool["key"]; tickLower: number; tickUpper: number; amount0Max: bigint; amount1Max: bigint; expiry: number; away: { kind: number } },
      ];
      const pool = poolOfKey(c.key);
      if (!pool) return unknown("a playbook in a pool Alucard does not list");
      const probs: string[] = [];
      if (value !== 0n && !(pool.token0.native && value <= c.amount0Max)) probs.push("It sends more ETH than the position can take.");
      if (same(agent, "0x0000000000000000000000000000000000000000")) probs.push("It names no agent.");
      const strategyLines = book.map((s, i) => {
        const { rules } = decodeStrategy(pool, pool.index, s.lower, s.upper);
        const words = [describeLane(pool, "down", rules.down), describeLane(pool, "up", rules.up)].filter(Boolean).join(" ") || "no step";
        const cond = same(s.condition, "0x0000000000000000000000000000000000000000") ? "" : ` Reads condition contract ${s.condition}.`;
        return `Strategy ${i}${i === 0 ? " (live first)" : ""}: ${words} Keeper fee ${s.keeperFeeBps / 100}%, swaps stop ${s.maxSlippage / 10}% past the price.${cond}`;
      });
      return step("openPlaybook", `Open a playbook in ${pool.label}: ${book.length} strategies you approve, and an agent that switches between them`, [
        `Range: ${rangeText(pool, c.tickLower, c.tickUpper)}`,
        `Takes at most ${amount(c.amount0Max, pool.token0)} and ${amount(c.amount1Max, pool.token1)} from your wallet, into a vault only you own`,
        ...strategyLines,
        `Agent ${agent} may switch between these strategies only: at most every ${Math.round(Number(cooldown) / 60)} minutes and ${perDay} times a UTC day, never while the live one is acting. It can never move your tokens or write a strategy.`,
        `Ends ${new Date(Number(c.expiry) * 1000).toISOString().slice(0, 10)}. You can switch, set your own rule, remove the agent, cancel and take everything out at any time.`,
      ], probs);
    } catch {
      return unknown("unreadable call to PlaybookFactory");
    }
  }

  // close a Uniswap v4 position: BURN_POSITION then TAKE_PAIR, to the owner only
  if (same(tx.to, CORE.positionManager)) {
    try {
      const d = decodeFunctionData({ abi: positionManagerAbi, data: tx.data });
      if (d.functionName !== "modifyLiquidities") return unknown(`PositionManager.${d.functionName}`);
      const [unlock] = d.args as [Hex, bigint];
      const [actions, params] = decodeAbiParameters([{ type: "bytes" }, { type: "bytes[]" }], unlock);
      if (actions !== "0x0311" || params.length !== 2) return unknown("a Uniswap v4 PositionManager call other than closing a position");
      const [tokenId] = decodeAbiParameters([{ type: "uint256" }, { type: "uint128" }, { type: "uint128" }, { type: "bytes" }], params[0]);
      const [c0, c1, to] = decodeAbiParameters([{ type: "address" }, { type: "address" }, { type: "address" }], params[1]);
      const probs = same(to, from) ? [] : [`It sends the position's tokens to ${to}, not to you.`];
      if (value !== 0n) probs.push("Closing a position should not send ETH.");
      const t0 = tokenByAddress(c0);
      const t1 = tokenByAddress(c1);
      return step("closeV4", `Close your Uniswap v4 position #${tokenId}`, [
        "On Uniswap's own PositionManager: removes all its liquidity and burns the NFT.",
        `Its ${t0?.symbol ?? c0} and ${t1?.symbol ?? c1}, and every fee it earned, go to your wallet (${to}).`,
        "It reverts if the price has moved more than the slippage you allowed since this was prepared.",
      ], probs, { nft: { manager: CORE.positionManager, tokenId } });
    } catch {
      return unknown("unreadable call to Uniswap's PositionManager");
    }
  }

  // close a Uniswap v3 position: decreaseLiquidity + collect (to the owner) + burn, all the same NFT
  const v3 = UNISWAP[CHAIN_ID]?.v3Manager;
  if (v3 && same(tx.to, v3)) {
    try {
      const d = decodeFunctionData({ abi: v3ManagerAbi, data: tx.data });
      if (d.functionName !== "multicall") return unknown(`NonfungiblePositionManager.${d.functionName}`);
      const calls = (d.args[0] as Hex[]).map((c) => decodeFunctionData({ abi: v3ManagerAbi, data: c }));
      const names = calls.map((c) => c.functionName).join(",");
      if (names !== "decreaseLiquidity,collect,burn") return unknown(`a Uniswap v3 call other than closing a position (${names})`);
      const dec = calls[0].args[0] as { tokenId: bigint };
      const col = calls[1].args[0] as { tokenId: bigint; recipient: Hex };
      const burn = calls[2].args[0] as bigint;
      const probs: string[] = [];
      if (col.tokenId !== dec.tokenId || burn !== dec.tokenId) probs.push("It touches more than one position.");
      if (!same(col.recipient, from)) probs.push(`It sends the position's tokens to ${col.recipient}, not to you.`);
      if (value !== 0n) probs.push("Closing a position should not send ETH.");
      return step("closeV3", `Close your Uniswap v3 position #${dec.tokenId}`, [
        "On Uniswap's own NonfungiblePositionManager: removes all its liquidity, collects its tokens and fees, burns the NFT.",
        `Everything goes to your wallet (${col.recipient}).`,
        "It reverts if the price has moved more than the slippage you allowed since this was prepared.",
      ], probs, { nft: { manager: v3, tokenId: dec.tokenId } });
    } catch {
      return unknown("unreadable call to Uniswap's NonfungiblePositionManager");
    }
  }

  return unknown(`a call to ${tx.to}`);
}
