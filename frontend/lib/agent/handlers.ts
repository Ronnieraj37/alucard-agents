// The agent API's operations, independent of how they are called: the HTTP routes (app/api/v1) and the MCP server
// (app/api/mcp) both run these, so an agent gets the same answers and the same refusals either way. Each returns an
// HTTP-style status and a JSON body; a refusal is {ok:false, errors:[{path, message}]}.
import { getAddress, isAddress } from "viem";
import { DEFAULT_ADVANCED, MAX_HOLD_MINUTES, MAX_RUNS } from "../rules";
import type { Pool } from "../pools";
import type { Advanced, Rules } from "../rules";
import {
  API_VERSION,
  type Amount,
  type LiveState,
  chainInfo,
  checkStrategy,
  describePool,
  engineRequest,
  findPool,
  listPools,
  liveState,
  otherPoolOf,
  prepareOpen,
  resolveHistory,
  runEngine,
  summarizeReplay,
  ticksFor,
} from "./core";
import { SELECT_RULES, type SelectRule, readCandidates, runResearch, verifyReport } from "./research";
import { readAlerts } from "../hedera";
import { encodeReview, reviewJson } from "../review";
import { putReview } from "./reviewStore";
import { type IntentKind, encodeIntent } from "../intent";
import { prepareMigrate, readSource, targetsFor } from "./migrate";
import { MAX_STRATEGIES, MAX_SWITCHES_PER_DAY, MIN_COOLDOWN_MINUTES, MIN_STRATEGIES, knownVault, preparePlaybook, prepareSwitch, readPlaybook } from "./playbook";
import { ACTION_KINDS, type Problem, type RangeInput, TRIGGER_KINDS, readAdvanced, readRange, readRules } from "./schema";

export type Result = { status: number; body: Record<string, unknown> };
type In = Record<string, unknown>;

const okBody = (body: object, status = 200): Result => ({ status, body: { ok: true, apiVersion: API_VERSION, chain: chainInfo(), ...body } });
export const refusal = (errors: Problem[], status = 400, extra: object = {}): Result => ({ status, body: { ok: false, apiVersion: API_VERSION, errors, ...extra } });

function unknownFields(x: In, allowed: string[], problems: Problem[]) {
  for (const k of Object.keys(x)) if (!allowed.includes(k)) problems.push({ path: k, message: `unknown field; allowed: ${allowed.join(", ")}` });
}

export type Common = { pool: Pool; rules: Rules; range: RangeInput; advanced: Advanced; live: LiveState };

/** pool + strategy + range + settings, all checked, and the pool's live price. */
async function common(b: In): Promise<Common | Result> {
  const problems: Problem[] = [];
  const pool = findPool(b.pool);
  if (!pool) problems.push({ path: "pool", message: "unknown pool: give its index or name from list_pools / GET /api/v1/pools" });
  const r = readRules(b.strategy);
  const g = readRange(b.range);
  const a = readAdvanced(b.settings);
  problems.push(...r.problems, ...g.problems, ...a.problems);
  if (problems.length || !pool || !r.rules || !g.range || !a.advanced) return refusal(problems);
  try {
    return { pool, rules: r.rules, range: g.range, advanced: a.advanced, live: await liveState(pool) };
  } catch {
    return refusal([{ path: "pool", message: "could not read the pool's price from the chain right now; try again" }], 503);
  }
}
const failed = (x: Common | Result): x is Result => "status" in x;

/** A date as unix seconds: a number of seconds, or an ISO date. */
function readTime(x: unknown, path: string, problems: Problem[]): number | undefined {
  if (x === undefined) return undefined;
  if (typeof x === "number" && Number.isFinite(x) && x > 1e9 && x < 1e10) return Math.floor(x);
  if (typeof x === "string" && !Number.isNaN(Date.parse(x))) return Math.floor(Date.parse(x) / 1000);
  problems.push({ path, message: "a date: unix seconds or an ISO date like 2026-06-01" });
  return undefined;
}

// ---------------------------------------------------------------- the format

const EXAMPLE = {
  pool: 1,
  range: { lowPct: -5, highPct: 5 },
  strategy: {
    down: { trigger: { kind: "leave" }, actions: [{ kind: "withdraw", pct: 100 }] },
    up: { trigger: { kind: "leave" }, actions: [{ kind: "follow", widthPct: 5 }], repeat: true, maxRuns: 5 },
  },
  settings: DEFAULT_ADVANCED,
};

export const FORMAT = {
  pool: "a pool index or name from list_pools; prices are always quote per 1 base (see priceMeans)",
  range: "{lowPct, highPct} around the price now (default -5/+5), {low, high} in prices, or {full: true}",
  strategy: {
    shape: "{down: Lane, up: Lane, plan?: Plan}; down runs when the price falls, up when it rises; leave a side out for no step",
    lane: {
      trigger: "the condition (below)",
      trigger2: "an optional second condition, with combine: and | or",
      actions: "the steps, in order (below)",
      repeat: "run again each time the condition holds (default false)",
      stepPct: "with repeat: the level moves this % each run (a ladder)",
      holdMinutes: `the condition must hold this long first (1-${MAX_HOLD_MINUTES})`,
      maxRuns: `stop after this many runs (1-${MAX_RUNS})`,
    },
    triggers: {
      leave: "{bufferPct?} the price leaves the range (bufferPct past its edge)",
      price: "{price} the price crosses this level, or {backIn: true, bufferPct?} it is back inside the range",
      otherPool: "{price, poolIndex} another pool's price crosses this level",
      chainlink: "{price, poolIndex?} Chainlink's price crosses this level",
      timer: "{hours} every so many hours",
      trail: "{trailPct, poolIndex?} the price falls (down) or rises (up) this % from its extreme",
      fees: "{feesPct} fees earned reach this % of the position",
      apr: "{aprPct} fees earn less than this % a year",
      card: "{contract} the owner's own condition contract (IAlucardCondition) says yes",
    },
    triggerKinds: TRIGGER_KINDS,
    actions: {
      collect: "{} send earned fees to the owner",
      withdraw: "{pct} withdraw this % to the owner",
      convert: "{to: base | quote} swap it all to one token (after a withdraw)",
      readd: "{} put it back into the same range (compound)",
      follow: "{widthPct} re-centre around the price, ±widthPct",
      move: "{to?} move the money per plan (wait in one token, or park in another pool) and come back by plan.back",
    },
    actionKinds: ACTION_KINDS,
    plan: "{where: wait | park, parkPool?, parkWidthPct?, returnTo: same | recentre, back: {down: Lane, up: Lane}}: where moved money goes and when it comes back",
  },
  settings: `{keeperFeeBps 0-100, slippagePct 0.1-25.5, expiryDays 1-365}; defaults ${JSON.stringify(DEFAULT_ADVANCED)}. The keeper fee is paid from the position each time a keeper runs a step.`,
  replay: "history: an id from the pool's histories (recorded mainnet swaps, 2026-04-05 to 2026-10-03) or \"chainlink\" (last 180 days, fees a lower bound); days 1-180 (default 30); start: a date; depositUsd (default 10000); windows: true or {windowDays, everyDays}",
  example: { check: EXAMPLE, replay: { ...EXAMPLE, windows: { windowDays: 30, everyDays: 7 } } },
};

export const WHAT =
  "Write, check, replay and open strategies for Uniswap v4 liquidity positions. Alucard does not pick strategies or promise returns: an agent proposes, the owner signs, and the contracts enforce every limit. Nothing here signs or holds money.";
export const HONESTY = "A replay is evidence about the past, not a forecast. Compare a strategy with noStrategy and hold over many windows before trusting it; the owner judges.";

export function index(): Result {
  return okBody({
    name: "Alucard agent API",
    what: WHAT,
    endpoints: [
      { method: "GET", path: "/api/v1/pools", does: "the pools, their price now, which pools each can move into, and which histories a replay can use" },
      { method: "POST", path: "/api/v1/strategies/check", body: "{pool, strategy, range?, settings?, depositUsd?}", does: "whether the contract accepts it, problems by place, advice, plain English, and who runs it (hook or keepers); instant" },
      { method: "POST", path: "/api/v1/strategies/replay", body: "{pool, strategy, range?, settings?, history?, days?, start?, depositUsd?, windows?, events?}", does: "replay on real swaps next to no strategy and to holding; windows: true replays many windows and counts how often it did better" },
      { method: "POST", path: "/api/v1/research", body: "{pool, candidates: [{name, strategy, range?}], select?, range?, settings?, history?, depositUsd?, windowDays?, everyDays?, purpose?}", does: "tries every candidate on training history (to 2026-07-31), picks one by the rule, and scores only that one on held-out history (2026-08-01 on); returns a signed report of every trial" },
      { method: "POST", path: "/api/v1/research/verify", body: "{report, signature}", does: "whether a research report is unchanged since this server signed it" },
      { method: "POST", path: "/api/v1/positions/prepare", body: "{pool, strategy, range?, settings?, owner, amount: {token, amount}}", does: "unsigned transactions (approvals, then join or createOrder) for the owner's wallet to send, and what the strategy's swaps would cost today (Uniswap v4 Quoter)" },
      { method: "POST", path: "/api/v1/playbooks/prepare", body: "{pool, strategies: [2-8 strategies], agent, owner, amount, range?, settings?, cooldownMinutes?, maxSwitchesPerDay?}", does: "unsigned calls for the owner to open a position with a book of approved strategies in their own vault; the agent may then only switch between them (cooldown, daily limit, never while the live one is acting)" },
      { method: "GET", path: "/api/v1/playbooks/{vault}", does: "a playbook vault: its book in words, the live strategy, whether the agent may switch now and why not, the position and payouts waiting for the owner" },
      { method: "POST", path: "/api/v1/playbooks/switch", body: "{vault, to}", does: "the agent's own unsigned switchTo(to), checked and simulated from the agent's address; the agent signs it with its key" },
      { method: "POST", path: "/api/v1/positions/migrate", body: "{position: {version: v3|v4, tokenId}, strategy, pool?, range?, settings?, owner?}", does: "an existing Uniswap position under a strategy: unsigned calls that close it on Uniswap's position manager and reopen the same tokens in an Alucard pool with the strategy" },
      { method: "GET", path: "/api/v1/alerts", does: "recent alerts for an owner from Alucard's public Hedera Consensus Service topic (?owner=0x...&since=&limit=50)" },
    ],
    mcp: "the same operations as MCP tools: POST /api/mcp (Streamable HTTP)",
    errors: "every refusal is {ok:false, errors:[{path, message}]}; path names the field to fix",
    format: FORMAT,
    honesty: HONESTY,
  });
}

// ---------------------------------------------------------------- operations

export async function pools(): Promise<Result> {
  return okBody({ pools: await listPools() });
}

export async function check(x: In): Promise<Result> {
  const problems: Problem[] = [];
  unknownFields(x, ["pool", "strategy", "range", "settings", "depositUsd"], problems);
  const usd = x.depositUsd;
  if (usd !== undefined && !(typeof usd === "number" && usd > 0)) problems.push({ path: "depositUsd", message: "must be a number above 0" });
  if (problems.length) return refusal(problems);
  const c = await common(x);
  if (failed(c)) return c;
  const { pool, rules, range, live } = c;
  return okBody({ pool: describePool(pool, live), ...checkStrategy(pool, rules, ticksFor(pool, range, live.price), live, usd as number | undefined) });
}

export async function replay(x: In): Promise<Result> {
  const problems: Problem[] = [];
  unknownFields(x, ["pool", "strategy", "range", "settings", "history", "days", "start", "depositUsd", "windows", "events"], problems);
  const num = (k: string, lo: number, hi: number, dflt: number) => {
    const v = x[k];
    if (v === undefined) return dflt;
    if (typeof v !== "number" || !(v >= lo && v <= hi)) problems.push({ path: k, message: `must be a number from ${lo} to ${hi}` });
    return v as number;
  };
  const days = num("days", 1, 180, 30);
  const depositUsd = num("depositUsd", 10, 1e9, 10_000);
  const start = readTime(x.start, "start", problems);
  if (x.history !== undefined && typeof x.history !== "string") problems.push({ path: "history", message: "a history id from list_pools" });
  if (x.events !== undefined && typeof x.events !== "boolean") problems.push({ path: "events", message: "must be true or false" });
  let windows: { windowDays: number; everyDays: number } | undefined;
  if (x.windows !== undefined && x.windows !== false) {
    const w = x.windows === true ? {} : x.windows;
    if (!w || typeof w !== "object" || Array.isArray(w)) problems.push({ path: "windows", message: "true, or {windowDays, everyDays}" });
    else {
      const o = w as In;
      for (const k of Object.keys(o)) if (!["windowDays", "everyDays"].includes(k)) problems.push({ path: `windows.${k}`, message: "unknown field; allowed: windowDays, everyDays" });
      const wd = o.windowDays ?? 30;
      const ed = o.everyDays ?? 7;
      if (typeof wd !== "number" || !(wd >= 1 && wd <= 90)) problems.push({ path: "windows.windowDays", message: "must be a number from 1 to 90" });
      if (typeof ed !== "number" || !(ed >= 1 && ed <= 90)) problems.push({ path: "windows.everyDays", message: "must be a number from 1 to 90" });
      windows = { windowDays: wd as number, everyDays: ed as number };
    }
  }
  if (problems.length) return refusal(problems);

  const c = await common(x);
  if (failed(c)) return c;
  const { pool, rules, range, advanced, live } = c;
  const chk = checkStrategy(pool, rules, ticksFor(pool, range, live.price), live, depositUsd);
  if (!chk.contractAccepts)
    return refusal(chk.allProblems.map((m) => ({ path: "strategy", message: m })), 422, { note: "the contract would refuse this strategy; check_strategy shows each problem by place" });

  // a windows run covers the whole history by default; a single run covers `days`
  const opts = { history: x.history as string | undefined, days, start, depositUsd, windows: !!windows, windowDays: windows?.windowDays, everyDays: windows?.everyDays };
  if (windows && x.days === undefined) opts.days = x.history === "chainlink" ? 179 : 180;
  const hist = resolveHistory(pool, opts);
  if ("error" in hist) return refusal([{ path: "history", message: hist.error }]);
  const other = otherPoolOf(pool, rules);
  let otherRefTick: number | undefined;
  if (other) {
    try {
      otherRefTick = (await liveState(other)).tick;
    } catch {
      return refusal([{ path: "strategy", message: `could not read ${other.label}'s price, which a condition uses; try again` }], 503);
    }
  }
  try {
    const out = await runEngine(engineRequest(pool, rules, range, live, advanced, opts, hist, otherRefTick));
    return okBody({ pool: describePool(pool, live), explain: chk.explain, runsBy: chk.runsBy, replay: summarizeReplay(out, x.events === true) });
  } catch (e) {
    return refusal([{ path: "", message: (e as Error).message }], 502);
  }
}

export async function prepare(x: In): Promise<Result> {
  const problems: Problem[] = [];
  unknownFields(x, ["pool", "strategy", "range", "settings", "owner", "amount"], problems);
  if (typeof x.owner !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(x.owner)) problems.push({ path: "owner", message: "the wallet that will sign: 0x and 40 hex digits" });
  // mixed case is a checksum: a wrong one is likely a typo; all-lower or all-upper has none to check
  else if (!isAddress(x.owner, { strict: /[a-f]/.test(x.owner.slice(2)) && /[A-F]/.test(x.owner.slice(2)) }))
    problems.push({ path: "owner", message: "the address's checksum (its mix of capitals) is wrong: check it, or send it all lower case" });
  const a = x.amount as In | undefined;
  if (!a || typeof a !== "object" || Array.isArray(a)) problems.push({ path: "amount", message: 'is required: {token: "base" or "quote", amount: a number of tokens}' });
  else {
    for (const k of Object.keys(a)) if (!["token", "amount"].includes(k)) problems.push({ path: `amount.${k}`, message: "unknown field; allowed: token, amount" });
    if (a.token !== "base" && a.token !== "quote") problems.push({ path: "amount.token", message: "must be base or quote" });
    if (typeof a.amount !== "number" || !(a.amount > 0)) problems.push({ path: "amount.amount", message: "must be a number of tokens above 0" });
  }
  if (problems.length) return refusal(problems);
  const c = await common(x);
  if (failed(c)) return c;
  const { pool, rules, range, advanced, live } = c;
  const chk = checkStrategy(pool, rules, ticksFor(pool, range, live.price), live);
  if (!chk.contractAccepts) return refusal(chk.allProblems.map((m) => ({ path: "strategy", message: m })), 422);
  if (!rules.down.trigger && !rules.up.trigger) return refusal([{ path: "strategy", message: "the strategy is empty: set a step for when the price falls or rises" }]);
  try {
    const out = await prepareOpen(pool, rules, range, advanced, a as { token: "base" | "quote"; amount: number }, getAddress((x.owner as string).toLowerCase()), live);
    if ("error" in out && out.error !== undefined) return refusal([{ path: out.field ?? "", message: out.error }], out.field === "pool" || out.field === "strategy" ? 409 : 400);
    return okBody({ explain: chk.explain, advice: chk.advice, ...out });
  } catch (e) {
    return refusal([{ path: "", message: `could not read the chain: ${(e as Error).message.split("\n")[0]}` }], 503);
  }
}

/** The app's address for links (the review page): PUBLIC_APP_URL if set, else the address the request came to. */
export const appOrigin = (req: Request) => (process.env.PUBLIC_APP_URL ?? new URL(req.url).origin).replace(/\/$/, "");

const LINK_TEXT: Record<IntentKind, string> = {
  open: "Open this strategy in Alucard",
  playbook: "Open this playbook in Alucard",
  migrate: "Bring your Uniswap position into Alucard",
};

/**
 * Add the link the owner opens: /open#<the request>, which shows the strategy and its replay in the app and builds the
 * calls for the wallet they connect (lib/intent.ts: no storage, and a checksum, so a link changed in passing is
 * refused). `markdown` is that link as one line for the chat. `callsUrl` is the review of these exact calls (/sign).
 */
export async function withReview(r: Result, origin: string, kind: IntentKind, x: In): Promise<Result> {
  const b = r.body as { ok?: boolean; chainId?: number; from?: string; transactions?: { to: string; data: string; value: string; gas?: string }[] };
  if (!b.ok) return r;
  const url = `${origin}/open#${await encodeIntent(kind, chainInfo().chainId, x)}`;
  const markdown = `[${LINK_TEXT[kind]} and sign · ${new URL(origin).host}](${url})`;
  let callsUrl: string | undefined;
  if (b.transactions?.length && b.from && b.chainId) {
    const json = reviewJson(b.chainId, b.from, b.transactions);
    const id = await putReview(json);
    callsUrl = id ? `${origin}/sign/${id}` : `${origin}/sign#${encodeReview(b.chainId, b.from, b.transactions)}`;
  }
  return {
    ...r,
    body: {
      ...r.body,
      review: {
        url,
        markdown,
        ...(callsUrl ? { callsUrl } : {}),
        note: "Show the owner `markdown` as it is, on one line: a link, no calldata. Copy it exactly, never retype it (the page refuses a changed link). They open it in their own browser, where their wallet is: the app shows the strategy and its replay, lets them change the amount, builds the calls for the wallet they connect, says what each one does, and sends them from it.",
      },
    },
  };
}

// a stand-in owner for a preview: never sent anything; only read to size the deposit and list approvals
const PREVIEW_OWNER = "0x000000000000000000000000000000000000dEaD";

/**
 * prepare (open) or playbookPrepare, with the owner optional: without one, the answer is a preview (the strategy in
 * words, the deposit, exit costs) and the link, and no calls: the page builds them for the wallet the owner connects.
 */
export async function prepareFor(kind: "open" | "playbook", x: In, origin: string): Promise<Result> {
  const preview = x.owner === undefined;
  const run = kind === "open" ? prepare : playbookPrepare;
  const r = await withReview(await run(preview ? { ...x, owner: PREVIEW_OWNER } : x), origin, kind, x);
  if (!preview || !r.body.ok) return r;
  const { transactions: _t, from: _f, note: _n, review, ...rest } = r.body as Record<string, unknown> & { review: Record<string, unknown> };
  const { callsUrl: _c, ...link } = review;
  return { ...r, body: { ...rest, preview: true, note: "No owner was given, so there are no calls yet: the page builds them for the wallet the owner connects.", review: link } };
}

// ---------------------------------------------------------------- playbooks: an agent switches between approved strategies

const addr = (x: unknown) => typeof x === "string" && /^0x[0-9a-fA-F]{40}$/.test(x);

/** POST /api/v1/playbooks/prepare: the owner's calls to open a position with a book of strategies and an agent. */
export async function playbookPrepare(x: In): Promise<Result> {
  const problems: Problem[] = [];
  unknownFields(x, ["pool", "strategies", "range", "settings", "owner", "amount", "agent", "cooldownMinutes", "maxSwitchesPerDay"], problems);
  for (const k of ["owner", "agent"] as const) if (!addr(x[k])) problems.push({ path: k, message: k === "owner" ? "the wallet that will sign and own the vault: 0x and 40 hex digits" : "the address the agent signs its switches with: 0x and 40 hex digits" });
  if (addr(x.agent) && /^0x0{40}$/.test(x.agent as string)) problems.push({ path: "agent", message: "give the agent's address (the owner can remove it later with setAgent)" });
  const cooldown = x.cooldownMinutes ?? 60;
  if (typeof cooldown !== "number" || !Number.isInteger(cooldown) || cooldown < MIN_COOLDOWN_MINUTES || cooldown > 30 * 24 * 60)
    problems.push({ path: "cooldownMinutes", message: `whole minutes between the agent's switches: ${MIN_COOLDOWN_MINUTES} to 43200 (default 60)` });
  const perDay = x.maxSwitchesPerDay ?? 6;
  if (typeof perDay !== "number" || !Number.isInteger(perDay) || perDay < 1 || perDay > MAX_SWITCHES_PER_DAY)
    problems.push({ path: "maxSwitchesPerDay", message: `switches the agent may make per UTC day: 1 to ${MAX_SWITCHES_PER_DAY} (default 6)` });
  const a = x.amount as In | undefined;
  if (!a || typeof a !== "object" || Array.isArray(a)) problems.push({ path: "amount", message: 'is required: {token: "base" or "quote", amount: a number of tokens}' });
  else {
    for (const k of Object.keys(a)) if (!["token", "amount"].includes(k)) problems.push({ path: `amount.${k}`, message: "unknown field; allowed: token, amount" });
    if (a.token !== "base" && a.token !== "quote") problems.push({ path: "amount.token", message: "must be base or quote" });
    if (typeof a.amount !== "number" || !(a.amount > 0)) problems.push({ path: "amount.amount", message: "must be a number of tokens above 0" });
  }
  const list = x.strategies;
  const book: Rules[] = [];
  if (!Array.isArray(list) || list.length < MIN_STRATEGIES || list.length > MAX_STRATEGIES)
    problems.push({ path: "strategies", message: `${MIN_STRATEGIES} to ${MAX_STRATEGIES} strategies, each in the strategy format; the first is live when the position opens` });
  else
    list.forEach((st, i) => {
      const r = readRules(st, `strategies[${i}]`);
      problems.push(...r.problems);
      if (r.rules) book.push(r.rules);
    });
  const pool = findPool(x.pool);
  if (!pool) problems.push({ path: "pool", message: "unknown pool: give its index or name from list_pools / GET /api/v1/pools" });
  const g = readRange(x.range);
  const adv = readAdvanced(x.settings);
  problems.push(...g.problems, ...adv.problems);
  if (problems.length || !pool || !g.range || !adv.advanced) return refusal(problems);
  let live: LiveState;
  try {
    live = await liveState(pool);
  } catch {
    return refusal([{ path: "pool", message: "could not read the pool's price from the chain right now; try again" }], 503);
  }
  try {
    const out = await preparePlaybook(pool, book, g.range, adv.advanced, a as Amount, getAddress((x.owner as string).toLowerCase()), getAddress((x.agent as string).toLowerCase()), cooldown as number, perDay as number, live);
    if ("problems" in out) return refusal(out.problems as Problem[], out.status as number);
    return okBody(out);
  } catch (e) {
    return refusal([{ path: "", message: `could not read the chain: ${(e as Error).message.split("\n")[0]}` }], 503);
  }
}

/** GET /api/v1/playbooks/{vault}: the book, the live strategy, what the agent may do now, and the position. */
export async function playbookRead(x: In): Promise<Result> {
  try {
    const v = await knownVault(x.vault);
    if ("problems" in v) return refusal(v.problems, v.status);
    return okBody(await readPlaybook(v.vault));
  } catch (e) {
    return refusal([{ path: "", message: `could not read the chain: ${(e as Error).message.split("\n")[0]}` }], 503);
  }
}

/** POST /api/v1/playbooks/switch {vault, to}: the agent's unsigned switchTo, simulated from the agent's address. */
export async function playbookSwitch(x: In): Promise<Result> {
  const problems: Problem[] = [];
  unknownFields(x, ["vault", "to"], problems);
  if (typeof x.to !== "number" || !Number.isInteger(x.to)) problems.push({ path: "to", message: "the index of a strategy in the vault's book" });
  if (problems.length) return refusal(problems);
  try {
    const v = await knownVault(x.vault);
    if ("problems" in v) return refusal(v.problems, v.status);
    const out = await prepareSwitch(v.vault, x.to as number);
    if ("problems" in out) return refusal(out.problems as Problem[], out.status as number, { state: out.state });
    return okBody(out);
  } catch (e) {
    return refusal([{ path: "", message: `could not read the chain: ${(e as Error).message.split("\n")[0]}` }], 503);
  }
}

// ---------------------------------------------------------------- migrate: an existing Uniswap position under a strategy

/** An existing Uniswap v3 or v4 position, closed on Uniswap's own contract and reopened with a strategy. */
export async function migrate(x: In): Promise<Result> {
  const problems: Problem[] = [];
  unknownFields(x, ["position", "pool", "strategy", "range", "settings", "owner"], problems);
  const pos = x.position as In | undefined;
  let version: "v3" | "v4" | undefined;
  let tokenId: bigint | undefined;
  if (!pos || typeof pos !== "object" || Array.isArray(pos)) problems.push({ path: "position", message: 'is required: {version: "v3" or "v4", tokenId: the Uniswap position NFT id}' });
  else {
    for (const k of Object.keys(pos)) if (!["version", "tokenId"].includes(k)) problems.push({ path: `position.${k}`, message: "unknown field; allowed: version, tokenId" });
    if (pos.version !== "v3" && pos.version !== "v4") problems.push({ path: "position.version", message: "v3 (NonfungiblePositionManager) or v4 (PositionManager)" });
    else version = pos.version;
    const id = pos.tokenId;
    if ((typeof id === "number" && Number.isSafeInteger(id) && id > 0) || (typeof id === "string" && /^[1-9]\d{0,77}$/.test(id))) tokenId = BigInt(id);
    else problems.push({ path: "position.tokenId", message: "the position NFT id: a whole number above 0 (a string for big ids)" });
  }
  if (x.owner !== undefined && (typeof x.owner !== "string" || !isAddress(x.owner, { strict: false }))) problems.push({ path: "owner", message: "0x and 40 hex digits" });
  const r = readRules(x.strategy);
  const g = x.range === undefined ? { range: undefined, problems: [] } : readRange(x.range);
  const a = readAdvanced(x.settings);
  problems.push(...r.problems, ...g.problems, ...a.problems);
  if (problems.length || !r.rules || !a.advanced || !version || tokenId === undefined) return refusal(problems);
  if (!r.rules.down.trigger && !r.rules.up.trigger) return refusal([{ path: "strategy", message: "the strategy is empty: set a step for when the price falls or rises" }]);
  try {
    const e = await readSource({ version, tokenId });
    if ("error" in e) return refusal([{ path: "position.tokenId", message: e.error }], e.status);
    if (typeof x.owner === "string" && x.owner.toLowerCase() !== e.owner.toLowerCase())
      return refusal([{ path: "owner", message: `this position belongs to ${e.owner}: only that wallet can close it` }], 409);
    if (e.liquidity === 0n) return refusal([{ path: "position.tokenId", message: "this position has no liquidity left: there is nothing to move (collect its fees on Uniswap)" }], 409);
    const fits = targetsFor(e);
    if (!fits.length) return refusal([{ path: "position", message: "no Alucard pool has this position's two tokens: list_pools shows the pairs there are" }], 409);
    let pool = fits[0];
    if (x.pool !== undefined) {
      const want = findPool(x.pool);
      if (!want) return refusal([{ path: "pool", message: "unknown pool: give its index or name from list_pools" }]);
      if (!fits.some((p) => p.index === want.index)) return refusal([{ path: "pool", message: `pool ${want.index} does not hold this position's two tokens; these do: ${fits.map((p) => p.index).join(", ")}` }]);
      pool = want;
    }
    const live = await liveState(pool);
    const out = await prepareMigrate({ source: e, pool, rules: r.rules, range: g.range ?? undefined, advanced: a.advanced, live });
    if (out.status !== 200) return refusal(out.errors as Problem[], out.status);
    return okBody(out.body as object);
  } catch (err) {
    return refusal([{ path: "", message: `could not read the chain: ${(err as Error).message.split("\n")[0]}` }], 503);
  }
}

// ---------------------------------------------------------------- research

export async function research(x: In): Promise<Result> {
  const problems: Problem[] = [];
  unknownFields(x, ["pool", "candidates", "select", "range", "settings", "history", "depositUsd", "windowDays", "everyDays", "purpose"], problems);
  const rule = x.select ?? "mostWindowsBeatNoStrategy";
  if (typeof rule !== "string" || !(rule in SELECT_RULES)) problems.push({ path: "select", message: `one of: ${Object.keys(SELECT_RULES).join(", ")}` });
  const num = (k: string, lo: number, hi: number, dflt: number) => {
    const v = x[k];
    if (v === undefined) return dflt;
    if (typeof v !== "number" || !Number.isInteger(v) || v < lo || v > hi) problems.push({ path: k, message: `a whole number from ${lo} to ${hi}` });
    return v as number;
  };
  const windowDays = num("windowDays", 7, 45, 21);
  const everyDays = num("everyDays", 1, 30, 7);
  const depositUsd = num("depositUsd", 10, 1e9, 10_000);
  if (x.history !== undefined && typeof x.history !== "string") problems.push({ path: "history", message: "a recorded history id from list_pools" });
  if (x.purpose !== undefined && (typeof x.purpose !== "string" || x.purpose.length > 500)) problems.push({ path: "purpose", message: "what the owner asked for, in up to 500 characters" });
  const g = readRange(x.range);
  problems.push(...g.problems);
  const candidates = g.range ? readCandidates(x.candidates, g.range, problems) : [];
  if (problems.length) return refusal(problems);
  // the shared fields, checked once (the strategy here is a stand-in: candidates carry their own)
  const c = await common({ pool: x.pool, strategy: {}, range: x.range, settings: x.settings });
  if (failed(c)) return c;
  return runResearch(c, candidates, { rule: rule as SelectRule, history: x.history as string | undefined, depositUsd, windowDays, everyDays, purpose: x.purpose as string | undefined });
}

export function verify(x: In): Result {
  const v = verifyReport(x.report, x.signature);
  return v.note ? refusal([{ path: "", message: v.note }]) : okBody(v);
}

// ---------------------------------------------------------------- alerts (Hedera HCS)

/** Recent alerts for an owner from Alucard's public Hedera Consensus Service topic. */
export async function alerts(x: In): Promise<Result> {
  const problems: Problem[] = [];
  unknownFields(x, ["owner", "since", "limit"], problems);
  let owner: string | undefined;
  if (x.owner !== undefined) {
    if (typeof x.owner !== "string" || !isAddress(x.owner, { strict: false })) {
      problems.push({ path: "owner", message: "0x and 40 hex digits" });
    } else {
      owner = getAddress(x.owner);
    }
  }
  let since: number | undefined;
  if (x.since !== undefined) {
    if (typeof x.since === "number" && Number.isFinite(x.since) && x.since >= 0) {
      since = Math.floor(x.since);
    } else if (typeof x.since === "string" && !Number.isNaN(Date.parse(x.since))) {
      since = Math.floor(Date.parse(x.since) / 1000);
    } else {
      problems.push({ path: "since", message: "unix seconds (>= 0) or an ISO date like 2026-12-06T00:00:00Z" });
    }
  }
  let limit = 50;
  if (x.limit !== undefined) {
    if (typeof x.limit !== "number" || !Number.isInteger(x.limit) || x.limit < 1 || x.limit > 100) {
      problems.push({ path: "limit", message: "a whole number from 1 to 100" });
    } else {
      limit = x.limit;
    }
  }
  if (problems.length) return refusal(problems);
  try {
    const out = await readAlerts({ owner, since, limit });
    return okBody(out);
  } catch (e) {
    return refusal([{ path: "", message: `could not read Hedera alerts: ${(e as Error).message.split("\n")[0]}` }], 503);
  }
}
