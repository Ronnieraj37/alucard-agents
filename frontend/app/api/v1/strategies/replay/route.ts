// POST /api/v1/strategies/replay {pool, strategy, range?, settings?, history?, days?, start?, depositUsd?, windows?, events?}
// Replays the strategy on real history with the app's backtest engine (the same steps the contract runs) next to the
// same position with no strategy and to holding the tokens. With `windows`, it replays many windows across the
// history and reports how often the strategy did better, so one lucky period does not decide. A replay is evidence,
// not a forecast: it never says a strategy will earn.
import { checkStrategy, describePool, engineRequest, liveState, otherPoolOf, resolveHistory, runEngine, summarizeReplay, ticksFor } from "@/lib/agent/core";
import { body, common, limited, ok, options, readTime, refuse } from "@/lib/agent/http";
import type { Problem } from "@/lib/agent/schema";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;
export const OPTIONS = options;

const FIELDS = ["pool", "strategy", "range", "settings", "history", "days", "start", "depositUsd", "windows", "events"];

export async function POST(req: Request) {
  if (limited(req, 20)) return refuse([{ path: "", message: "too many replays: at most 20 a minute" }], 429);
  const b = await body(req);
  if ("error" in b) return b.error;
  const x = b.value;
  const problems: Problem[] = [];
  for (const k of Object.keys(x)) if (!FIELDS.includes(k)) problems.push({ path: k, message: `unknown field; allowed: ${FIELDS.join(", ")}` });
  const num = (k: string, lo: number, hi: number, dflt: number) => {
    const v = x[k];
    if (v === undefined) return dflt;
    if (typeof v !== "number" || !(v >= lo && v <= hi)) problems.push({ path: k, message: `must be a number from ${lo} to ${hi}` });
    return v as number;
  };
  const days = num("days", 1, 180, 30);
  const depositUsd = num("depositUsd", 10, 1e9, 10_000);
  const start = readTime(x.start, "start", problems);
  if (x.history !== undefined && typeof x.history !== "string") problems.push({ path: "history", message: "a history id from GET /api/v1/pools" });
  if (x.events !== undefined && typeof x.events !== "boolean") problems.push({ path: "events", message: "must be true or false" });
  let windows: { windowDays: number; everyDays: number } | undefined;
  if (x.windows !== undefined && x.windows !== false) {
    const w = x.windows === true ? {} : x.windows;
    if (!w || typeof w !== "object" || Array.isArray(w)) problems.push({ path: "windows", message: "true, or {windowDays, everyDays}" });
    else {
      const o = w as Record<string, unknown>;
      for (const k of Object.keys(o)) if (!["windowDays", "everyDays"].includes(k)) problems.push({ path: `windows.${k}`, message: "unknown field; allowed: windowDays, everyDays" });
      const wd = o.windowDays ?? 30;
      const ed = o.everyDays ?? 7;
      if (typeof wd !== "number" || !(wd >= 1 && wd <= 90)) problems.push({ path: "windows.windowDays", message: "must be a number from 1 to 90" });
      if (typeof ed !== "number" || !(ed >= 1 && ed <= 90)) problems.push({ path: "windows.everyDays", message: "must be a number from 1 to 90" });
      windows = { windowDays: wd as number, everyDays: ed as number };
    }
  }
  if (problems.length) return refuse(problems);

  const c = await common(x);
  if ("error" in c) return c.error;
  const { pool, rules, range, advanced, live } = c.value;
  const check = checkStrategy(pool, rules, ticksFor(pool, range, live.price), live, depositUsd);
  if (!check.contractAccepts) return refuse(check.allProblems.map((m) => ({ path: "strategy", message: m })), 422, { note: "the contract would refuse this strategy; POST /api/v1/strategies/check shows each problem by place" });

  // a windows run covers the whole recorded history by default; a single run covers `days`
  const opts = { history: x.history as string | undefined, days, start, depositUsd, windows: !!windows, windowDays: windows?.windowDays, everyDays: windows?.everyDays };
  if (windows && x.days === undefined) opts.days = x.history === "chainlink" ? 179 : 180;
  const hist = resolveHistory(pool, opts);
  if ("error" in hist) return refuse([{ path: "history", message: hist.error }]);
  const other = otherPoolOf(pool, rules);
  let otherRefTick: number | undefined;
  if (other) {
    try {
      otherRefTick = (await liveState(other)).tick;
    } catch {
      return refuse([{ path: "strategy", message: `could not read ${other.label}'s price, which a condition uses; try again` }], 503);
    }
  }
  try {
    const out = await runEngine(engineRequest(pool, rules, range, live, advanced, opts, hist, otherRefTick));
    return ok({ pool: describePool(pool, live), explain: check.explain, runsBy: check.runsBy, replay: summarizeReplay(out, x.events === true) });
  } catch (e) {
    return refuse([{ path: "", message: (e as Error).message }], 502);
  }
}
