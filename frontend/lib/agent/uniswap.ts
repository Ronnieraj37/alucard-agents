// Uniswap's own contracts, read and called directly by the agent API (built during ETHGlobal Agentic Markets):
//  - v4 PositionManager: read a position NFT, and the BURN_POSITION + TAKE_PAIR call that closes it
//  - v4 StateView: the price of any v4 pool (not only Alucard's)
//  - v3 NonfungiblePositionManager + factory + pool: read a v3 position, and decreaseLiquidity + collect + burn
//  - v4 Quoter: what a strategy's swap would cost at the pool's depth today
// Addresses are Uniswap's deployments on each testnet (checked on chain: code present, StateView's poolManager is the
// PoolManager our pools live in, the v3 manager's factory() is the v3 factory below).

import { encodeAbiParameters, encodeFunctionData, keccak256, maxUint128 } from "viem";
import { CHAIN_ID } from "../chain";
import { QUOTER, positionManagerAbi, quoterAbi } from "../abis-extra";
import { CORE, POOLS, type Pool, amountsFor, sqrtFromX96 } from "../pools";
import type { Rules } from "../rules";

type Addr = `0x${string}`;

export const UNISWAP: Record<number, { stateView: Addr; v3Manager: Addr; v3Factory: Addr }> = {
  11155111: { stateView: "0xE1Dd9c3fA50EDB962E442f60DfBc432e24537E4C", v3Manager: "0x1238536071E1c677A632429e3655c799b22cDA52", v3Factory: "0x0227628f3F023bb0B980b67D528571c95c6DaC1c" },
  1301: { stateView: "0xc199F1072a74D4e905ABa1A84d9a45E2546B6222", v3Manager: "0xB7F724d6dDDFd008eFf5cc2834edDE5F9eF0d075", v3Factory: "0x1F98431c8aD98523631AE4a59f267346ea31F984" },
};
export const uniswapOnChain = () => UNISWAP[CHAIN_ID];

const poolKeyType = {
  type: "tuple",
  components: [
    { name: "currency0", type: "address" },
    { name: "currency1", type: "address" },
    { name: "fee", type: "uint24" },
    { name: "tickSpacing", type: "int24" },
    { name: "hooks", type: "address" },
  ],
} as const;

export const stateViewAbi = [
  {
    type: "function",
    name: "getSlot0",
    stateMutability: "view",
    inputs: [{ name: "poolId", type: "bytes32" }],
    outputs: [
      { name: "sqrtPriceX96", type: "uint160" },
      { name: "tick", type: "int24" },
      { name: "protocolFee", type: "uint24" },
      { name: "lpFee", type: "uint24" },
    ],
  },
] as const;

export const v3ManagerAbi = [
  {
    type: "function",
    name: "positions",
    stateMutability: "view",
    inputs: [{ name: "tokenId", type: "uint256" }],
    outputs: [
      { name: "nonce", type: "uint96" },
      { name: "operator", type: "address" },
      { name: "token0", type: "address" },
      { name: "token1", type: "address" },
      { name: "fee", type: "uint24" },
      { name: "tickLower", type: "int24" },
      { name: "tickUpper", type: "int24" },
      { name: "liquidity", type: "uint128" },
      { name: "feeGrowthInside0LastX128", type: "uint256" },
      { name: "feeGrowthInside1LastX128", type: "uint256" },
      { name: "tokensOwed0", type: "uint128" },
      { name: "tokensOwed1", type: "uint128" },
    ],
  },
  { type: "function", name: "ownerOf", stateMutability: "view", inputs: [{ name: "tokenId", type: "uint256" }], outputs: [{ name: "", type: "address" }] },
  {
    type: "function",
    name: "decreaseLiquidity",
    stateMutability: "payable",
    inputs: [
      {
        name: "params",
        type: "tuple",
        components: [
          { name: "tokenId", type: "uint256" },
          { name: "liquidity", type: "uint128" },
          { name: "amount0Min", type: "uint256" },
          { name: "amount1Min", type: "uint256" },
          { name: "deadline", type: "uint256" },
        ],
      },
    ],
    outputs: [
      { name: "amount0", type: "uint256" },
      { name: "amount1", type: "uint256" },
    ],
  },
  {
    type: "function",
    name: "collect",
    stateMutability: "payable",
    inputs: [
      {
        name: "params",
        type: "tuple",
        components: [
          { name: "tokenId", type: "uint256" },
          { name: "recipient", type: "address" },
          { name: "amount0Max", type: "uint128" },
          { name: "amount1Max", type: "uint128" },
        ],
      },
    ],
    outputs: [
      { name: "amount0", type: "uint256" },
      { name: "amount1", type: "uint256" },
    ],
  },
  { type: "function", name: "burn", stateMutability: "payable", inputs: [{ name: "tokenId", type: "uint256" }], outputs: [] },
  { type: "function", name: "multicall", stateMutability: "payable", inputs: [{ name: "data", type: "bytes[]" }], outputs: [{ name: "results", type: "bytes[]" }] },
] as const;

export const v3FactoryAbi = [
  {
    type: "function",
    name: "getPool",
    stateMutability: "view",
    inputs: [
      { name: "tokenA", type: "address" },
      { name: "tokenB", type: "address" },
      { name: "fee", type: "uint24" },
    ],
    outputs: [{ name: "pool", type: "address" }],
  },
] as const;

export const v3PoolAbi = [
  {
    type: "function",
    name: "slot0",
    stateMutability: "view",
    inputs: [],
    outputs: [
      { name: "sqrtPriceX96", type: "uint160" },
      { name: "tick", type: "int24" },
      { name: "observationIndex", type: "uint16" },
      { name: "observationCardinality", type: "uint16" },
      { name: "observationCardinalityNext", type: "uint16" },
      { name: "feeProtocol", type: "uint8" },
      { name: "unlocked", type: "bool" },
    ],
  },
] as const;

// ---------------------------------------------------------------- reading an existing Uniswap position

export type Source = { version: "v3" | "v4"; tokenId: bigint };

export type Existing = {
  version: "v3" | "v4";
  tokenId: bigint;
  manager: Addr;
  owner: Addr;
  token0: Addr;
  token1: Addr;
  fee: number;
  tickLower: number;
  tickUpper: number;
  liquidity: bigint;
  /** The pool it is in: Alucard's own pool if it is one of ours, else a description of Uniswap's pool. */
  alucardPool?: Pool;
  poolLabel: string;
  sqrtPrice: number; // that pool's price now, as sqrt(token1 per token0) in raw units
  tick: number;
  /** Its tokens at that price, raw units; fees owed are on top (v3 tells part of them, v4 none without more reads). */
  amount0: number;
  amount1: number;
  feesKnown0: bigint;
  feesKnown1: bigint;
};

type Client = {
  readContract: (a: { address: Addr; abi: readonly unknown[]; functionName: string; args?: readonly unknown[] }) => Promise<unknown>;
};

const s24 = (x: bigint) => {
  const v = Number(x & 0xffffffn);
  return v >= 0x800000 ? v - 0x1000000 : v;
};

const poolIdOf = (key: Pool["key"]) => keccak256(encodeAbiParameters([poolKeyType], [key]));

const sameKey = (a: Pool["key"], b: Pool["key"]) =>
  a.currency0.toLowerCase() === b.currency0.toLowerCase() && a.currency1.toLowerCase() === b.currency1.toLowerCase() && a.fee === b.fee && a.tickSpacing === b.tickSpacing && a.hooks.toLowerCase() === b.hooks.toLowerCase();

export async function readExisting(c: Client, src: Source): Promise<Existing | { error: string; status: number }> {
  const u = uniswapOnChain();
  if (src.version === "v4") {
    const pm = CORE.positionManager;
    let owner: Addr;
    try {
      owner = (await c.readContract({ address: pm, abi: positionManagerAbi, functionName: "ownerOf", args: [src.tokenId] })) as Addr;
    } catch {
      return { error: `there is no v4 position ${src.tokenId} on Uniswap's PositionManager (${pm}): it was never minted or was closed`, status: 404 };
    }
    const [[key, info], liq] = (await Promise.all([
      c.readContract({ address: pm, abi: positionManagerAbi, functionName: "getPoolAndPositionInfo", args: [src.tokenId] }),
      c.readContract({ address: pm, abi: positionManagerAbi, functionName: "getPositionLiquidity", args: [src.tokenId] }),
    ])) as [[Pool["key"], bigint], bigint];
    const [sqrtX96, tick] = (await c.readContract({ address: u.stateView, abi: stateViewAbi, functionName: "getSlot0", args: [poolIdOf(key)] })) as [bigint, number];
    const tickLower = s24(info >> 8n);
    const tickUpper = s24(info >> 32n);
    const sp = sqrtFromX96(sqrtX96);
    const [a0, a1] = amountsFor(sp, tickLower, tickUpper, Number(liq));
    const ours = POOLS.find((p) => sameKey(p.key, key));
    return {
      version: "v4",
      tokenId: src.tokenId,
      manager: pm,
      owner,
      token0: key.currency0,
      token1: key.currency1,
      fee: key.fee,
      tickLower,
      tickUpper,
      liquidity: liq,
      alucardPool: ours,
      poolLabel: ours ? `Alucard pool ${ours.index}: ${ours.label}` : `Uniswap v4 pool ${poolIdOf(key)} (fee ${key.fee / 1e4}%, hooks ${key.hooks})`,
      sqrtPrice: sp,
      tick: Number(tick),
      amount0: a0,
      amount1: a1,
      feesKnown0: 0n,
      feesKnown1: 0n,
    };
  }
  const m = u.v3Manager;
  let owner: Addr;
  try {
    owner = (await c.readContract({ address: m, abi: v3ManagerAbi, functionName: "ownerOf", args: [src.tokenId] })) as Addr;
  } catch {
    return { error: `there is no v3 position ${src.tokenId} on Uniswap's NonfungiblePositionManager (${m}): it was never minted or was closed`, status: 404 };
  }
  const pos = (await c.readContract({ address: m, abi: v3ManagerAbi, functionName: "positions", args: [src.tokenId] })) as readonly [bigint, Addr, Addr, Addr, number, number, number, bigint, bigint, bigint, bigint, bigint];
  const [, , token0, token1, fee, tickLower, tickUpper, liquidity, , , owed0, owed1] = pos;
  const v3pool = (await c.readContract({ address: u.v3Factory, abi: v3FactoryAbi, functionName: "getPool", args: [token0, token1, fee] })) as Addr;
  const [sqrtX96, tick] = (await c.readContract({ address: v3pool, abi: v3PoolAbi, functionName: "slot0" })) as readonly [bigint, number];
  const sp = sqrtFromX96(sqrtX96);
  const [a0, a1] = amountsFor(sp, tickLower, tickUpper, Number(liquidity));
  return {
    version: "v3",
    tokenId: src.tokenId,
    manager: m,
    owner,
    token0,
    token1,
    fee,
    tickLower,
    tickUpper,
    liquidity,
    poolLabel: `Uniswap v3 pool ${v3pool} (fee ${fee / 1e4}%)`,
    sqrtPrice: sp,
    tick: Number(tick),
    amount0: a0,
    amount1: a1,
    feesKnown0: owed0,
    feesKnown1: owed1,
  };
}

// ---------------------------------------------------------------- closing it

/** The owner's call that closes the position and sends both tokens (and its fees) to the owner. Each token comes back
 * at least `min`, or the call reverts: the price moved too far since this was prepared. */
export function closeExisting(e: Existing, min0: bigint, min1: bigint, deadline: bigint): { to: Addr; data: `0x${string}`; why: string } {
  if (e.version === "v4") {
    const actions = "0x0311" as const; // BURN_POSITION, TAKE_PAIR (v4-periphery Actions.sol)
    const burn = encodeAbiParameters(
      [{ type: "uint256" }, { type: "uint128" }, { type: "uint128" }, { type: "bytes" }],
      [e.tokenId, min0, min1, "0x"],
    );
    const take = encodeAbiParameters([{ type: "address" }, { type: "address" }, { type: "address" }], [e.token0, e.token1, e.owner]);
    const unlockData = encodeAbiParameters([{ type: "bytes" }, { type: "bytes[]" }], [actions, [burn, take]]);
    return {
      to: e.manager,
      data: encodeFunctionData({ abi: positionManagerAbi, functionName: "modifyLiquidities", args: [unlockData, deadline] }),
      why: `close Uniswap v4 position ${e.tokenId} on Uniswap's PositionManager (BURN_POSITION + TAKE_PAIR): its tokens and fees go to the owner`,
    };
  }
  const calls = [
    encodeFunctionData({ abi: v3ManagerAbi, functionName: "decreaseLiquidity", args: [{ tokenId: e.tokenId, liquidity: e.liquidity, amount0Min: min0, amount1Min: min1, deadline }] }),
    encodeFunctionData({ abi: v3ManagerAbi, functionName: "collect", args: [{ tokenId: e.tokenId, recipient: e.owner, amount0Max: maxUint128, amount1Max: maxUint128 }] }),
    encodeFunctionData({ abi: v3ManagerAbi, functionName: "burn", args: [e.tokenId] }),
  ];
  return {
    to: e.manager,
    data: encodeFunctionData({ abi: v3ManagerAbi, functionName: "multicall", args: [calls] }),
    why: `close Uniswap v3 position ${e.tokenId} on Uniswap's NonfungiblePositionManager (decreaseLiquidity + collect + burn): its tokens and fees go to the owner`,
  };
}

// ---------------------------------------------------------------- what a strategy's swap costs today (v4 Quoter)

type QuoteClient = { simulateContract: (a: object) => Promise<{ result: unknown }> };

/** What the swaps a strategy makes would cost at the pool's depth today. A step that converts, follows the price or moves
 * with one token swaps the position's tokens in its pool; this asks Uniswap's v4 Quoter what that swap returns now and
 * compares it with the pool's price. The real swap happens later, at the exit price and that day's depth: this is an
 * estimate of the cost of size, not a promise. */
export async function exitCost(c: QuoteClient, p: Pool, rules: Rules, ticks: [number, number], liquidity: number, price: number) {
  const [tl, tu] = ticks;
  const a = Math.pow(1.0001, tl / 2);
  const b = Math.pow(1.0001, tu / 2);
  // at the range's low edge the position is all token0; at the high edge all token1
  const atLow = amountsFor(a, tl, tu, liquidity);
  const atHigh = amountsFor(b, tl, tu, liquidity);
  // "down" means the base token's price falls: the edge it leaves through holds only base
  const baseAt = (lane: "down" | "up") => ((lane === "down") === p.baseIs0 ? atLow : atHigh);
  const out: { side: string; step: string; sells: string; amount: number; returns: number; atPoolPrice: number; costPct: number; gasEstimate: number }[] = [];
  const notes: string[] = [];
  for (const lane of ["down", "up"] as const) {
    const l = rules[lane];
    if (!l.trigger) continue;
    const held = baseAt(lane);
    const heldIsBase = lane === "down"; // price below range: all base; above: all quote
    for (const act of l.actions) {
      let share = 0;
      const sellBase = heldIsBase;
      if (act.kind === "convert" || (act.kind === "move" && act.to)) {
        const keepBase = act.to === "base";
        if (keepBase === heldIsBase) continue; // already the token it keeps
        share = 1;
      } else if (act.kind === "follow") share = 0.5;
      else continue;
      const sellTok = sellBase ? p.base : p.quote;
      const sellIs0 = sellTok.address === p.token0.address;
      const raw = Math.floor((sellIs0 ? held[0] : held[1]) * share);
      if (raw <= 0) continue;
      try {
        const { result } = await c.simulateContract({
          address: QUOTER,
          abi: quoterAbi,
          functionName: "quoteExactInputSingle",
          args: [{ poolKey: p.key, zeroForOne: sellIs0, exactAmount: BigInt(raw), hookData: "0x" }],
        });
        const [amountOut, gas] = result as [bigint, bigint];
        const amt = raw / 10 ** sellTok.decimals;
        const buyTok = sellBase ? p.quote : p.base;
        const got = Number(amountOut) / 10 ** buyTok.decimals;
        const fair = sellBase ? amt * price : amt / price;
        out.push({
          side: lane,
          step: act.kind,
          sells: sellTok.symbol,
          amount: amt,
          returns: got,
          atPoolPrice: fair,
          costPct: Math.round((1 - got / fair) * 10000) / 100,
          gasEstimate: Number(gas),
        });
      } catch (e) {
        notes.push(`${lane} ${act.kind}: the quoter could not price selling ${raw / 10 ** sellTok.decimals} ${sellTok.symbol} (${(e as Error).message.split("\n")[0].slice(0, 120)}) — the pool may be too thin for it`);
      }
    }
  }
  return {
    quotedBy: `Uniswap v4 Quoter ${QUOTER}, quoteExactInputSingle in this pool`,
    swaps: out,
    meaning: out.length
      ? "Each swap is sized as the position would be at the range edge that side leaves through (all one token), and priced in this pool today. costPct = the pool's fee + the price impact of that size, against the pool's price now. The real swap runs at the exit price on that day's depth; a step whose condition holds inside the range swaps less."
      : "no step in this strategy swaps tokens (withdraw and collect do not), so there is no swap cost",
    notes,
  };
}

