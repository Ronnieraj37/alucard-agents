// The agent's side of a playbook (built during ETHGlobal Agentic Markets): read a vault, and switch its position to
// another strategy of the book with the agent's own key. The agent decides when and why (with research, replays,
// whatever it trusts); this script only reads, checks the vault's limits, simulates, and sends switchTo.
//
//   RPC_URL=https://... npx tsx scripts/playbook-agent.ts status <vault>
//   AGENT_PRIVATE_KEY=0x... RPC_URL=https://... npx tsx scripts/playbook-agent.ts switch <vault> <to> [--why "reason"]
//
// The key never leaves this machine. The vault lets this key do one thing: switch between the owner's approved
// strategies, after the cooldown, within the daily limit, and never while the live strategy is acting.
import { createWalletClient, http, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { CHAIN, rpcUrl } from "../lib/chain";
import { withHeadroom } from "../lib/gas";
import { client } from "../lib/agent/core";
import { knownVault, prepareSwitch, readPlaybook } from "../lib/agent/playbook";

const [cmd, vaultArg, toArg] = process.argv.slice(2);
const flag = (name: string) => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
};

function show(s: Awaited<ReturnType<typeof readPlaybook>>) {
  console.log(`vault ${s.vault}  owner ${s.owner}  agent ${s.agent}`);
  console.log(`pool ${"name" in s.pool ? s.pool.name : s.pool.index}  order ${s.orderId}  ${s.open ? "open" : "closed"}  expires ${new Date(s.expiry * 1000).toISOString().slice(0, 10)}`);
  if (s.position) console.log(`position: ${Object.entries(s.position).map(([k, v]) => `${v.toPrecision(6)} ${k}`).join(", ")}`);
  if (Object.keys(s.heldInVault).length) console.log(`waiting in the vault for the owner: ${Object.entries(s.heldInVault).map(([k, v]) => `${v} ${k}`).join(", ")}`);
  for (const b of s.book) console.log(`${b.live ? " ->" : "   "} ${b.index}: ${b.explain.join(" ") || "no step"}`);
  if (s.live.index === null) console.log(`    live: the owner's own rule: ${s.liveRule.join(" ")}`);
  const a = s.agentNow;
  console.log(a.canSwitch ? `the agent may switch now (${a.leftToday} left today)` : `the agent may not switch now: ${a.why.join("; ")}`);
}

async function main() {
  if (!cmd || !vaultArg || !["status", "switch"].includes(cmd)) {
    console.log("usage: playbook-agent.ts status <vault> | switch <vault> <to> [--why \"reason\"]");
    process.exit(2);
  }
  const v = await knownVault(vaultArg);
  if ("problems" in v) throw new Error(v.problems.map((p) => p.message).join("; "));
  if (cmd === "status") return show(await readPlaybook(v.vault));

  const key = process.env.AGENT_PRIVATE_KEY as Hex | undefined;
  if (!key) throw new Error("set AGENT_PRIVATE_KEY: the key of the vault's agent");
  const account = privateKeyToAccount(key);
  const to = Number(toArg);
  const why = flag("--why"); // printed with the result for your own log; it is not stored on-chain
  const out = await prepareSwitch(v.vault, to);
  if ("problems" in out) throw new Error(`not now: ${(out.problems ?? []).map((p) => p.message).join("; ")}`);
  if (out.from.toLowerCase() !== account.address.toLowerCase()) throw new Error(`this key is ${account.address}; the vault's agent is ${out.from}`);
  const tx = out.transactions[0];
  const wallet = createWalletClient({ account, chain: CHAIN, transport: http(process.env.RPC_URL ?? rpcUrl()) });
  const gas = await client().estimateGas({ account: account.address, to: tx.to, data: tx.data as Hex });
  const hash = await wallet.sendTransaction({ to: tx.to, data: tx.data as Hex, gas: withHeadroom(gas), chain: CHAIN });
  const rc = await client().waitForTransactionReceipt({ hash });
  if (rc.status !== "success") throw new Error(`reverted: ${hash}`);
  console.log(`switched to strategy ${to}: ${hash}`);
  if (why) console.log(`why: ${why}`);
  show(await readPlaybook(v.vault));
}

main().catch((e) => {
  console.error((e as Error).message);
  process.exit(1);
});
