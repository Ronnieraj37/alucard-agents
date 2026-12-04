// GET /api/v1 — what the agent API does, its endpoints, the strategy format and examples, in one JSON an agent can
// read before its first call.
import { ACTION_KINDS, TRIGGER_KINDS } from "@/lib/agent/schema";
import { ok, options } from "@/lib/agent/http";
import { DEFAULT_ADVANCED, MAX_HOLD_MINUTES, MAX_RUNS } from "@/lib/rules";

export const runtime = "nodejs";
export const OPTIONS = options;

const EXAMPLE = {
  pool: 1,
  range: { lowPct: -5, highPct: 5 },
  strategy: {
    down: { trigger: { kind: "leave" }, actions: [{ kind: "withdraw", pct: 100 }] },
    up: { trigger: { kind: "leave" }, actions: [{ kind: "follow", widthPct: 5 }], repeat: true, maxRuns: 5 },
  },
  settings: DEFAULT_ADVANCED,
};

export function GET() {
  return ok({
    name: "Alucard agent API",
    what: "Write, check, replay and open strategies for Uniswap v4 liquidity positions. Alucard does not pick strategies or promise returns: an agent proposes, the owner signs, and the contracts enforce every limit. Nothing here signs or holds money.",
    endpoints: [
      { method: "GET", path: "/api/v1/pools", does: "the pools, their price now, which pools each can move into, and which histories a replay can use" },
      { method: "POST", path: "/api/v1/strategies/check", body: "{pool, strategy, range?, settings?, depositUsd?}", does: "whether the contract accepts it, problems by place, advice, plain English, and who runs it (hook or keepers); instant" },
      { method: "POST", path: "/api/v1/strategies/replay", body: "{pool, strategy, range?, settings?, history?, days?, start?, depositUsd?, windows?, events?}", does: "replay on real swaps next to no strategy and to holding; windows: true replays many windows and counts how often it did better" },
      { method: "POST", path: "/api/v1/positions/prepare", body: "{pool, strategy, range?, settings?, owner, amount: {token, amount}}", does: "unsigned transactions (approvals, then join or createOrder) for the owner's wallet to send" },
    ],
    errors: "every refusal is {ok:false, errors:[{path, message}]}; path names the field to fix",
    format: {
      pool: "a pool index or name from /api/v1/pools; prices are always quote per 1 base (see priceMeans)",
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
          convert: "{to: base | quote} swap it all to one token",
          readd: "{} put it back into the same range (compound)",
          follow: "{widthPct} re-centre around the price, ±widthPct",
          move: "{to?} move the money per plan (wait in one token, or park in another pool) and come back by plan.back",
        },
        actionKinds: ACTION_KINDS,
        plan: "{where: wait | park, parkPool?, parkWidthPct?, returnTo: same | recentre, back: {down: Lane, up: Lane}}: where moved money goes and when it comes back",
      },
      settings: `{keeperFeeBps 0-100, slippagePct 0.1-25.5, expiryDays 1-365}; defaults ${JSON.stringify(DEFAULT_ADVANCED)}. The keeper fee is paid from the position each time a keeper runs a step.`,
      replay: "history: an id from the pool's histories (recorded mainnet swaps, 2026-04-05 to 2026-10-03) or \"chainlink\" (last 180 days, fees a lower bound); days 1-180 (default 30); start: a date; depositUsd (default 10000)",
    },
    example: { check: EXAMPLE, replay: { ...EXAMPLE, windows: { windowDays: 30, everyDays: 7 } } },
    honesty: "A replay is evidence about the past, not a forecast. Compare a strategy with noStrategy and hold over many windows before trusting it; the owner judges.",
  });
}
