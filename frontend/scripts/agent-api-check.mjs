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
check("index lists four endpoints", idx.ok && idx.endpoints.length === 4, idx);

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
console.log(failed ? `${failed} failed` : "all passed");
process.exit(failed ? 1 : 0);
