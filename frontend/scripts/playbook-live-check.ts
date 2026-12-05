// Playbooks on a LIVE testnet (built during ETHGlobal Agentic Markets): the deployed PlaybookFactory, driven through the
// same handlers the HTTP API runs, signed by a real owner key and a freshly made agent key. It checks what an LP would:
// the review link reads every call, opening takes no more than agreed, the agent can switch after the cooldown and do
// nothing else, the owner switches at once, removes the agent, and gets everything back. It cleans up after itself:
// the playbook is closed, and the agent's unused gas goes back to the owner.
//
//   CHAIN=sepolia  LP_PRIVATE_KEY=0x... SEPOLIA_RPC=https://... npx tsx scripts/playbook-live-check.ts
//   CHAIN=unichain LP_PRIVATE_KEY=0x... npx tsx scripts/playbook-live-check.ts
//
// It waits out the vault's 10-minute minimum cooldown in real time. Test tokens are minted (open-mint); the agent gets
// a little ETH for one switch. It refuses a local RPC (use playbook-fork-check.ts there).
import { execFileSync } from "node:child_process";
import { createWalletClient, getAddress, http, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { CHAIN, CHAIN_ID, rpcUrl } from "../lib/chain";
import { withHeadroom } from "../lib/gas";
import { playbookFactoryAbi, playbookVaultAbi, testTokenAbi } from "../lib/generated/abis";
import { CORE, POOLS } from "../lib/pools";
import { client as makeClient } from "../lib/agent/core";
import { playbookPrepare, playbookRead, playbookSwitch, withReview } from "../lib/agent/handlers";
import { vaultFromLogs } from "../lib/agent/playbook";
import { decodeReview, encodeReview, reviewCalls } from "../lib/review";

const RPC = rpcUrl();
if (/127\.0\.0\.1|localhost/.test(RPC)) throw new Error("live testnets only: use playbook-fork-check.ts on a fork");
const rawKey = process.env.LP_PRIVATE_KEY?.trim();
if (!rawKey) throw new Error("set LP_PRIVATE_KEY: the owner's key (testnet only)");
const LP = privateKeyToAccount((rawKey.startsWith("0x") ? rawKey : `0x${rawKey}`) as Hex);
const agentKey = generatePrivateKey(); // a new agent for this run: it holds only the gas for one switch
const AGENT = privateKeyToAccount(agentKey);
const STRANGER = getAddress("0x00000000000000000000000000000000000b0b17");
const ZERO = "0x0000000000000000000000000000000000000000";
const client = makeClient();
const lpWallet = createWalletClient({ account: LP, chain: CHAIN, transport: http(RPC) });
const agentWallet = createWalletClient({ account: AGENT, chain: CHAIN, transport: http(RPC) });

let failures = 0;
const check = (ok: boolean, what: string, detail?: unknown) => {
  console.log(`${ok ? "  ok  " : "  FAIL"} ${what}`);
  if (!ok) {
    failures++;
    if (detail !== undefined) console.log("      ", JSON.stringify(detail, (_, v) => (typeof v === "bigint" ? v.toString() : v)).slice(0, 700));
  }
};
const explorer = (h: string) => `${CHAIN.blockExplorers?.default.url}/tx/${h}`;

/** An estimate right after a confirmed transaction can reach a node behind by a block: ask again before giving up. */
async function estimate(req: { account: Hex; to: Hex; data: Hex; value: bigint }) {
  for (let i = 0; ; i++) {
    try {
      return await client.estimateGas(req);
    } catch (e) {
      if (i >= 4) throw e;
      await sleep(3000);
    }
  }
}

async function sendRaw(w: typeof lpWallet, to: Hex, data: Hex, value = 0n) {
  const from = w.account!.address;
  const gas = await estimate({ account: from, to, data, value });
  const hash = await w.sendTransaction({ to, data, value, gas: withHeadroom(gas), chain: CHAIN });
  const rc = await client.waitForTransactionReceipt({ hash });
  if (rc.status !== "success") throw new Error(`reverted: ${explorer(hash)}`);
  return rc;
}
async function write(w: typeof lpWallet, req: { address: Hex; abi: readonly unknown[]; functionName: string; args?: readonly unknown[] }) {
  const gas = await client.estimateContractGas({ ...(req as object), account: w.account!.address } as never);
  const hash = await w.writeContract({ ...(req as object), chain: CHAIN, gas: withHeadroom(gas) } as never);
  const rc = await client.waitForTransactionReceipt({ hash });
  if (rc.status !== "success") throw new Error(`reverted: ${req.functionName} ${explorer(hash)}`);
  return rc;
}
async function revertOf(from: Hex, req: { address: Hex; abi: readonly unknown[]; functionName: string; args?: readonly unknown[] }) {
  try {
    await client.simulateContract({ ...(req as object), account: from } as never);
    return "";
  } catch (e) {
    return (e as Error).message;
  }
}
const bal = (t: Hex, who: Hex) => client.readContract({ address: t, abi: testTokenAbi, functionName: "balanceOf", args: [who] });
const read = async (vault: Hex) => (await playbookRead({ vault })).body as Record<string, any>;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main() {
  if (!CORE.playbookFactory) throw new Error(`no PlaybookFactory on chain ${CHAIN_ID}: deploy it and run npm run sync`);
  const p = POOLS.find((q) => q.name === "WETH_USDC_3000")!;
  console.log(`chain ${CHAIN_ID}, factory ${CORE.playbookFactory}, pool ${p.name} (${p.index})`);
  console.log(`owner ${LP.address}, agent ${AGENT.address} (new for this run)`);

  // test tokens for the owner (open-mint), and gas for the agent's one switch
  for (const t of [p.token0, p.token1]) {
    const want = 10n ** BigInt(t.decimals) * (t.symbol === "USDC" ? 10_000n : 10n);
    if ((await bal(t.address, LP.address)) < want) await write(lpWallet, { address: t.address, abi: testTokenAbi, functionName: "mint", args: [LP.address, want] });
  }
  const fee = (await client.estimateFeesPerGas()).maxFeePerGas ?? (await client.getGasPrice());
  const agentGas = fee * 3_000_000n; // a switch with room to spare
  await sendRaw(lpWallet, AGENT.address, "0x", agentGas);

  const price = ((await (await import("../lib/agent/handlers")).pools()).body.pools as { index: number; price: number }[]).find((q) => q.index === p.index)!.price;
  const exit = { trigger: { kind: "leave" }, actions: [{ kind: "withdraw", pct: 100 }] };
  const stop = { trigger: { kind: "price", price: +(price * 0.9).toFixed(2) }, actions: [{ kind: "withdraw", pct: 100 }, { kind: "convert", to: "quote" }] };
  const req = { pool: p.index, owner: LP.address, agent: AGENT.address, amount: { token: "quote", amount: 50 }, range: { lowPct: -5, highPct: 5 }, cooldownMinutes: 10, maxSwitchesPerDay: 3, strategies: [{ down: exit }, { down: stop }] };

  console.log("\nopening");
  const r = await withReview(await playbookPrepare(req), "https://alucard.example", "playbook", req);
  const b = r.body as Record<string, any>;
  check(r.status === 200 && b.ok, "the API prepares the playbook (200)", b.errors ?? b);
  if (r.status !== 200) throw new Error("cannot go on");
  const decoded = decodeReview(encodeReview(b.chainId, b.from, b.transactions));
  const review = "payload" in decoded ? reviewCalls(decoded.payload, LP.address) : { steps: [], problems: [decoded.error] };
  check(review.problems.length === 0 && review.steps.at(-1)?.kind === "openPlaybook", "its review link reads every call, ending with the playbook", review.problems);
  check(b.transactions.slice(0, -1).every((t: { to: string }) => [p.token0.address, p.token1.address].map((a) => a.toLowerCase()).includes(t.to.toLowerCase())), "the calls before it are token approvals");

  const before = await Promise.all([bal(p.token0.address, LP.address), bal(p.token1.address, LP.address)]);
  let createGas = 0n;
  let vault: Hex | null = null;
  for (const t of b.transactions as { to: Hex; data: Hex; value: string }[]) {
    const rc = await sendRaw(lpWallet, t.to, t.data, BigInt(t.value));
    if (t.to.toLowerCase() === CORE.playbookFactory.toLowerCase()) {
      createGas = rc.gasUsed;
      vault = vaultFromLogs(rc.logs as never);
      console.log(`       opened in ${explorer(rc.transactionHash)}`);
    }
  }
  check(!!vault, "the create transaction names the new vault");
  if (!vault) throw new Error("no vault");
  console.log(`       vault ${vault}, opening used ${createGas} gas`);
  check((await client.getCode({ address: vault }))?.length === 2 + 45 * 2, "the vault is a 45-byte clone");
  const vaults = await client.readContract({ address: CORE.playbookFactory, abi: playbookFactoryAbi, functionName: "vaultsOf", args: [LP.address] });
  check(vaults.map((v) => v.toLowerCase()).includes(vault.toLowerCase()), "the factory lists it as the owner's");
  const after = await Promise.all([bal(p.token0.address, LP.address), bal(p.token1.address, LP.address)]);
  for (const [i, t] of [p.token0, p.token1].entries()) {
    const paid = before[i] - after[i];
    const most = BigInt(Math.ceil(b.deposit[t.symbol].atMost * 10 ** t.decimals)) + 1n;
    check(paid <= most, `${t.symbol}: the owner paid no more than the most agreed (${Number(paid) / 10 ** t.decimals} of ${b.deposit[t.symbol].atMost})`);
    check((await bal(t.address, vault)) === 0n, `${t.symbol}: nothing is left lying in the vault`);
    const left = await client.readContract({ address: t.address, abi: testTokenAbi, functionName: "allowance", args: [LP.address, CORE.playbookFactory] });
    check(left === 0n, `${t.symbol}: no allowance to the factory is left over`);
  }

  let s = await read(vault);
  check(s.ok && s.open && s.live.index === 0 && s.owner === LP.address && s.agent === AGENT.address, "reading it: open, strategy 0 live, the owner's, the agent named", s);
  check(s.agentNow.canSwitch === false && s.agentNow.why.some((w: string) => w.startsWith("cooling down")), "the agent must first wait out the cooldown", s.agentNow);
  const held0 = s.position as Record<string, number>;

  console.log("\nwhat the agent cannot do");
  const sw = await playbookSwitch({ vault, to: 1 });
  check(sw.status === 409, "the API refuses a switch before the cooldown", sw.body);
  check((await revertOf(AGENT.address, { address: vault, abi: playbookVaultAbi, functionName: "switchTo", args: [1] })).includes("CoolingDown"), "and the vault refuses it (CoolingDown)");
  check((await revertOf(STRANGER, { address: vault, abi: playbookVaultAbi, functionName: "switchTo", args: [1] })).includes("NotAgent"), "a stranger cannot switch (NotAgent)");
  for (const fn of ["sweep", "cancel", "setAgent", "ownerSwitch"] as const) {
    const args = fn === "sweep" ? [p.token1.address, AGENT.address] : fn === "ownerSwitch" ? [1] : [AGENT.address];
    check((await revertOf(AGENT.address, { address: vault, abi: playbookVaultAbi, functionName: fn, args })).includes("NotOwner"), `the agent cannot ${fn} (NotOwner)`);
  }
  check((await revertOf(STRANGER, { address: vault, abi: playbookVaultAbi, functionName: "initialize", args: [STRANGER, STRANGER, 600, 24, []] })).includes("AlreadyInitialized"), "nobody can set the vault up again (AlreadyInitialized)");

  const until = Number(s.agentNow.nextSwitchAt);
  for (;;) {
    const now = Number((await client.getBlock()).timestamp);
    if (now > until + 2) break;
    console.log(`       waiting out the cooldown: ${until + 3 - now} s`);
    await sleep(Math.min(60, until + 3 - now) * 1000);
  }

  console.log("\nthe agent switches with its own key");
  const lpBefore = await Promise.all([bal(p.token0.address, LP.address), bal(p.token1.address, LP.address)]);
  let out = "";
  try {
    out = execFileSync("npx", ["tsx", "scripts/playbook-agent.ts", "switch", vault, "1", "--why", "live check"], { env: { ...process.env, AGENT_PRIVATE_KEY: agentKey }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  } catch (e) {
    out = String((e as { stderr?: string }).stderr ?? e);
  }
  check(/switched to strategy 1/.test(out), "the agent script switches", out.slice(0, 500));
  console.log(`       ${(out.match(/switched to strategy 1: (0x[0-9a-f]+)/)?.[1] ?? "").replace(/^0x/, explorer("0x"))}`);
  s = await read(vault);
  check(s.live.index === 1 && s.liveRule.join(" ") === s.book[1].explain.join(" "), "strategy 1 is live, exactly as the book says", { live: s.live, rule: s.liveRule });
  check(s.agentNow.leftToday === 2 && s.agentNow.canSwitch === false, "one switch of three used today, and the cooldown runs again", s.agentNow);
  const lpAfter = await Promise.all([bal(p.token0.address, LP.address), bal(p.token1.address, LP.address)]);
  check(lpAfter[0] === lpBefore[0] && lpAfter[1] === lpBefore[1], "no token of the owner moved in the switch");
  check(Object.keys(held0).every((k) => Math.abs(s.position[k] - held0[k]) <= Math.abs(held0[k]) * 1e-9), "the position is the same after the switch");

  console.log("\nthe owner takes over");
  await write(lpWallet, { address: vault, abi: playbookVaultAbi, functionName: "ownerSwitch", args: [0] });
  s = await read(vault);
  check(s.live.index === 0, "the owner switches back at once, inside the agent's cooldown");
  await write(lpWallet, { address: vault, abi: playbookVaultAbi, functionName: "setAgent", args: [ZERO] });
  s = await read(vault);
  check(s.agent === ZERO, "the owner removes the agent");
  check((await revertOf(AGENT.address, { address: vault, abi: playbookVaultAbi, functionName: "switchTo", args: [1] })).includes("NotAgent"), "the old agent can no longer switch (NotAgent)");
  const preCancel = await Promise.all([bal(p.token0.address, LP.address), bal(p.token1.address, LP.address)]);
  await write(lpWallet, { address: vault, abi: playbookVaultAbi, functionName: "cancel", args: [LP.address] });
  const back = await Promise.all([bal(p.token0.address, LP.address), bal(p.token1.address, LP.address)]);
  for (const [i, t] of [p.token0, p.token1].entries()) {
    const got = Number(back[i] - preCancel[i]) / 10 ** t.decimals;
    check(Math.abs(got - (held0[t.symbol] ?? 0)) <= Math.max(1e-9, (held0[t.symbol] ?? 0) * 0.001), `${t.symbol}: cancel gives the owner the position back (${got} of ${held0[t.symbol] ?? 0})`);
    check((await bal(t.address, vault)) === 0n, `${t.symbol}: the vault is empty`);
  }
  s = await read(vault);
  check(s.open === false, "the playbook reads as closed");

  // the agent's unused gas goes back
  const left = await client.getBalance({ address: AGENT.address });
  const cost = fee * 21_000n * 3n; // room for an L2's L1 data fee (Unichain), which the gas price does not show
  if (left > cost) {
    await agentWallet
      .sendTransaction({ to: LP.address, value: left - cost, gas: 21_000n, maxFeePerGas: fee, maxPriorityFeePerGas: fee / 10n || 1n, chain: CHAIN })
      .then((h) => client.waitForTransactionReceipt({ hash: h }))
      .catch((e: Error) => console.log(`       the agent's leftover gas stays with it: ${e.message.split("\n")[0]}`));
  }

  console.log(failures ? `\n${failures} failed` : "\nall passed");
  process.exit(failures ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
