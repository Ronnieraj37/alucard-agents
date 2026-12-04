// Connects to the Alucard MCP server with the official MCP client and checks what an agent would see.
// BASE=http://localhost:3000 node scripts/mcp-check.mjs  (needs the backtest engine too: npm run dev:api)
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const BASE = process.env.BASE ?? "http://localhost:3000";
let failed = 0;
const check = (name, cond, detail) => {
  console.log(`${cond ? "ok  " : "FAIL"} ${name}`);
  if (!cond) (failed++, console.log("     ", JSON.stringify(detail).slice(0, 500)));
};
const client = new Client({ name: "alucard-check", version: "1.0.0" });
await client.connect(new StreamableHTTPClientTransport(new URL(BASE + "/api/mcp")));
check("the server gives instructions", /check_strategy/.test(client.getInstructions() ?? ""), client.getInstructions());

const { tools } = await client.listTools();
const names = tools.map((t) => t.name).sort();
check("eight tools", JSON.stringify(names) === JSON.stringify(["check_strategy", "get_strategy_format", "list_pools", "prepare_migrate_position", "prepare_open_position", "replay_strategy", "run_research", "verify_research_report"]), names);
check("every tool says it only reads", tools.every((t) => t.annotations?.readOnlyHint === true), tools.map((t) => t.annotations));

const call = async (name, args) => {
  const r = await client.callTool({ name, arguments: args });
  return { isError: !!r.isError, j: r.structuredContent ?? JSON.parse(r.content[0].text) };
};
let r = await call("get_strategy_format", {});
check("the format lists every condition", r.j.format.strategy.triggerKinds.length === 9, r.j);

r = await call("list_pools", {});
check("pools with prices", !r.isError && r.j.pools.length > 0 && r.j.pools.every((p) => p.price > 0), r.j);

const strategy = { down: { trigger: { kind: "leave" }, actions: [{ kind: "withdraw", pct: 100 }] } };
r = await call("check_strategy", { pool: 1, strategy });
check("check accepts a valid strategy", !r.isError && r.j.contractAccepts === true && r.j.explain.length === 1, r.j);

r = await call("check_strategy", { pool: 1, strategy: { down: { trigger: { kind: "price" }, actions: [] } } });
check("check refuses a broken one as a tool error with field paths", r.isError && r.j.errors.some((e) => e.path === "strategy.down.trigger.price"), r.j);

r = await call("replay_strategy", { pool: "WETH_USDC_3000", strategy, days: 30 });
check("replay by pool name returns all three outcomes", !r.isError && ["strategy", "noStrategy", "hold"].every((k) => typeof r.j.replay[k].final === "number"), r.j);

r = await call("replay_strategy", { pool: 1, strategy, windows: true });
check("replay over windows", !r.isError && r.j.replay.count > 10, r.j);

r = await call("prepare_open_position", { pool: 1, strategy, owner: "0x00000000000000000000000000000000000a9e17", amount: { token: "base", amount: 0.1 } });
check("prepare returns unsigned transactions or a clear refusal", (!r.isError && r.j.transactions.length > 0) || (r.isError && r.j.errors[0].message.length > 0), r.j);

r = await call("prepare_migrate_position", { position: { version: "v4", tokenId: "999999999" }, strategy });
check("migrating a position that does not exist is a clear refusal", r.isError && r.j.errors[0].path === "position.tokenId", r.j);

r = await call("run_research", { pool: 1, candidates: [{ name: "exit", strategy }, { name: "trail", strategy: { down: { trigger: { kind: "trail", trailPct: 8 }, actions: [{ kind: "withdraw", pct: 100 }] } } }] });
check("research through MCP returns a signed report", !r.isError && r.j.report.tried === 2 && /^[0-9a-f]{64}$/.test(r.j.signature), r.j);
const vr = await call("verify_research_report", { report: r.j.report, signature: r.j.signature });
check("and it verifies", !vr.isError && vr.j.valid === true, vr.j);

await client.close();
console.log(failed ? `${failed} failed` : "all passed");
process.exit(failed ? 1 : 0);
