// A research run: an agent tries several strategies on earlier history, and the one it picks is scored once on
// history it never saw. Everything happens in one call, so the agent cannot look at the held-out part before it
// commits: it sends all its candidates and a selection rule up front, the server replays each candidate on the
// training period only, applies the rule, and replays only the winner on the held-out period. The report lists every
// candidate tried (refused ones too) and is signed, so an owner can tell a real report from an edited one.
//
// What it cannot stop: an agent running many research runs and showing only the best report. Each report says how
// many candidates it tried; the signature and reportId let the owner (or a registry) pin the one they were shown.
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { Rules } from "../rules";
import { DAY_SECONDS, RECORDED_FROM, RECORDED_TO, RESEARCH_SPLIT, checkStrategy, describePool, engineRequest, historiesFor, liveState, otherPoolOf, runEngine, summarizeReplay, ticksFor } from "./core";
import type { Common, Result } from "./handlers";
import { type Problem, type RangeInput, readRange, readRules } from "./schema";

export const SELECT_RULES = {
  mostWindowsBeatNoStrategy: "the most training windows that ended above no strategy (ties: the higher median)",
  bestMedianVsNoStrategy: "the highest median result against no strategy across training windows",
  bestWorstVsNoStrategy: "the best worst case against no strategy across training windows",
} as const;
export type SelectRule = keyof typeof SELECT_RULES;

const SECRET = process.env.RESEARCH_SECRET ? Buffer.from(process.env.RESEARCH_SECRET) : randomBytes(32);
const sign = (s: string) => createHmac("sha256", SECRET).update(s).digest("hex");

type Windows = ReturnType<typeof summarizeReplay> & { kind: "windows" };
type Candidate = { name: string; rules: Rules; range: RangeInput };

const iso = (t: number) => new Date(t * 1000).toISOString().slice(0, 10);
/** A period's last day: its end bound is exclusive. */
const last = (t: number) => iso(t - 1);

export function readCandidates(x: unknown, fallbackRange: RangeInput, problems: Problem[]): Candidate[] {
  if (!Array.isArray(x) || x.length < 1 || x.length > 12) {
    problems.push({ path: "candidates", message: "a list of 1 to 12 candidates: {name, strategy, range?}" });
    return [];
  }
  const out: Candidate[] = [];
  const names = new Set<string>();
  x.forEach((c, i) => {
    const path = `candidates[${i}]`;
    if (!c || typeof c !== "object" || Array.isArray(c)) return void problems.push({ path, message: "must be an object {name, strategy, range?}" });
    const o = c as Record<string, unknown>;
    for (const k of Object.keys(o)) if (!["name", "strategy", "range"].includes(k)) problems.push({ path: `${path}.${k}`, message: "unknown field; allowed: name, strategy, range" });
    const name = typeof o.name === "string" && o.name.trim() ? o.name.trim().slice(0, 80) : `candidate ${i + 1}`;
    if (names.has(name)) problems.push({ path: `${path}.name`, message: "names must differ" });
    names.add(name);
    const r = readRules(o.strategy, `${path}.strategy`);
    const g = o.range === undefined ? { range: fallbackRange, problems: [] } : readRange(o.range, `${path}.range`);
    problems.push(...r.problems, ...g.problems);
    if (r.rules && g.range) out.push({ name, rules: r.rules, range: g.range });
  });
  return out;
}

function pick(rule: SelectRule, rows: { i: number; w: Windows }[]) {
  const key = (w: Windows): [number, number] => {
    const med = Number(w.medianVsNoStrategy);
    if (rule === "mostWindowsBeatNoStrategy") return [Number(w.beatNoStrategy), med];
    if (rule === "bestMedianVsNoStrategy") return [med, Number(w.beatNoStrategy)];
    return [Number(w.worstVsNoStrategy), med];
  };
  // the first listed wins a full tie, so the order the agent chose decides, not chance
  return rows.reduce((best, r) => {
    const [a1, a2] = key(r.w);
    const [b1, b2] = key(best.w);
    return a1 > b1 || (a1 === b1 && a2 > b2) ? r : best;
  });
}

/** Runs the whole research: candidates on training windows, the rule, the winner on held-out history. */
export async function runResearch(
  c: Common,
  candidates: Candidate[],
  opts: { rule: SelectRule; history?: string; depositUsd: number; windowDays: number; everyDays: number; purpose?: string },
): Promise<Result> {
  const { pool, advanced, live } = c;
  const own = historiesFor(pool);
  const history = opts.history ?? own[0]?.key;
  if (!history || !own.some((h) => h.key === history))
    return { status: 400, body: { ok: false, errors: [{ path: "history", message: `research uses recorded history; for this pool one of: ${own.map((h) => h.key).join(", ") || "(none)"}` }] } };
  const train = { from: RECORDED_FROM, to: RESEARCH_SPLIT };
  const holdout = { from: RESEARCH_SPLIT, to: RECORDED_TO };

  const run = async (cand: Candidate, period: { from: number; to: number }, windows: boolean) => {
    const other = otherPoolOf(pool, cand.rules);
    const otherRefTick = other ? (await liveState(other)).tick : undefined;
    const days = Math.floor((period.to - period.from) / DAY_SECONDS) - 1;
    const o = { history, days, start: period.from, depositUsd: opts.depositUsd, windows, windowDays: opts.windowDays, everyDays: opts.everyDays, from: period.from, to: period.to };
    return summarizeReplay(await runEngine(engineRequest(pool, cand.rules, cand.range, live, advanced, o, { key: history, start: period.from }, otherRefTick)), false);
  };

  // 1. every candidate on training windows only (a refused one is recorded, not dropped)
  const trials: Record<string, unknown>[] = [];
  const scored: { i: number; w: Windows }[] = [];
  for (const [i, cand] of candidates.entries()) {
    const chk = checkStrategy(pool, cand.rules, ticksFor(pool, cand.range, live.price), live, opts.depositUsd);
    const base = { name: cand.name, strategy: cand.rules, range: cand.range, explain: chk.explain, runsBy: chk.runsBy.by };
    if (!chk.contractAccepts) {
      trials.push({ ...base, refused: chk.allProblems });
      continue;
    }
    try {
      const w = (await run(cand, train, true)) as Windows;
      scored.push({ i, w });
      const { caveats: _c, windows: _w, ...summary } = w as Record<string, unknown>;
      trials.push({ ...base, train: summary });
    } catch (e) {
      trials.push({ ...base, failed: (e as Error).message });
    }
  }
  if (!scored.length) return { status: 422, body: { ok: false, errors: [{ path: "candidates", message: "no candidate could be replayed" }], trials } };

  // 2. the rule picks; 3. only the winner meets the held-out history
  const win = pick(opts.rule, scored);
  const chosen = candidates[win.i];
  let held: Record<string, unknown>;
  try {
    const [w, single] = await Promise.all([run(chosen, holdout, true), run(chosen, holdout, false)]);
    const { caveats, windows: _w, ...ws } = w as Record<string, unknown>;
    const s = single as Record<string, unknown> & { strategy: { final: number }; noStrategy: { final: number }; hold: { final: number } };
    held = {
      windows: ws,
      wholePeriod: { period: s.period, price: s.price, strategy: s.strategy, noStrategy: s.noStrategy, hold: s.hold, vsNoStrategy: s.vsNoStrategy, vsHold: s.vsHold },
      caveats,
    };
  } catch (e) {
    return { status: 502, body: { ok: false, errors: [{ path: "", message: `the held-out replay failed: ${(e as Error).message}` }] } };
  }

  const tw = win.w;
  const hw = held.windows as Record<string, number>;
  const report = {
    kind: "alucard-research",
    version: 1,
    createdAt: new Date().toISOString(),
    purpose: opts.purpose ?? null,
    pool: { index: pool.index, label: pool.label, priceMeans: `${pool.quote.symbol} per 1 ${pool.base.symbol}` },
    history,
    split: { train: `${iso(train.from)} to ${last(train.to)}`, heldOut: `${iso(holdout.from)} to ${last(holdout.to)}` },
    windowDays: opts.windowDays,
    everyDays: opts.everyDays,
    depositUsd: opts.depositUsd,
    settings: advanced,
    rule: { id: opts.rule, means: SELECT_RULES[opts.rule] },
    tried: candidates.length,
    trials,
    chosen: { index: win.i, name: chosen.name },
    heldOut: held,
    summary: [
      `${candidates.length} candidate${candidates.length === 1 ? "" : "s"} tried; ${scored.length} replayed on training history (${iso(train.from)} to ${last(train.to)}).`,
      `The rule (${SELECT_RULES[opts.rule]}) chose “${chosen.name}”: on training windows it beat no strategy in ${tw.beatNoStrategy} of ${tw.count}.`,
      `On held-out history it had not seen (${iso(holdout.from)} to ${last(holdout.to)}) it beat no strategy in ${hw.beatNoStrategy} of ${hw.count} windows and holding in ${hw.beatHold} of ${hw.count}; over the whole held-out period it ended ${fmtUsd((held.wholePeriod as { vsNoStrategy: number }).vsNoStrategy)} against no strategy.`,
      `Held-out windows overlap: about ${hw.independentWindows} share no days. Choosing the best of ${scored.length} on training history favours luck; the held-out score is the one to trust, and it is still a small sample.`,
    ],
  };
  const body = JSON.stringify(report);
  const reportId = createHash("sha256").update(body).digest("hex");
  return { status: 200, body: { ok: true, report, reportId, signature: sign(body) } };
}

const fmtUsd = (x: number) => `${x >= 0 ? "+" : "−"}$${Math.abs(x).toFixed(2)}`;

/** Whether a report is unchanged since this server signed it (same RESEARCH_SECRET). */
export function verifyReport(report: unknown, signature: unknown): { valid: boolean; reportId?: string; note?: string; caveat?: string } {
  if (!report || typeof report !== "object" || typeof signature !== "string" || !/^[0-9a-f]{64}$/.test(signature)) return { valid: false, note: "give {report, signature} as returned by research" };
  const body = JSON.stringify(report);
  const a = Buffer.from(sign(body), "hex");
  const b = Buffer.from(signature, "hex");
  const valid = a.length === b.length && timingSafeEqual(a, b);
  const reportId = createHash("sha256").update(body).digest("hex");
  // without RESEARCH_SECRET each server instance signs with its own random key: say so rather than call the report edited
  if (!valid && !process.env.RESEARCH_SECRET) return { valid, reportId, caveat: "this server has no RESEARCH_SECRET set, so only the instance that signed a report can verify it: a report that fails here may be unchanged" };
  return { valid, reportId };
}
