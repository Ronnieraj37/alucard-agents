// Checks the watcher logic (scripts/watch.ts) without real Hedera or a live RPC:
//   - 5% Chainlink drop makes exactly one price_drop
//   - second run within cool-off sends none
//   - pushed pool price with Chainlink unchanged does NOT make a price_drop
//   - out_of_range and step_ran fire when a position's status/range changes
//   - every alert JSON is under 1 KB and any /open#... action.url decodes with decodeIntent and carries no owner
//
// Usage (from frontend/):
//   npx tsx scripts/alerts-check.ts
import { type AlertMessage } from "../lib/hedera";
import { decodeIntent } from "../lib/intent";
import { POOLS, tickAtPrice } from "../lib/pools";
import { type RulePosition } from "../lib/positions";
import { type WatchSnapshot, defaultState, watchOnce } from "./watch";

const OWNER = "0x00000000000000000000000000000000000a9e17" as const;
let failed = 0;
const check = (name: string, cond: boolean, detail?: unknown) => {
  console.log(`${cond ? "ok  " : "FAIL"} ${name}`);
  if (!cond) {
    failed++;
    if (detail !== undefined) console.log("     ", JSON.stringify(detail).slice(0, 400));
  }
};

const pool = POOLS.find((p) => p.hooked && p.base.symbol === "WETH") ?? POOLS[0];
const tickAt = (price: number) => tickAtPrice(pool, price);

function makePosition(opts: { tick: number; status: "home" | "waiting" | "parked"; lastRunDown?: number; hasDown?: boolean }): RulePosition {
  const tLo = tickAt(1800);
  const tHi = tickAt(2200);
  const [tickLower, tickUpper] = tLo < tHi ? [tLo, tHi] : [tHi, tLo];
  return {
    kind: "rules",
    id: 12n,
    pool,
    tickLower,
    tickUpper,
    tick: opts.tick,
    status: opts.status,
    livePool: pool,
    liveRange: [tickLower, tickUpper],
    liveTick: opts.tick,
    amount0: 1,
    amount1: 2000,
    rules: opts.hasDown
      ? { down: { trigger: { kind: "leave" }, actions: [{ kind: "withdraw", pct: 100 }], repeat: false }, up: { trigger: null, actions: [], repeat: false } }
      : { down: { trigger: null, actions: [], repeat: false }, up: { trigger: { kind: "leave" }, actions: [{ kind: "withdraw", pct: 100 }], repeat: false } },
    liveIsHome: opts.status === "home",
    advanced: { keeperFeeBps: 10, slippagePct: 1, expiryDays: 30 },
    expiry: 1_900_000_000,
    ready: { down: false, up: false },
    blocked: { down: null, up: null },
    lastRun: { down: opts.lastRunDown ?? 0, up: 0 },
    memo: { down: null, up: null },
  };
}

async function main() {
  const published: AlertMessage[] = [];
  const state = defaultState();
  let snap: WatchSnapshot = {
    pools: [{ pool, poolPrice: 2000, chainlinkPrice: 2000, nearChainlink: true, tick: tickAt(2000), sqrtPrice: Math.sqrt(2000) }],
    positions: [makePosition({ tick: tickAt(2000), status: "home", hasDown: false })],
    playbooks: [],
    claims: [],
  };

  const runAt = async (now: number) => {
    const res = await watchOnce({
      owner,
      state,
      now,
      reader: async () => snap,
      publisher: async (a) => {
        published.push(a);
      },
      log: () => {},
    });
    return res.alerts;
  };
  const owner = OWNER;

  // t=1000: baseline
  let a = await runAt(1000);
  check("baseline run emits no alerts", a.length === 0, a);

  // t=1300 (5 min later): pushed pool price (-15%) with Chainlink unchanged -> NO price_drop
  snap = {
    ...snap,
    pools: [{ pool, poolPrice: 1700, chainlinkPrice: 2000, nearChainlink: false, tick: tickAt(1700), sqrtPrice: Math.sqrt(1700) }],
  };
  a = await runAt(1300);
  check("pushed pool price with Chainlink unchanged does not make price_drop", !a.some((x) => x.kind === "price_drop"), a);

  // t=1600 (10 min after baseline): Chainlink drops 6% (2000 -> 1880) -> exactly one price_drop with Add a stop action
  snap = {
    ...snap,
    pools: [{ pool, poolPrice: 1880, chainlinkPrice: 1880, nearChainlink: true, tick: tickAt(1880), sqrtPrice: Math.sqrt(1880) }],
    positions: [makePosition({ tick: tickAt(1880), status: "home", hasDown: false })],
  };
  a = await runAt(1600);
  const drops = a.filter((x) => x.kind === "price_drop");
  check("5%+ Chainlink drop makes exactly one price_drop", drops.length === 1, a);

  // Check action.url decodes and carries no owner
  const dropActionUrl = drops[0]?.action?.url ?? "";
  const hashIdx = dropActionUrl.indexOf("#");
  const decoded = hashIdx >= 0 ? await decodeIntent(dropActionUrl.slice(hashIdx)) : { error: "no #fragment" };
  check(
    "price_drop action.url decodes with decodeIntent and carries no owner",
    "intent" in decoded && decoded.intent.kind === "open" && !("owner" in decoded.intent.req),
    decoded,
  );

  // t=1900 (5 min later, still in 30 min cool-off): Chainlink drops further (1880 -> 1850) -> no second price_drop
  snap = {
    ...snap,
    pools: [{ pool, poolPrice: 1850, chainlinkPrice: 1850, nearChainlink: true, tick: tickAt(1850), sqrtPrice: Math.sqrt(1850) }],
  };
  a = await runAt(1900);
  check("second run within cool-off sends no price_drop", !a.some((x) => x.kind === "price_drop"), a);

  // t=2000: position leaves range and step runs
  snap = {
    ...snap,
    pools: [{ pool, poolPrice: 1750, chainlinkPrice: 1850, nearChainlink: true, tick: tickAt(1750), sqrtPrice: Math.sqrt(1750) }],
    positions: [makePosition({ tick: tickAt(1750), status: "home", hasDown: false })],
  };
  a = await runAt(2000);
  check("out_of_range fires when position leaves range", a.some((x) => x.kind === "out_of_range"), a);

  snap = {
    ...snap,
    positions: [makePosition({ tick: tickAt(1750), status: "parked", lastRunDown: 2050, hasDown: false })],
  };
  a = await runAt(2050);
  check("step_ran fires when position status changes", a.some((x) => x.kind === "step_ran"), a);

  // Size check: every alert JSON < 1024 bytes
  const allUnder1K = published.every((msg) => Buffer.byteLength(JSON.stringify(msg), "utf8") < 1024);
  check("every alert JSON is under 1 KB", allUnder1K && published.length >= 3, published.map((m) => Buffer.byteLength(JSON.stringify(m), "utf8")));

  console.log(failed ? `${failed} failed` : "all passed");
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
