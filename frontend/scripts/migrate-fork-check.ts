// Moving existing Uniswap positions under a strategy, end to end on a LOCAL anvil fork of Sepolia.
// It makes real Uniswap positions first (a v4 one on Uniswap's PositionManager, a v3 one on the NonfungiblePositionManager),
// asks the agent API for the migration (POST /api/v1/positions/migrate), sends exactly the transactions it returns from
// the position's owner, and checks what an LP should expect: the Uniswap NFT is gone, the strategy's position exists and
// is theirs, it holds about what the old position held, and nothing else of theirs was taken.
//
//   anvil --fork-url $SEPOLIA_RPC --port 8546
//   RPC_URL=http://127.0.0.1:8546 npx next dev -p 3100        (the API reading the fork)
//   API=http://localhost:3100 npx tsx scripts/migrate-fork-check.ts
//
// It refuses any RPC that is not on this machine, so it can never send to a real network.
import { createPublicClient, createWalletClient, encodeAbiParameters, getAddress, http, parseEventLogs, maxUint256, parseAbi, type Hex } from "viem";
import { CHAIN } from "../lib/chain";
import { withHeadroom } from "../lib/gas";
import { conditionalOrdersAbi, faucetAbi, rulesAbi, sharedPositionsAbi, testTokenAbi } from "../lib/generated/abis";
import { positionManagerAbi } from "../lib/abis-extra";
import { CORE, POOLS, type Pool, amountsFor, liquidityFor, sqrtFromX96 } from "../lib/pools";
import { UNISWAP } from "../lib/agent/uniswap";
import { decodeReview, reviewCalls } from "../lib/review";

const RPC = process.env.RPC_URL ?? "http://127.0.0.1:8546";
if (!/^http:\/\/(127\.0\.0\.1|localhost)[:/]/.test(RPC)) throw new Error(`local fork only, got ${RPC}`);
const API = process.env.API ?? "http://localhost:3100";
const LP = getAddress("0x00000000000000000000000000000000000a9e17"); // a made-up address the fork lets us act as
const OTHER = getAddress("0x00000000000000000000000000000000000b0b17");

const client = createPublicClient({ chain: CHAIN, transport: http(RPC) });
const wallet = createWalletClient({ chain: CHAIN, transport: http(RPC) });
const u = UNISWAP[CHAIN.id];

let failures = 0;
const check = (ok: boolean, what: string, detail?: unknown) => {
  console.log(`${ok ? "  ok  " : "  FAIL"} ${what}`);
  if (!ok) {
    failures++;
    if (detail !== undefined) console.log("      ", JSON.stringify(detail).slice(0, 600));
  }
};

async function sendRaw(from: Hex, to: Hex, data: Hex, value = 0n, gas?: bigint) {
  await client.call({ account: from, to, data, value }).catch((e) => {
    throw new Error(`would revert: to ${to}: ${(e as Error).message.split("\n").slice(0, 3).join(" ")}`);
  });
  const hash = await wallet.sendTransaction({ account: from, to, data, value, gas, chain: CHAIN });
  const rc = await client.waitForTransactionReceipt({ hash });
  if (rc.status !== "success") throw new Error(`reverted: to ${to} (tx ${hash}, gas used ${rc.gasUsed})`);
  return rc;
}
async function call(from: Hex, req: { address: Hex; abi: readonly unknown[]; functionName: string; args?: readonly unknown[]; value?: bigint }) {
  const gas = await client.estimateContractGas({ ...(req as object), account: from } as never);
  const hash = await wallet.writeContract({ ...(req as object), account: from, chain: CHAIN, gas: withHeadroom(gas) } as never);
  const rc = await client.waitForTransactionReceipt({ hash });
  if (rc.status !== "success") throw new Error(`reverted: ${req.functionName} (tx ${hash}, gas used ${rc.gasUsed} of ${(await client.getTransaction({ hash })).gas})`);
  return rc;
}
async function api(path: string, body: object) {
  const res = await fetch(`${API}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return { status: res.status, body: (await res.json()) as Record<string, any> };
}
const bal = (t: Hex, who: Hex) => (t === "0x0000000000000000000000000000000000000000" ? client.getBalance({ address: who }) : client.readContract({ address: t, abi: testTokenAbi, functionName: "balanceOf", args: [who] }));
const poolState = (p: Pool) => client.readContract({ address: CORE.rules, abi: rulesAbi, functionName: "poolState", args: [p.index] });

const permit2Abi = parseAbi(["function approve(address token, address spender, uint160 amount, uint48 expiration)"]);
const v3 = {
  factory: parseAbi(["function getPool(address,address,uint24) view returns (address)", "function createPool(address,address,uint24) returns (address)"]),
  pool: parseAbi(["function initialize(uint160 sqrtPriceX96)", "function slot0() view returns (uint160,int24,uint16,uint16,uint16,uint8,bool)"]),
  npm: parseAbi([
    "struct MintParams { address token0; address token1; uint24 fee; int24 tickLower; int24 tickUpper; uint256 amount0Desired; uint256 amount1Desired; uint256 amount0Min; uint256 amount1Min; address recipient; uint256 deadline; }",
    "function mint(MintParams params) payable returns (uint256 tokenId, uint128 liquidity, uint256 amount0, uint256 amount1)",
    "function balanceOf(address) view returns (uint256)",
    "function tokenOfOwnerByIndex(address,uint256) view returns (uint256)",
    "function ownerOf(uint256) view returns (address)",
  ]),
};

/** A plain Uniswap v4 position, minted the way any Uniswap app does it (Permit2 + MINT_POSITION + SETTLE_PAIR). */
async function mintV4(p: Pool, halfWidthTicks: number, usdcRaw: number): Promise<bigint> {
  for (const t of [p.token0, p.token1]) {
    if (t.native) continue;
    await call(LP, { address: t.address, abi: testTokenAbi, functionName: "approve", args: [CORE.permit2, maxUint256] });
    await call(LP, { address: CORE.permit2, abi: permit2Abi, functionName: "approve", args: [t.address, CORE.positionManager, 2n ** 160n - 1n, 2 ** 48 - 1] });
  }
  const [sqrtX96, tick] = await poolState(p);
  const s = p.key.tickSpacing;
  const tl = Math.floor((Number(tick) - halfWidthTicks) / s) * s;
  const tu = Math.ceil((Number(tick) + halfWidthTicks) / s) * s;
  const sp = sqrtFromX96(sqrtX96);
  const usdcIs0 = p.token0.symbol === "USDC";
  const L = Math.floor(liquidityFor(sp, tl, tu, usdcRaw, usdcIs0));
  const [a0, a1] = amountsFor(sp, tl, tu, L);
  const id = (await client.readContract({ address: CORE.positionManager, abi: parseAbi(["function nextTokenId() view returns (uint256)"]), functionName: "nextTokenId" })) as bigint;
  const mint = encodeAbiParameters(
    [
      { type: "tuple", components: [{ type: "address" }, { type: "address" }, { type: "uint24" }, { type: "int24" }, { type: "address" }] },
      { type: "int24" },
      { type: "int24" },
      { type: "uint256" },
      { type: "uint128" },
      { type: "uint128" },
      { type: "address" },
      { type: "bytes" },
    ],
    [[p.key.currency0, p.key.currency1, p.key.fee, p.key.tickSpacing, p.key.hooks], tl, tu, BigInt(L), BigInt(Math.ceil(a0 * 1.01) + 1), BigInt(Math.ceil(a1 * 1.01) + 1), LP, "0x"],
  );
  const settle = encodeAbiParameters([{ type: "address" }, { type: "address" }], [p.key.currency0, p.key.currency1]);
  // native ETH is paid with the call; SWEEP sends back what the mint did not use
  const sweep = encodeAbiParameters([{ type: "address" }, { type: "address" }], [p.key.currency0, LP]);
  const native = p.token0.native === true;
  const unlock = encodeAbiParameters([{ type: "bytes" }, { type: "bytes[]" }], native ? ["0x020d14", [mint, settle, sweep]] : ["0x020d", [mint, settle]]);
  await call(LP, { address: CORE.positionManager, abi: positionManagerAbi, functionName: "modifyLiquidities", args: [unlock, maxUint256], value: native ? BigInt(Math.ceil(a0 * 1.01) + 1) : 0n });
  return id;
}

/** A plain Uniswap v3 position in the v3 pool of these two tokens (created at the Alucard pool's price if missing). */
async function mintV3(p: Pool, fee: number, halfWidthTicks: number, usdcRaw: number): Promise<bigint> {
  let pool = (await client.readContract({ address: u.v3Factory, abi: v3.factory, functionName: "getPool", args: [p.token0.address, p.token1.address, fee] })) as Hex;
  const [sqrtX96] = await poolState(p);
  if (/^0x0+$/.test(pool)) {
    await call(LP, { address: u.v3Factory, abi: v3.factory, functionName: "createPool", args: [p.token0.address, p.token1.address, fee] });
    pool = (await client.readContract({ address: u.v3Factory, abi: v3.factory, functionName: "getPool", args: [p.token0.address, p.token1.address, fee] })) as Hex;
    await call(LP, { address: pool, abi: v3.pool, functionName: "initialize", args: [sqrtX96] });
  }
  const [v3sqrt, v3tick] = (await client.readContract({ address: pool, abi: v3.pool, functionName: "slot0" })) as readonly [bigint, number, ...unknown[]];
  const spacing = fee === 500 ? 10 : fee === 3000 ? 60 : 200;
  const tl = Math.floor((v3tick - halfWidthTicks) / spacing) * spacing;
  const tu = Math.ceil((v3tick + halfWidthTicks) / spacing) * spacing;
  const sp = sqrtFromX96(v3sqrt);
  const L = liquidityFor(sp, tl, tu, usdcRaw, p.token0.symbol === "USDC");
  const [a0, a1] = amountsFor(sp, tl, tu, L);
  for (const t of [p.token0, p.token1]) await call(LP, { address: t.address, abi: testTokenAbi, functionName: "approve", args: [u.v3Manager, maxUint256] });
  await call(LP, {
    address: u.v3Manager,
    abi: v3.npm,
    functionName: "mint",
    args: [{ token0: p.token0.address, token1: p.token1.address, fee, tickLower: tl, tickUpper: tu, amount0Desired: BigInt(Math.floor(a0)), amount1Desired: BigInt(Math.floor(a1)), amount0Min: 0n, amount1Min: 0n, recipient: LP, deadline: maxUint256 }],
  });
  const n = (await client.readContract({ address: u.v3Manager, abi: v3.npm, functionName: "balanceOf", args: [LP] })) as bigint;
  return (await client.readContract({ address: u.v3Manager, abi: v3.npm, functionName: "tokenOfOwnerByIndex", args: [LP, n - 1n] })) as bigint;
}

const gone = (addr: Hex, abi: readonly unknown[], id: bigint) =>
  client
    .readContract({ address: addr, abi, functionName: "ownerOf", args: [id] } as never)
    .then(() => false)
    .catch(() => true);

/** Send what the API returned, in order, from the LP; report the token balance changes. */
async function runMigration(name: string, body: object, p: Pool, oldNft: { addr: Hex; abi: readonly unknown[]; id: bigint }) {
  console.log(`\n${name}`);
  const r = await api("/api/v1/positions/migrate", body);
  check(r.status === 200 && r.body.ok, `the API prepares it (${r.status}${r.body.errors ? " " + JSON.stringify(r.body.errors) : ""})`);
  if (r.status !== 200) return null;
  const b = r.body;
  check(b.from.toLowerCase() === LP.toLowerCase(), "it is to be sent from the wallet that holds the Uniswap position");
  check(b.transactions[0].to.toLowerCase() === oldNft.addr.toLowerCase(), "the first call is to Uniswap's own position manager");
  const ordersBefore = (await client.readContract({ address: CORE.conditionalOrders, abi: conditionalOrdersAbi, functionName: "ordersOf", args: [LP] })) as readonly bigint[];
  const before = await Promise.all([bal(p.token0.address, LP), bal(p.token1.address, LP)]);
  let last: Awaited<ReturnType<typeof sendRaw>> | undefined;
  check(!!b.transactions[0].gas, "the close call comes with a gas limit");
  const link = decodeReview(String(b.review?.fullUrl ?? b.review?.url ?? "").split("#")[1] ?? "");
  const rv = "error" in link ? null : reviewCalls(link.payload, LP);
  check(!!rv && rv.problems.length === 0 && rv.steps.every((s) => s.kind !== "unknown" && s.problems.length === 0) && /^close(V3|V4)$/.test(rv.steps[0].kind), "its review link reads every call as safe, starting with the close", rv?.steps.map((s) => [s.kind, s.problems]));
  for (const t of b.transactions as { to: Hex; data: Hex; value: string; gas?: string; why: string }[]) last = await sendRaw(LP, t.to, t.data, BigInt(t.value), t.gas ? BigInt(t.gas) : undefined);
  const after = await Promise.all([bal(p.token0.address, LP), bal(p.token1.address, LP)]);
  check(await gone(oldNft.addr, oldNft.abi, oldNft.id), "the Uniswap position NFT no longer exists");
  const ordersAfter = (await client.readContract({ address: CORE.conditionalOrders, abi: conditionalOrdersAbi, functionName: "ordersOf", args: [LP] })) as readonly bigint[];
  if (b.into.runsBy === "hook") {
    // the LP may join a bucket it already has a share of (same pool, range and exits): look at the Joined event itself
    const joined = parseEventLogs({ abi: sharedPositionsAbi, eventName: "Joined", logs: last!.logs }) as unknown as { args: { owner: Hex; liquidity: bigint; pool: number } }[];
    check(joined.length === 1 && joined[0].args.owner === LP && joined[0].args.liquidity > 0n && joined[0].args.pool === p.index, "the hook now holds liquidity for the LP in this pool (Joined event)");
  }
  else check(ordersAfter.length === ordersBefore.length + 1, "the LP now owns one more strategy order");
  // the wallet's change = what came out of the old position minus what went into the new one: it must not go below
  // zero (nothing of the LP's own was taken beyond the old position), and should be small (about 2% plus fees)
  const held = b.existing.holds as Record<string, number>;
  const syms = [p.token0.symbol, p.token1.symbol];
  for (const [k, t] of [p.token0, p.token1].entries()) {
    const delta = (Number(after[k] - before[k]) / 10 ** t.decimals) * (t.native ? 1 : 1);
    const gas = t.native ? 0.01 : 0; // native ETH also pays gas
    check(delta >= -gas, `${syms[k]}: the wallet did not pay in more than the old position returned (change ${delta.toFixed(6)})`);
  }
  // what the new position holds of each token, as a share of what the old one held. At the same price the two match
  // (about 2% held back, plus fees). When the Alucard pool's price differs from the old pool's, the same range takes a
  // different mix: the position fills up to one token and the rest of the other comes back to the wallet (checked
  // above), and the API must say why (its price-gap warning)
  const share = syms.map((s) => (held[s] > 0 ? (b.into.deposits[s].expected as number) / held[s] : 1));
  const gapWarned = (b.warnings as string[]).some((w) => w.includes("prices are") && w.includes("apart"));
  if (b.into.range.kept !== false) {
    check(Math.max(...share) >= 0.95, `the strategy's position takes at least 95% of one token (${syms.map((s, k) => `${s} ${(share[k] * 100).toFixed(1)}%`).join(", ")})`);
    const short = syms.filter((_, k) => share[k] < 0.95);
    if (short.length) check(gapWarned, `less of ${short.join(", ")} goes in, and the API warns that the two pools' prices differ`, b.warnings);
  }
  return b;
}

async function main() {
  await client.request({ method: "anvil_impersonateAccount" as never, params: [LP] as never });
  await client.request({ method: "anvil_setBalance" as never, params: [LP, "0x56BC75E2D63100000"] as never });
  await call(LP, { address: CORE.faucet, abi: faucetAbi, functionName: "drip" });

  const wethUsdcPlain = POOLS.find((p) => p.name === "WETH_USDC_500_NOHOOK")!;
  const wbtcUsdc = POOLS.find((p) => p.name === "WBTC_USDC_3000")!;
  const trailing = { down: { trigger: { kind: "trail", trailPct: 8 }, actions: [{ kind: "withdraw", pct: 100 }, { kind: "convert", to: "quote" }] } };
  const sellOnExit = { down: { trigger: { kind: "leave" }, actions: [{ kind: "withdraw", pct: 100 }, { kind: "convert", to: "quote" }] } };
  const plainExit = { down: { trigger: { kind: "leave" }, actions: [{ kind: "withdraw", pct: 100 }] }, up: { trigger: { kind: "leave" }, actions: [{ kind: "withdraw", pct: 100 }] } };

  // 0. a trailing stop starts from the pool's price, which the contract takes only near Chainlink's: the API must say so
  //    up front rather than hand back a call that reverts
  const v4z = await mintV4(wethUsdcPlain, 600, 500e6);
  const tr = await api("/api/v1/positions/migrate", { position: { version: "v4", tokenId: Number(v4z) }, strategy: trailing });
  const far = !(await client.readContract({ address: CORE.rules, abi: rulesAbi, functionName: "tickOf", args: [wethUsdcPlain.index] }))[0];
  if (far) check(tr.status === 409 && tr.body.errors[0].path === "strategy", `a trailing stop on a pool far from Chainlink is refused before anything is signed (${tr.status})`);

  // 1. v4 position in a pool with no hook -> the same pool, sell to USDC on the way down, run by keepers
  const v4a = await mintV4(wethUsdcPlain, 600, 2_000e6);
  console.log(`minted v4 position ${v4a} in pool ${wethUsdcPlain.index}`);
  const r1 = await runMigration("v4 position (no-hook pool) -> sell to USDC below the range, same pool and range", { position: { version: "v4", tokenId: Number(v4a) }, strategy: sellOnExit, owner: LP }, wethUsdcPlain, { addr: CORE.positionManager, abi: positionManagerAbi, id: v4a });
  if (r1) {
    check(r1.into.pool.index === wethUsdcPlain.index && r1.into.range.kept, "it stays in its own pool and keeps its range");
    check(r1.into.runsBy === "keepers", "a pool without the hook is run by keepers");
    const sw = r1.exitCost?.swaps ?? [];
    check(sw.length === 1 && sw[0].sells === "WETH" && sw[0].costPct >= 0.05, `the exit cost prices selling the WETH at least at the pool's 0.05% fee (${JSON.stringify(sw[0] ?? r1.exitCost)})`);
  }

  // 2. v4 position in an Alucard hook pool -> a plain exit the hook runs inside swaps
  const v4b = await mintV4(wbtcUsdc, 1200, 3_000e6);
  console.log(`minted v4 position ${v4b} in pool ${wbtcUsdc.index}`);
  const r2 = await runMigration("v4 position (hook pool) -> exit both ways, run by the hook", { position: { version: "v4", tokenId: String(v4b) }, strategy: plainExit }, wbtcUsdc, { addr: CORE.positionManager, abi: positionManagerAbi, id: v4b });
  if (r2) {
    check(r2.into.runsBy === "hook", "a plain exit both ways goes to the hook");
    check(r2.exitCost?.swaps?.length === 0, "a plain withdraw swaps nothing, so it has no swap cost");
  }

  // 3. v3 position -> into the Alucard v4 pool with the same tokens
  const v3a = await mintV3(wbtcUsdc, 3000, 1200, 2_500e6);
  console.log(`minted v3 position ${v3a}`);
  const r3 = await runMigration("v3 position -> Alucard v4 pool with the same two tokens", { position: { version: "v3", tokenId: v3a.toString() }, strategy: plainExit, settings: { slippagePct: 2 } }, wbtcUsdc, { addr: u.v3Manager, abi: v3.npm, id: v3a });
  if (r3) check(r3.into.pool.index === wbtcUsdc.index, "it lands in the Alucard pool with WBTC and USDC");

  // 3b. native ETH: the close pays out ETH, and the new order takes it as the call's value
  const ethUsdc = POOLS.find((p) => p.name === "ETH_USDC_3000")!;
  const v4e = await mintV4(ethUsdc, 1200, 1_500e6);
  console.log(`minted v4 position ${v4e} in pool ${ethUsdc.index} (native ETH)`);
  const r5 = await runMigration("v4 position with native ETH -> sell to USDC below the range", { position: { version: "v4", tokenId: Number(v4e) }, strategy: sellOnExit }, ethUsdc, { addr: CORE.positionManager, abi: positionManagerAbi, id: v4e });
  if (r5) check(BigInt(r5.transactions.at(-1).value) > 0n, "the last call sends the ETH as its value");

  // 4. a v3 position in another fee tier (a pool made just now) -> still the Alucard pool with those tokens
  const v3b = await mintV3(wbtcUsdc, 10000, 2000, 1_000e6);
  console.log(`minted v3 position ${v3b} (1% tier)`);
  const r4 = await runMigration("v3 position in the 1% tier -> Alucard WBTC/USDC pool, range kept on its tick spacing", { position: { version: "v3", tokenId: v3b.toString() }, strategy: plainExit, settings: { slippagePct: 2 } }, wbtcUsdc, { addr: u.v3Manager, abi: v3.npm, id: v3b });
  if (r4) check(r4.into.range.tickLower % wbtcUsdc.key.tickSpacing === 0 && r4.into.range.tickUpper % wbtcUsdc.key.tickSpacing === 0, "the kept range sits on the Alucard pool's tick spacing");

  console.log("\nrefusals");
  const v4c = await mintV4(wethUsdcPlain, 600, 500e6);
  const wrongOwner = await api("/api/v1/positions/migrate", { position: { version: "v4", tokenId: Number(v4c) }, strategy: trailing, owner: OTHER });
  check(wrongOwner.status === 409 && wrongOwner.body.errors[0].path === "owner", "someone else's position is refused, naming the owner field");
  const missing = await api("/api/v1/positions/migrate", { position: { version: "v4", tokenId: 999_999_999 }, strategy: trailing });
  check(missing.status === 404, "a position that does not exist is a 404");
  const closed = await api("/api/v1/positions/migrate", { position: { version: "v4", tokenId: Number(v4a) }, strategy: trailing });
  check(closed.status === 404, "the position already moved cannot be moved twice");
  const badPool = await api("/api/v1/positions/migrate", { position: { version: "v4", tokenId: Number(v4c) }, strategy: trailing, pool: wbtcUsdc.index });
  check(badPool.status === 400 && badPool.body.errors[0].path === "pool", "a pool without the position's tokens is refused");
  const bad = await api("/api/v1/positions/migrate", { position: { version: "v2", tokenId: -1 }, strategy: {} });
  check(bad.status === 400 && bad.body.errors.some((e: { path: string }) => e.path === "position.version") && bad.body.errors.some((e: { path: string }) => e.path === "position.tokenId"), "bad input names every field to fix");
  // someone else's: a stranger sending the prepared calls cannot close the LP's position
  const own = await api("/api/v1/positions/migrate", { position: { version: "v4", tokenId: Number(v4c) }, strategy: sellOnExit });
  await client.request({ method: "anvil_impersonateAccount" as never, params: [OTHER] as never });
  await client.request({ method: "anvil_setBalance" as never, params: [OTHER, "0x56BC75E2D63100000"] as never });
  const stolen = await sendRaw(OTHER, own.body.transactions[0].to, own.body.transactions[0].data).then(() => true).catch(() => false);
  check(!stolen, "the close call reverts when anyone but the position's owner sends it");

  console.log(failures ? `\n${failures} FAILED` : "\nall passed");
  process.exit(failures ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
