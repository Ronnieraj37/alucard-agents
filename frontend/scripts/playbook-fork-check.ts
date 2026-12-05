// Playbooks end to end on a LOCAL anvil fork of Sepolia (built during ETHGlobal Agentic Markets), checked the way an LP
// who hands an agent a playbook would judge it: the owner's calls read cleanly on the review page, the vault holds
// the position and the owner gets everything back, the agent can switch between the approved strategies and nothing
// else, it cannot switch away from a strategy that is acting, and the owner can always take over.
//
//   anvil --fork-url $SEPOLIA_RPC --port 8546
//   forge script script/sepolia/07_DeployPlaybookFactory.s.sol --rpc-url http://127.0.0.1:8546 --private-key <anvil key> --broadcast
//     (with AGENTS_DIR=./deployments/fork), then AGENTS_DIR=deployments/fork npm run sync
//   RPC_URL=http://127.0.0.1:8546 npx next dev -p 3100
//   API=http://localhost:3100 npx tsx scripts/playbook-fork-check.ts
//
// It refuses any RPC that is not on this machine, so it can never send to a real network.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createPublicClient, createWalletClient, getAddress, http, maxUint256, parseAbi, type Hex } from "viem";
import { CHAIN } from "../lib/chain";
import { withHeadroom } from "../lib/gas";
import { conditionalOrdersAbi, faucetAbi, playbookVaultAbi, priceFeedsAbi, routerAbi, rulesAbi, testTokenAbi } from "../lib/generated/abis";
import { CORE, POOLS, type Pool } from "../lib/pools";
import { vaultFromLogs } from "../lib/agent/playbook";
import { decodeReview, reviewCalls } from "../lib/review";

const RPC = process.env.RPC_URL ?? "http://127.0.0.1:8546";
if (!/^http:\/\/(127\.0\.0\.1|localhost)[:/]/.test(RPC)) throw new Error(`local fork only, got ${RPC}`);
const API = process.env.API ?? "http://localhost:3100";
const LP = getAddress("0x00000000000000000000000000000000000a9e17"); // a made-up owner the fork lets us act as
const STRANGER = getAddress("0x00000000000000000000000000000000000b0b17");
const TRADER = getAddress("0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266"); // anvil's first account moves the market
// anvil's second account is the agent: the agent script signs with its key, as a real agent would with its own
const AGENT_KEY = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d";
const AGENT = getAddress("0x70997970C51812dc3A010C7d01b50e0d17dc79C8");
const ZERO = "0x0000000000000000000000000000000000000000";

const client = createPublicClient({ chain: CHAIN, transport: http(RPC) });
const wallet = createWalletClient({ chain: CHAIN, transport: http(RPC) });

let failures = 0;
const check = (ok: boolean, what: string, detail?: unknown) => {
  console.log(`${ok ? "  ok  " : "  FAIL"} ${what}`);
  if (!ok) {
    failures++;
    if (detail !== undefined) console.log("      ", JSON.stringify(detail, (_, v) => (typeof v === "bigint" ? v.toString() : v)).slice(0, 700));
  }
};

async function send(from: Hex, to: Hex, data: Hex, value = 0n) {
  await client.call({ account: from, to, data, value }).catch((e) => {
    throw new Error(`would revert: to ${to}: ${(e as Error).message.split("\n").slice(0, 3).join(" ")}`);
  });
  const gas = await client.estimateGas({ account: from, to, data, value });
  const hash = await wallet.sendTransaction({ account: from, to, data, value, gas: withHeadroom(gas), chain: CHAIN });
  const rc = await client.waitForTransactionReceipt({ hash });
  if (rc.status !== "success") throw new Error(`reverted: to ${to} (tx ${hash})`);
  return rc;
}
async function write(from: Hex, req: { address: Hex; abi: readonly unknown[]; functionName: string; args?: readonly unknown[]; value?: bigint }) {
  const gas = await client.estimateContractGas({ ...(req as object), account: from } as never);
  const hash = await wallet.writeContract({ ...(req as object), account: from, chain: CHAIN, gas: withHeadroom(gas) } as never);
  const rc = await client.waitForTransactionReceipt({ hash });
  if (rc.status !== "success") throw new Error(`reverted: ${req.functionName} (tx ${hash})`);
  return rc;
}
/** The revert of a call that should fail, as text ("" if it would not revert). */
async function revertOf(from: Hex, req: { address: Hex; abi: readonly unknown[]; functionName: string; args?: readonly unknown[] }) {
  try {
    await client.simulateContract({ ...(req as object), account: from } as never);
    return "";
  } catch (e) {
    return (e as Error).message;
  }
}
async function post(path: string, body: object) {
  const res = await fetch(`${API}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return { status: res.status, body: (await res.json()) as Record<string, any> };
}
async function get(path: string) {
  const res = await fetch(`${API}${path}`);
  return { status: res.status, body: (await res.json()) as Record<string, any> };
}
const bal = (t: { address: Hex; native?: boolean }, who: Hex) => (t.native ? client.getBalance({ address: who }) : client.readContract({ address: t.address, abi: testTokenAbi, functionName: "balanceOf", args: [who] }));
const human = (raw: bigint, d: number) => Number(raw) / 10 ** d;
async function later(seconds: number) {
  await client.request({ method: "evm_increaseTime" as never, params: [seconds] as never });
  await client.request({ method: "evm_mine" as never, params: [] as never });
}
const agentScript = (...args: string[]) =>
  execFileSync("npx", ["tsx", "scripts/playbook-agent.ts", ...args], { env: { ...process.env, RPC_URL: RPC, NEXT_PUBLIC_RPC_URL: RPC, AGENT_PRIVATE_KEY: AGENT_KEY }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

// ---------------------------------------------------------------- the market: the pool and Chainlink move together

// On a fork the real Chainlink feeds stop updating, and go stale as the test moves time forward. Each feed a test pool
// reads is replaced, on the fork only, by the repo's MockAggregator (always fresh), so the test can move the market
// the way it moves on a real chain: the pool's price and Chainlink's together.
const feedsAbi = parseAbi(["function feeds(address) view returns (address aggregator, uint32 maxAge, uint8 feedDecimals, uint8 tokenDecimals)"]);
const mockAbi = parseAbi(["function setAnswer(int256)", "function answer() view returns (int256)", "function latestRoundData() view returns (uint80, int256, uint256, uint256, uint80)"]);
const mocked = new Map<string, Hex>(); // token -> its feed, now a mock
async function freshFeeds(tokens: { address: Hex }[]) {
  const art = JSON.parse(readFileSync(new URL("../../out/MockAggregator.sol/MockAggregator.json", import.meta.url), "utf8"));
  for (const t of tokens) {
    const [feed, , decimals] = await client.readContract({ address: CORE.priceFeeds, abi: feedsAbi, functionName: "feeds", args: [t.address] });
    if (mocked.has(t.address) || [...mocked.values()].includes(feed)) {
      mocked.set(t.address, feed);
      continue;
    }
    const [, answer] = await client.readContract({ address: feed, abi: mockAbi, functionName: "latestRoundData" });
    const hash = await wallet.deployContract({ account: TRADER, abi: art.abi, bytecode: art.bytecode.object, args: [decimals, answer], chain: CHAIN });
    const mock = (await client.waitForTransactionReceipt({ hash })).contractAddress!;
    await client.request({ method: "anvil_setCode" as never, params: [feed, await client.getCode({ address: mock })] as never });
    for (const slot of [0, 1, 2]) await client.request({ method: "anvil_setStorageAt" as never, params: [feed, `0x${slot.toString(16).padStart(64, "0")}`, `0x${"0".repeat(64)}`] as never });
    await write(TRADER, { address: feed, abi: mockAbi, functionName: "setAnswer", args: [answer] });
    mocked.set(t.address, feed);
  }
}
/** Chainlink's base price moves by `factor` (the quote's feed stays). */
async function moveChainlink(p: Pool, factor: number) {
  const feed = mocked.get(p.base.address)!;
  const a = await client.readContract({ address: feed, abi: mockAbi, functionName: "answer" });
  await write(TRADER, { address: feed, abi: mockAbi, functionName: "setAnswer", args: [BigInt(Math.round(Number(a) * factor))] });
}
const poolPrice = async (p: Pool) => ((await get("/api/v1/pools")).body.pools as { index: number; price: number; nearChainlink: boolean }[]).find((q) => q.index === p.index)!;
/** The market moves to `target` (quote per base): the pool by a swap, Chainlink by the same factor. */
async function marketTo(p: Pool, target: number) {
  const now = (await poolPrice(p)).price;
  await movePrice(p, (target / now - 1) * 100);
  await moveChainlink(p, (await poolPrice(p)).price / now);
}
/** The pool to Chainlink's price, as arbitrageurs keep it (a swap or two at its active liquidity). */
async function alignPool(p: Pool) {
  for (let i = 0; i < 4; i++) {
    const [, link] = await client.readContract({ address: CORE.priceFeeds, abi: priceFeedsAbi, functionName: "pairTick", args: [p.key.currency0, p.key.currency1] });
    const [, tick] = await client.readContract({ address: CORE.rules, abi: rulesAbi, functionName: "poolState", args: [p.index] });
    const gap = Number(link) - Number(tick);
    if (Math.abs(gap) <= 5) return;
    // the base's price in quote is 1.0001^tick when the base is token0, and its inverse otherwise
    await movePrice(p, (1.0001 ** ((p.baseIs0 ? 1 : -1) * gap) - 1) * 100);
  }
}

/** Sell token0 (or token1) until the pool's price has moved by `pct` (negative: down), at its active liquidity. */
async function movePrice(p: Pool, pct: number) {
  const [sqrtX96, , L] = await client.readContract({ address: CORE.rules, abi: rulesAbi, functionName: "poolState", args: [p.index] });
  const sp = Number(sqrtX96) / 2 ** 96;
  const down = (pct < 0) === p.baseIs0; // the base's price falls when token0 is sold, if the base is token0
  const target = sp * Math.sqrt(down ? 1 - Math.abs(pct) / 100 : 1 + Math.abs(pct) / 100);
  const raw = down ? Number(L) * (1 / target - 1 / sp) : Number(L) * (target - sp);
  const amountIn = BigInt(Math.ceil(raw / (1 - p.key.fee / 1e6)));
  const tokIn = down ? p.token0 : p.token1;
  if (!tokIn.native) {
    await write(TRADER, { address: tokIn.address, abi: testTokenAbi, functionName: "mint", args: [TRADER, amountIn] });
    await write(TRADER, { address: tokIn.address, abi: testTokenAbi, functionName: "approve", args: [CORE.swapRouter, maxUint256] });
  }
  const deadline = (await client.getBlock()).timestamp + 600n;
  await write(TRADER, { address: CORE.swapRouter, abi: routerAbi, functionName: "swapExactTokensForTokens", args: [amountIn, 0n, down, p.key, "0x", TRADER, deadline], value: tokIn.native ? amountIn : 0n });
}

/** Ask for a playbook, check its review link, send it from the LP, and return the new vault and the answer. */
async function open(body: Record<string, unknown>, label: string) {
  const r = await post("/api/v1/playbooks/prepare", body);
  check(r.status === 200 && r.body.ok, `${label}: the API prepares it (${r.status}${r.body.errors ? " " + JSON.stringify(r.body.errors) : ""})`);
  if (r.status !== 200) return null;
  const b = r.body;
  const link = decodeReview(String(b.review?.fullUrl ?? b.review?.url ?? "").split("#")[1] ?? "");
  const rv = "error" in link ? null : reviewCalls(link.payload, LP);
  const last = rv?.steps.at(-1);
  check(!!rv && rv.problems.length === 0 && rv.steps.every((s) => s.kind !== "unknown" && s.problems.length === 0) && last?.kind === "openPlaybook", `${label}: its review link reads every call as safe, ending with the playbook`, rv?.steps.map((s) => [s.kind, s.problems]));
  check(!!last && last.lines.filter((l) => l.startsWith("Strategy ")).length === (body.strategies as unknown[]).length && last.lines.some((l) => l.includes(AGENT) && l.includes("never while the live one is acting")), `${label}: the page lists every strategy and what the agent may do, from the call itself`, last?.lines);
  const approvals = rv?.steps.filter((s) => s.kind === "approve") ?? [];
  check(approvals.every((s) => s.lines.some((l) => l.startsWith("Spender: PlaybookFactory")) && !s.lines.some((l) => l.includes("unlimited"))), `${label}: approvals go to the PlaybookFactory, for exact amounts only`, approvals.map((s) => s.lines));

  const p = POOLS.find((q) => q.index === body.pool)!;
  const before = await Promise.all([bal(p.token0, LP), bal(p.token1, LP)]);
  let rc: Awaited<ReturnType<typeof send>> | undefined;
  for (const t of b.transactions as { to: Hex; data: Hex; value: string }[]) rc = await send(LP, t.to, t.data, BigInt(t.value));
  const vault = vaultFromLogs(rc!.logs as never);
  check(!!vault, `${label}: the create transaction names the new vault (VaultCreated)`);
  if (!vault) return null;
  const after = await Promise.all([bal(p.token0, LP), bal(p.token1, LP)]);
  for (const [k, t] of [p.token0, p.token1].entries()) {
    const paid = human(before[k] - after[k], t.decimals) - (t.native ? 0.01 : 0); // native ETH also paid gas
    const atMost = b.deposit[t.symbol].atMost as number;
    check(paid <= atMost + 1e-9, `${label}: ${t.symbol}: the wallet paid no more than the most it agreed to (${paid.toFixed(6)} of ${atMost.toFixed(6)})`);
    check((await bal(t, vault)) === 0n, `${label}: ${t.symbol}: nothing is left lying in the vault (the order took it or it went back)`);
    if (!t.native) check((await client.readContract({ address: t.address, abi: testTokenAbi, functionName: "allowance", args: [LP, CORE.playbookFactory!] })) === 0n, `${label}: ${t.symbol}: no allowance to the factory is left over`);
  }
  const owner = await client.readContract({ address: vault, abi: playbookVaultAbi, functionName: "owner" });
  const agent = await client.readContract({ address: vault, abi: playbookVaultAbi, functionName: "agent" });
  check(owner === LP && agent === AGENT, `${label}: the LP owns the vault and the agent is the one named`);
  return { vault, b, p };
}

async function main() {
  if (!CORE.playbookFactory) throw new Error("no playbookFactory in the synced deployment: deploy it to the fork and sync first");
  await client.request({ method: "anvil_impersonateAccount" as never, params: [LP] as never });
  await client.request({ method: "anvil_impersonateAccount" as never, params: [STRANGER] as never });
  await client.request({ method: "anvil_setBalance" as never, params: [LP, "0x56BC75E2D63100000"] as never });
  await client.request({ method: "anvil_setBalance" as never, params: [STRANGER, "0x56BC75E2D63100000"] as never });
  await write(LP, { address: CORE.faucet, abi: faucetAbi, functionName: "drip" });

  const weth = POOLS.find((p) => p.name === "WETH_USDC_3000")!;
  const eth = POOLS.find((p) => p.name === "ETH_USDC_3000")!;
  await freshFeeds([weth.token0, weth.token1, eth.token0]);
  for (const p of [weth, eth]) await alignPool(p);
  const price = (await poolPrice(weth)).price;
  check((await poolPrice(weth)).nearChainlink && (await poolPrice(eth)).nearChainlink, "the test pools are on Chainlink's price (fork feeds kept fresh)");
  const exit = { trigger: { kind: "leave" }, actions: [{ kind: "withdraw", pct: 100 }] };
  const tightStop = { trigger: { kind: "price", price: +(price * 0.995).toFixed(2) }, actions: [{ kind: "withdraw", pct: 100 }, { kind: "convert", to: "quote" }] };
  const trail = { trigger: { kind: "trail", trailPct: 3 }, actions: [{ kind: "withdraw", pct: 100 }, { kind: "convert", to: "quote" }] };
  const base = { pool: weth.index, owner: LP, agent: AGENT, amount: { token: "quote", amount: 1000 }, range: { lowPct: -5, highPct: 5 }, cooldownMinutes: 30, maxSwitchesPerDay: 4 };

  console.log("refusals");
  let r = await post("/api/v1/playbooks/prepare", { ...base, strategies: [{ down: exit }] });
  check(r.status === 400 && r.body.errors.some((e: { path: string }) => e.path === "strategies"), "a book of one strategy is refused (no choice to make)");
  r = await post("/api/v1/playbooks/prepare", { ...base, strategies: [{ down: exit }, { down: { trigger: { kind: "leave" }, actions: [{ kind: "move" }] }, plan: { where: "wait", returnTo: "same", back: { up: { trigger: { kind: "price", backIn: true }, actions: [{ kind: "move" }] } } } }] });
  check(r.status === 422 && r.body.errors.some((e: { path: string }) => e.path === "strategies[1].plan"), "a strategy that moves the money to another pool is refused, naming it", r.body.errors);
  r = await post("/api/v1/playbooks/prepare", { ...base, strategies: [{ down: exit }, { down: { ...exit, repeat: true } }] });
  check(r.status >= 400 && r.body.errors.length > 0 && r.body.errors.every((e: { path: string }) => e.path.startsWith("strategies[1]")), "a strategy the contract would not accept (repeat a full exit) is refused, naming which one", r.body.errors);
  r = await post("/api/v1/playbooks/prepare", { ...base, agent: undefined, cooldownMinutes: 5, maxSwitchesPerDay: 30, strategies: [{ down: exit }, { down: trail }] });
  const paths = (r.body.errors ?? []).map((e: { path: string }) => e.path);
  check(r.status === 400 && ["agent", "cooldownMinutes", "maxSwitchesPerDay"].every((k) => paths.includes(k)), "a missing agent, a cooldown under 10 minutes and too many switches a day are each named", paths);

  console.log("\na playbook in WETH/USDC: exit on leaving the range, a tight stop, a trailing stop");
  const one = await open({ ...base, strategies: [{ down: exit }, { down: tightStop }, { down: trail }] }, "open");
  if (!one) throw new Error("could not open the playbook");
  const { vault, b } = one;
  check(b.book.length === 3 && b.book.every((s: { explain: string[] }) => s.explain.length > 0), "the answer explains every strategy in words");
  const orderId = await client.readContract({ address: vault, abi: playbookVaultAbi, functionName: "orderId" });

  let s = (await get(`/api/v1/playbooks/${vault}`)).body;
  check(s.ok && s.open && s.live.index === 0 && s.owner === LP && s.agent === AGENT, "reading it: open, strategy 0 live, the LP's, with the agent named", s);
  check(s.agentNow.canSwitch === false && s.agentNow.why.some((w: string) => w.startsWith("cooling down")), "the agent must first wait out the cooldown", s.agentNow);
  const held0 = s.position as Record<string, number>;
  check(Math.abs(held0.USDC - b.deposit.USDC.expected) / b.deposit.USDC.expected < 0.01, `the position holds what was deposited (${held0.USDC} USDC)`);

  r = await post("/api/v1/playbooks/switch", { vault, to: 1 });
  check(r.status === 409 && r.body.errors.some((e: { message: string }) => e.message.startsWith("cooling down")), "a switch before the cooldown is refused, saying until when", r.body.errors);
  check((await revertOf(AGENT, { address: vault, abi: playbookVaultAbi, functionName: "switchTo", args: [1] })).includes("CoolingDown"), "and the vault itself refuses it (CoolingDown)");

  await later(30 * 60 + 1);
  check((await revertOf(STRANGER, { address: vault, abi: playbookVaultAbi, functionName: "switchTo", args: [1] })).includes("NotAgent"), "anyone but the agent is refused (NotAgent)");
  check((await revertOf(AGENT, { address: vault, abi: playbookVaultAbi, functionName: "switchTo", args: [3] })).includes("UnknownStrategy"), "a strategy outside the book is refused (UnknownStrategy)");
  for (const fn of ["sweep", "cancel"] as const) {
    const args = fn === "sweep" ? [weth.token1.address, AGENT] : [AGENT];
    check((await revertOf(AGENT, { address: vault, abi: playbookVaultAbi, functionName: fn, args })).includes("NotOwner"), `the agent cannot ${fn} the vault (NotOwner)`);
  }
  const lpBefore = await Promise.all([bal(weth.token0, LP), bal(weth.token1, LP)]);
  let out = "";
  try {
    out = agentScript("switch", vault, "1", "--why", "volatility is up: tighten the stop");
  } catch (e) {
    out = String((e as { stderr?: string }).stderr ?? e);
  }
  check(/switched to strategy 1/.test(out), "the agent script switches with the agent's own key", out.slice(0, 400));
  s = (await get(`/api/v1/playbooks/${vault}`)).body;
  check(s.live.index === 1 && s.liveRule.join(" ") === s.book[1].explain.join(" "), "strategy 1 is live, and the live rule is exactly the book's", { live: s.live, rule: s.liveRule });
  const lpAfter = await Promise.all([bal(weth.token0, LP), bal(weth.token1, LP)]);
  check(lpAfter[0] === lpBefore[0] && lpAfter[1] === lpBefore[1], "no token of the LP moved in the switch");
  check(Math.abs(s.position.USDC - held0.USDC) < 1e-9 && Math.abs(s.position.WETH - held0.WETH) < 1e-12, "the position is the same after the switch");
  check(s.agentNow.leftToday === 3, "one of the day's switches is used", s.agentNow);

  console.log("\nthe tight stop triggers: the agent cannot switch away from it, a keeper runs it, the owner collects");
  await later(30 * 60 + 1);
  await marketTo(weth, price * 0.99); // the market falls 1%: past the stop at -0.5%
  s = (await get(`/api/v1/playbooks/${vault}`)).body;
  check(s.acting?.lower === true, "after a 1% fall the live stop is true (acting)", { acting: s.acting, pool: await poolPrice(weth) });
  check(s.agentNow.canSwitch === false && s.agentNow.why.length === 1 && s.agentNow.why[0].startsWith("the live strategy is acting"), "the only thing keeping the agent from switching is the stop that triggered", s.agentNow);
  r = await post("/api/v1/playbooks/switch", { vault, to: 0 });
  check(r.status === 409 && r.body.errors.some((e: { message: string }) => e.message.startsWith("the live strategy is acting")), "the API refuses the switch, saying why");
  check((await revertOf(AGENT, { address: vault, abi: playbookVaultAbi, functionName: "switchTo", args: [0] })).includes("StrategyActing"), "and so does the vault (StrategyActing), whatever the agent sends");
  const can = await client.readContract({ address: CORE.rules, abi: rulesAbi, functionName: "canExecute", args: [CORE.conditionalOrders, orderId, false] });
  check(can, "a keeper can run the stop now");
  await write(TRADER, { address: CORE.conditionalOrders, abi: conditionalOrdersAbi, functionName: "execute", args: [orderId, false] });
  s = (await get(`/api/v1/playbooks/${vault}`)).body;
  const worth = (h: Record<string, number>) => (h.WETH ?? 0) * price * 0.99 + (h.USDC ?? 0);
  check(s.open === false && !s.heldInVault.WETH && worth(s.heldInVault) > worth(held0) * 0.97, "the stop closed the position, sold the WETH, and the USDC waits in the vault for the owner", { held: s.heldInVault, before: held0 });
  const lpTokens = await Promise.all([bal(weth.token0, LP), bal(weth.token1, LP)]);
  await write(LP, { address: vault, abi: playbookVaultAbi, functionName: "cancel", args: [LP] });
  const got = { WETH: human((await bal(weth.token0, LP)) - lpTokens[0], 18), USDC: human((await bal(weth.token1, LP)) - lpTokens[1], 6) };
  check(Math.abs(got.WETH - (s.heldInVault.WETH ?? 0)) < 1e-12 && Math.abs(got.USDC - (s.heldInVault.USDC ?? 0)) < 1e-6, `the owner takes it all out (${got.WETH.toFixed(6)} WETH, ${got.USDC.toFixed(2)} USDC)`);
  check((await bal(weth.token1, vault)) === 0n && (await bal(weth.token0, vault)) === 0n, "the vault is empty");

  console.log("\na playbook with native ETH: the owner takes over");
  await alignPool(eth); // the ETH/USD feed moved with the WETH market above: arbitrage brings this pool along
  const ethBefore = await client.getBalance({ address: LP });
  const two = await open({ ...base, pool: eth.index, amount: { token: "base", amount: 0.5 }, strategies: [{ down: exit }, { down: trail }] }, "ETH");
  if (!two) throw new Error("could not open the ETH playbook");
  const v2 = two.vault;
  await write(LP, { address: v2, abi: playbookVaultAbi, functionName: "ownerSwitch", args: [1] });
  check((await get(`/api/v1/playbooks/${v2}`)).body.live.index === 1, "the owner switches at once, with no cooldown");
  const own = { expiry: Number((await client.getBlock()).timestamp) + 60 * 86400, keeperFeeBps: 0, maxSlippage: 10, lower: (await client.readContract({ address: v2, abi: playbookVaultAbi, functionName: "book" }))[0].lower, upper: 0n, condition: ZERO as Hex };
  await write(LP, { address: v2, abi: playbookVaultAbi, functionName: "ownerSetRule", args: [own] });
  s = (await get(`/api/v1/playbooks/${v2}`)).body;
  check(s.agent === ZERO && s.live.index === null && s.agentNow.why.some((w: string) => w.startsWith("no agent")), "setting a rule by hand takes the agent off, and the read says so", { agent: s.agent, live: s.live, why: s.agentNow.why });
  r = await post("/api/v1/playbooks/switch", { vault: v2, to: 0 });
  check(r.status === 409, "the API refuses the agent's switch");
  await write(LP, { address: v2, abi: playbookVaultAbi, functionName: "cancel", args: [LP] });
  const ethBack = human(ethBefore - (await client.getBalance({ address: LP })), 18);
  check(ethBack < 0.02, `cancel gives the owner back their ETH (all but ${ethBack.toFixed(4)} ETH of gas)`);
  check((await client.getBalance({ address: v2 })) === 0n && (await bal(eth.token1, v2)) === 0n, "the ETH vault is empty");

  console.log("\nreading refusals");
  let g = await get(`/api/v1/playbooks/${STRANGER}`);
  check(g.status === 404, "an address that is not a vault is a 404");
  g = await get(`/api/v1/playbooks/${CORE.rules}`);
  check(g.status === 404, "a contract that is not one of the factory's vaults is a 404");
  g = await get(`/api/v1/playbooks/not-an-address`);
  check(g.status === 400 && g.body.errors[0].path === "vault", "a malformed address names the field");
  r = await post("/api/v1/playbooks/switch", { vault, to: 9 });
  check(r.status >= 400 && r.status < 500, "a switch to a strategy outside the book is refused");

  console.log(failures ? `\n${failures} FAILED` : "\nall passed");
  process.exit(failures ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
