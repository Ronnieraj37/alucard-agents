// Checks the agent API against what it should say, on a running app (default http://localhost:3000; or BASE=...).
// Needs the backtest engine running too (npm run dev:api). Each check is what an agent should see, not what the code
// happens to return: a failure is a finding.
const BASE = (process.env.BASE ?? "http://localhost:3000") + "/api/v1";
const OWNER = "0x00000000000000000000000000000000000a9e17";
const exit = { trigger: { kind: "leave" }, actions: [{ kind: "withdraw", pct: 100 }] };
const follow = { trigger: { kind: "leave" }, actions: [{ kind: "follow", widthPct: 5 }], repeat: true, maxRuns: 5 };
let failed = 0;
const post = async (path, body) => {
  const r = await fetch(BASE + path, { method: "POST", headers: { "content-type": "application/json" }, body: typeof body === "string" ? body : JSON.stringify(body) });
  return { status: r.status, j: await r.json() };
};
const check = (name, cond, detail) => {
  console.log(`${cond ? "ok  " : "FAIL"} ${name}`);
  if (!cond) {
    failed++;
    console.log("     ", JSON.stringify(detail).slice(0, 400));
  }
};

const idx = await (await fetch(BASE)).json();
const endpointPaths = (idx.endpoints ?? []).map((e) => e.path);
check(
  "index lists every endpoint, the playbook ones included",
  idx.ok && ["/api/v1/pools", "/api/v1/strategies/check", "/api/v1/strategies/replay", "/api/v1/research", "/api/v1/positions/prepare", "/api/v1/positions/migrate", "/api/v1/playbooks/prepare", "/api/v1/playbooks/switch", "/api/v1/alerts"].every((p) => endpointPaths.some((q) => q.startsWith(p))),
  endpointPaths,
);

const pools = (await (await fetch(BASE + "/pools")).json()).pools;
check("pools have a live price and histories", pools.length > 0 && pools.every((p) => p.price > 0 && p.histories.length > 0), pools);
const trusted = pools.find((p) => p.alucardHook && p.nearChainlink && /USD/.test(p.quote));

let r = await post("/strategies/check", { pool: 1, strategy: { down: exit, up: follow } });
check("a valid strategy is accepted and explained", r.j.ok && r.j.contractAccepts && r.j.explain.length === 2, r.j);
check("a repeating strategy runs by keepers", r.j.runsBy?.by === "keepers", r.j.runsBy);

r = await post("/strategies/check", { pool: 1, strategy: { down: { trigger: { kind: "price", price: r.j.priceNow * 0.8 }, actions: [{ kind: "withdraw", pct: 100 }] } } });
check("a plain exit below the price runs by the hook", r.j.runsBy?.by === "hook", r.j);

r = await post("/strategies/check", { pool: 1, strategy: { down: { trigger: { kind: "price", bogus: 1 }, actions: [{ kind: "withdraw" }] } }, settings: { keeperFeeBps: 500 } });
const paths = (r.j.errors ?? []).map((e) => e.path);
check("bad input is refused with every field's path", r.status === 400 && ["strategy.down.trigger.bogus", "strategy.down.trigger.price", "strategy.down.actions[0].pct", "settings.keeperFeeBps"].every((p) => paths.includes(p)), r.j);

r = await post("/strategies/check", "not json");
check("a body that is not JSON is refused", r.status === 400 && !r.j.ok, r.j);

r = await post("/strategies/check", { pool: 1, strategy: { down: { trigger: { kind: "leave" }, actions: [{ kind: "move" }] } } });
check("a move with nowhere to go is not accepted by the contract", r.j.ok && !r.j.contractAccepts && r.j.errors.down.length > 0, r.j);

r = await post("/strategies/replay", { pool: 1, days: 30, strategy: { down: exit, up: follow } });
const s = r.j.replay;
check("a replay compares with no strategy and with holding", r.j.ok && s.kind === "single" && typeof s.strategy.final === "number" && typeof s.noStrategy.final === "number" && typeof s.hold.final === "number", r.j);
check("a replay's comparisons add up", s && Math.abs(s.vsNoStrategy - (s.strategy.final - s.noStrategy.final)) < 0.02, s);

r = await post("/strategies/replay", { pool: 1, windows: true, strategy: { down: exit, up: follow } });
check("windows replay many periods, each counted", r.j.ok && r.j.replay.count === r.j.replay.windows.length && r.j.replay.count > 10, r.j);

r = await post("/strategies/replay", { pool: 1, start: "2026-09-20", days: 30, strategy: { down: exit } });
check("a period past the recorded history is refused", r.status === 400 && r.j.errors[0].path === "history", r.j);

r = await post("/strategies/replay", { pool: 1, strategy: { down: { trigger: { kind: "leave" }, actions: [{ kind: "move" }] } } });
check("a strategy the contract refuses is not replayed", r.status === 422, r.j);

r = await post("/positions/prepare", { pool: 7, owner: OWNER, amount: { token: "quote", amount: 2000 }, strategy: { down: { trigger: { kind: "leave" }, actions: [{ kind: "withdraw", pct: 100 }, { kind: "convert", to: "quote" }] } } });
check("prepare quotes what selling the position on the way down would cost (Uniswap v4 Quoter)", r.j.ok && r.j.exitCost.swaps.length === 1 && r.j.exitCost.swaps[0].sells === "WETH" && r.j.exitCost.swaps[0].costPct > 0, r.j.exitCost ?? r.j);
r = await post("/positions/migrate", { position: { version: "v3", tokenId: 0 }, strategy: { down: exit } });
check("migrate names the bad field", r.status === 400 && r.j.errors[0].path === "position.tokenId", r.j);
r = await post("/positions/prepare", { pool: 1, owner: OWNER, amount: { token: "base", amount: 0.5 }, strategy: { down: exit, up: follow } });
const last = r.j.transactions?.at(-1);
check("prepare ends in createOrder to ConditionalOrders for a keeper strategy", r.j.ok && r.j.runsBy === "keepers" && last?.data.startsWith("0x"), r.j);

r = await post("/positions/prepare", { pool: 1, owner: "0x00000000000000000000000000000000000a9E17", amount: { token: "base", amount: 1 }, strategy: { down: exit } });
check("an address with a wrong checksum is refused", r.status === 400 && r.j.errors[0].path === "owner", r.j);

if (trusted) {
  r = await post("/positions/prepare", { pool: trusted.index, owner: OWNER, amount: { token: "quote", amount: 500 }, strategy: { down: { trigger: { kind: "price", price: trusted.price * 0.8 }, actions: [{ kind: "withdraw", pct: 100 }] } } });
  check(`prepare ends in join for a plain exit (pool ${trusted.index})`, r.j.ok && r.j.runsBy === "hook", r.j);
}
const untrusted = pools.find((p) => p.alucardHook && p.nearChainlink === false);
if (untrusted) {
  r = await post("/positions/prepare", { pool: untrusted.index, owner: OWNER, amount: { token: "quote", amount: 500 }, strategy: { down: { trigger: { kind: "price", price: untrusted.price * 0.8 }, actions: [{ kind: "withdraw", pct: 100 }] } } });
  check(`the hook path is refused while pool ${untrusted.index}'s price is away from Chainlink`, r.status === 409, r.j);
}
// research: pick on training history, score once on held-out history, sign the report
const X = [{ kind: "withdraw", pct: 100 }, { kind: "convert", to: "quote" }];
const cands = [
  { name: "stop loss", strategy: { down: { trigger: { kind: "leave" }, actions: X } } },
  { name: "trailing 10%", strategy: { down: { trigger: { kind: "trail", trailPct: 10 }, actions: X } } },
  { name: "broken", strategy: { down: { trigger: { kind: "leave" }, actions: [{ kind: "move" }] } } },
];
r = await post("/research", { pool: 1, candidates: cands });
const rep = r.j.report;
check("research reports every candidate, the refused one too", r.j.ok && rep.tried === 3 && rep.trials.length === 3 && rep.trials[2].refused, r.j);
check("research trains before 1 August and scores after", rep?.split.train.endsWith("2026-07-31") && rep?.heldOut.windows.period.from >= "2026-08-01", rep?.split);
check("training windows end before the held-out period starts", rep?.trials.filter((t) => t.train).every((t) => t.train.period.to <= "2026-08-01"), rep?.trials);
check("only the chosen strategy meets the held-out history", rep && ["stop loss", "trailing 10%"].includes(rep.chosen.name) && rep.trials.every((t) => !t.heldOut), rep?.chosen);
let v = await post("/research/verify", { report: rep, signature: r.j.signature });
check("an untouched report verifies", v.j.ok && v.j.valid === true && v.j.reportId === r.j.reportId, v.j);
const edited = JSON.parse(JSON.stringify(rep));
edited.heldOut.windows.beatNoStrategy = edited.heldOut.windows.count;
v = await post("/research/verify", { report: edited, signature: r.j.signature });
check("an edited report does not", v.j.ok && v.j.valid === false, v.j);
r = await post("/research", { pool: 1, candidates: cands, history: "chainlink" });
check("research refuses the Chainlink path (it has no held-out part)", r.status === 400 && r.j.errors[0].path === "history", r.j);

const alertsRes = await fetch(`${BASE}/alerts?owner=${OWNER}`);
const alertsJson = await alertsRes.json();
check("alerts endpoint returns a list for an owner", alertsRes.status === 200 && alertsJson.ok && Array.isArray(alertsJson.alerts), alertsJson);
const badAlertsRes = await fetch(`${BASE}/alerts?owner=not-an-address`);
const badAlertsJson = await badAlertsRes.json();
check("alerts endpoint refuses a bad owner with field path", badAlertsRes.status === 400 && badAlertsJson.errors?.[0]?.path === "owner", badAlertsJson);

console.log(failed ? `${failed} failed` : "all passed");
process.exit(failed ? 1 : 0);
