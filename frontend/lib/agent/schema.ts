// The agent API's input format, read strictly. The strategy is the app's own `Rules` model (lib/rules.ts), so a
// strategy an agent sends is the same object the builder edits and the assistant produces. Unlike the assistant's
// lenient coercion, nothing here is clamped or guessed: an unknown field, a wrong type or a value out of range is an
// error with its JSON path, so an agent can fix it and try again.

import { MAX_HOLD_MINUTES, MAX_RUNS, type Action, type ActionKind, type Advanced, DEFAULT_ADVANCED, type Lane, type PlanB, type Rules, type Trigger, type TriggerKind } from "../rules";

export type Problem = { path: string; message: string };

export const TRIGGER_KINDS: TriggerKind[] = ["leave", "price", "otherPool", "chainlink", "timer", "trail", "fees", "apr", "card"];
export const ACTION_KINDS: ActionKind[] = ["collect", "withdraw", "convert", "readd", "follow", "move"];

/** The position's range: percent from the current price, two prices (quote per base), or the full range. */
export type RangeInput = { lowPct: number; highPct: number } | { low: number; high: number } | { full: true };

class Reader {
  problems: Problem[] = [];
  fail(path: string, message: string) {
    this.problems.push({ path, message });
  }
  obj(x: unknown, path: string, allowed: string[]): Record<string, unknown> | null {
    if (!x || typeof x !== "object" || Array.isArray(x)) {
      this.fail(path, "must be an object");
      return null;
    }
    for (const k of Object.keys(x)) if (!allowed.includes(k)) this.fail(`${path}.${k}`, `unknown field; allowed: ${allowed.join(", ")}`);
    return x as Record<string, unknown>;
  }
  num(o: Record<string, unknown>, k: string, path: string, lo: number, hi: number, opts: { required?: boolean; integer?: boolean } = {}): number | undefined {
    const v = o[k];
    if (v === undefined || v === null) {
      if (opts.required) this.fail(`${path}.${k}`, "is required");
      return undefined;
    }
    if (typeof v !== "number" || !Number.isFinite(v)) {
      this.fail(`${path}.${k}`, "must be a number");
      return undefined;
    }
    if (opts.integer && !Number.isInteger(v)) this.fail(`${path}.${k}`, "must be a whole number");
    if (v < lo || v > hi) this.fail(`${path}.${k}`, `must be from ${lo} to ${hi}`);
    return v;
  }
  bool(o: Record<string, unknown>, k: string, path: string): boolean | undefined {
    const v = o[k];
    if (v === undefined) return undefined;
    if (typeof v !== "boolean") this.fail(`${path}.${k}`, "must be true or false");
    return v === true;
  }
  oneOf<T extends string>(o: Record<string, unknown>, k: string, path: string, values: readonly T[], required = false): T | undefined {
    const v = o[k];
    if (v === undefined) {
      if (required) this.fail(`${path}.${k}`, `is required; one of: ${values.join(", ")}`);
      return undefined;
    }
    if (typeof v !== "string" || !values.includes(v as T)) {
      this.fail(`${path}.${k}`, `must be one of: ${values.join(", ")}`);
      return undefined;
    }
    return v as T;
  }
}

const TRIGGER_FIELDS: Record<TriggerKind, string[]> = {
  leave: ["bufferPct"],
  price: ["price", "backIn", "bufferPct"],
  otherPool: ["price", "poolIndex"],
  chainlink: ["price", "poolIndex"],
  timer: ["hours"],
  trail: ["trailPct", "poolIndex"],
  fees: ["feesPct"],
  apr: ["aprPct"],
  card: ["contract"],
};

function trigger(rd: Reader, x: unknown, path: string): Trigger | null {
  if (x === null || x === undefined) return null;
  if (typeof x !== "object" || Array.isArray(x)) {
    rd.fail(path, "must be an object or null");
    return null;
  }
  const kind = rd.oneOf(x as Record<string, unknown>, "kind", path, TRIGGER_KINDS, true);
  if (!kind) return null;
  const o = rd.obj(x, path, ["kind", ...TRIGGER_FIELDS[kind]]);
  if (!o) return null;
  const t: Trigger = { kind };
  const BIG = 1e15;
  switch (kind) {
    case "leave":
      t.bufferPct = rd.num(o, "bufferPct", path, 0, 50) ?? 0;
      break;
    case "price":
      if (rd.bool(o, "backIn", path)) {
        t.backIn = true;
        t.bufferPct = rd.num(o, "bufferPct", path, 0, 10);
        if (o.price !== undefined) rd.fail(`${path}.price`, "a “back in my range” level takes its price from the range; leave price out");
      } else t.price = rd.num(o, "price", path, 0, BIG, { required: true });
      break;
    case "otherPool":
      t.price = rd.num(o, "price", path, 0, BIG, { required: true });
      t.poolIndex = rd.num(o, "poolIndex", path, 1, 2 ** 24 - 1, { required: true, integer: true });
      break;
    case "chainlink":
      t.price = rd.num(o, "price", path, 0, BIG, { required: true });
      t.poolIndex = rd.num(o, "poolIndex", path, 1, 2 ** 24 - 1, { integer: true });
      break;
    case "timer":
      t.hours = rd.num(o, "hours", path, 0.1, 24 * 365, { required: true });
      break;
    case "trail":
      t.trailPct = rd.num(o, "trailPct", path, 0.1, 99, { required: true });
      t.poolIndex = rd.num(o, "poolIndex", path, 1, 2 ** 24 - 1, { integer: true });
      break;
    case "fees":
      t.feesPct = rd.num(o, "feesPct", path, 0.01, 100, { required: true });
      break;
    case "apr":
      t.aprPct = rd.num(o, "aprPct", path, 0.1, 1000, { required: true });
      break;
    case "card":
      if (typeof o.contract !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(o.contract)) rd.fail(`${path}.contract`, "must be a contract address (0x and 40 hex digits)");
      else t.contract = o.contract;
      break;
  }
  return t;
}

function action(rd: Reader, x: unknown, path: string): Action | null {
  const o = rd.obj(x, path, ["kind", "pct", "to", "widthPct"]);
  if (!o) return null;
  const kind = rd.oneOf(o, "kind", path, ACTION_KINDS, true);
  if (!kind) return null;
  const allowed: Record<ActionKind, string[]> = { collect: [], withdraw: ["pct"], convert: ["to"], readd: [], follow: ["widthPct"], move: ["to"] };
  for (const k of ["pct", "to", "widthPct"]) if (o[k] !== undefined && !allowed[kind].includes(k)) rd.fail(`${path}.${k}`, `not used by “${kind}”`);
  const a: Action = { kind };
  if (kind === "withdraw") a.pct = rd.num(o, "pct", path, 0.01, 100, { required: true });
  if (kind === "convert") a.to = rd.oneOf(o, "to", path, ["base", "quote"] as const, true);
  if (kind === "move") a.to = rd.oneOf(o, "to", path, ["base", "quote"] as const);
  if (kind === "follow") a.widthPct = rd.num(o, "widthPct", path, 0.01, 1000, { required: true });
  return a;
}

function lane(rd: Reader, x: unknown, path: string): Lane {
  if (x === undefined || x === null) return { trigger: null, actions: [], repeat: false };
  const o = rd.obj(x, path, ["trigger", "trigger2", "combine", "actions", "repeat", "stepPct", "holdMinutes", "maxRuns"]);
  if (!o) return { trigger: null, actions: [], repeat: false };
  const l: Lane = { trigger: trigger(rd, o.trigger, `${path}.trigger`), actions: [], repeat: rd.bool(o, "repeat", path) ?? false };
  if (o.actions !== undefined) {
    if (!Array.isArray(o.actions)) rd.fail(`${path}.actions`, "must be a list");
    else l.actions = o.actions.map((a, i) => action(rd, a, `${path}.actions[${i}]`)).filter((a): a is Action => !!a);
  }
  if (o.trigger2 !== undefined && o.trigger2 !== null) {
    l.trigger2 = trigger(rd, o.trigger2, `${path}.trigger2`);
    l.combine = rd.oneOf(o, "combine", path, ["and", "or"] as const, true);
  } else if (o.combine !== undefined) rd.fail(`${path}.combine`, "only used with trigger2");
  l.stepPct = rd.num(o, "stepPct", path, 0.01, 100);
  l.holdMinutes = rd.num(o, "holdMinutes", path, 1, MAX_HOLD_MINUTES, { integer: true });
  l.maxRuns = rd.num(o, "maxRuns", path, 1, MAX_RUNS, { integer: true });
  if (l.actions.length && !l.trigger) rd.fail(`${path}.trigger`, "is required when the side has actions");
  if (l.trigger && !l.actions.length) rd.fail(`${path}.actions`, "add at least one action, or remove the trigger");
  return l;
}

function plan(rd: Reader, x: unknown, path: string): PlanB | undefined {
  if (x === undefined || x === null) return undefined;
  const o = rd.obj(x, path, ["where", "parkPool", "parkWidthPct", "returnTo", "back"]);
  if (!o) return undefined;
  const where = rd.oneOf(o, "where", path, ["wait", "park"] as const, true) ?? "wait";
  const p: PlanB = { where, returnTo: rd.oneOf(o, "returnTo", path, ["same", "recentre"] as const, true) ?? "same", back: { down: lane(rd, undefined, ""), up: lane(rd, undefined, "") } };
  if (where === "park") {
    p.parkPool = rd.num(o, "parkPool", path, 1, 2 ** 24 - 1, { required: true, integer: true });
    p.parkWidthPct = rd.num(o, "parkWidthPct", path, 0.01, 1000, { required: true });
  } else for (const k of ["parkPool", "parkWidthPct"]) if (o[k] !== undefined) rd.fail(`${path}.${k}`, "only used when where is “park”");
  const back = rd.obj(o.back ?? {}, `${path}.back`, ["down", "up"]);
  if (back) p.back = { down: lane(rd, back.down, `${path}.back.down`), up: lane(rd, back.up, `${path}.back.up`) };
  return p;
}

/** A strategy, read strictly. */
export function readRules(x: unknown, path = "strategy"): { rules: Rules | null; problems: Problem[] } {
  const rd = new Reader();
  const o = rd.obj(x, path, ["down", "up", "plan"]);
  if (!o) return { rules: null, problems: rd.problems };
  const rules: Rules = { down: lane(rd, o.down, `${path}.down`), up: lane(rd, o.up, `${path}.up`) };
  const pl = plan(rd, o.plan, `${path}.plan`);
  if (pl) rules.plan = pl;
  return { rules: rd.problems.length ? null : rules, problems: rd.problems };
}

export function readRange(x: unknown, path = "range"): { range: RangeInput | null; problems: Problem[] } {
  const rd = new Reader();
  if (x === undefined) return { range: { lowPct: -5, highPct: 5 }, problems: [] };
  const o = rd.obj(x, path, ["lowPct", "highPct", "low", "high", "full"]);
  if (!o) return { range: null, problems: rd.problems };
  if (o.full !== undefined) {
    if (o.full !== true) rd.fail(`${path}.full`, "must be true (or leave it out)");
    if (Object.keys(o).length > 1) rd.fail(path, "use full alone");
    return { range: rd.problems.length ? null : { full: true }, problems: rd.problems };
  }
  if (o.lowPct !== undefined || o.highPct !== undefined) {
    const lowPct = rd.num(o, "lowPct", path, -99, 0, { required: true });
    const highPct = rd.num(o, "highPct", path, 0, 10_000, { required: true });
    if (lowPct !== undefined && highPct !== undefined && lowPct >= highPct) rd.fail(path, "lowPct must be below highPct");
    if (o.low !== undefined || o.high !== undefined) rd.fail(path, "give either lowPct/highPct or low/high, not both");
    return { range: rd.problems.length ? null : { lowPct: lowPct!, highPct: highPct! }, problems: rd.problems };
  }
  const low = rd.num(o, "low", path, 0, 1e15, { required: true });
  const high = rd.num(o, "high", path, 0, 1e15, { required: true });
  if (low !== undefined && high !== undefined && !(low > 0 && low < high)) rd.fail(path, "low must be above 0 and below high");
  return { range: rd.problems.length ? null : { low: low!, high: high! }, problems: rd.problems };
}

export function readAdvanced(x: unknown, path = "settings"): { advanced: Advanced | null; problems: Problem[] } {
  const rd = new Reader();
  if (x === undefined) return { advanced: { ...DEFAULT_ADVANCED }, problems: [] };
  const o = rd.obj(x, path, ["keeperFeeBps", "slippagePct", "expiryDays"]);
  if (!o) return { advanced: null, problems: rd.problems };
  const a: Advanced = {
    keeperFeeBps: rd.num(o, "keeperFeeBps", path, 0, 100, { integer: true }) ?? DEFAULT_ADVANCED.keeperFeeBps,
    slippagePct: rd.num(o, "slippagePct", path, 0.1, 25.5) ?? DEFAULT_ADVANCED.slippagePct,
    expiryDays: rd.num(o, "expiryDays", path, 1, 365, { integer: true }) ?? DEFAULT_ADVANCED.expiryDays,
  };
  return { advanced: rd.problems.length ? null : a, problems: rd.problems };
}
