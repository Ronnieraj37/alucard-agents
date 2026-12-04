// POST /api/v1/strategies/check {pool, strategy, range?, settings?, depositUsd?}
// Whether the contract would accept the strategy, every problem by its place, the builder's advice, the strategy in
// plain English, and who would run it (the hook inside swaps, or keepers). Free and instant: no history is replayed.
import { checkStrategy, describePool, ticksFor } from "@/lib/agent/core";
import { body, common, limited, ok, options, refuse } from "@/lib/agent/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const OPTIONS = options;

export async function POST(req: Request) {
  if (limited(req, 120)) return refuse([{ path: "", message: "too many calls: at most 120 a minute" }], 429);
  const b = await body(req);
  if ("error" in b) return b.error;
  for (const k of Object.keys(b.value))
    if (!["pool", "strategy", "range", "settings", "depositUsd"].includes(k)) return refuse([{ path: k, message: "unknown field; allowed: pool, strategy, range, settings, depositUsd" }]);
  const c = await common(b.value);
  if ("error" in c) return c.error;
  const { pool, rules, range, live } = c.value;
  const usd = b.value.depositUsd;
  if (usd !== undefined && !(typeof usd === "number" && usd > 0)) return refuse([{ path: "depositUsd", message: "must be a number above 0" }]);
  const result = checkStrategy(pool, rules, ticksFor(pool, range, live.price), live, usd as number | undefined);
  return ok({ pool: describePool(pool, live), ...result });
}
