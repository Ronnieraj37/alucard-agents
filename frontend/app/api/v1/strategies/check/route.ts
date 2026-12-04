// POST /api/v1/strategies/check {pool, strategy, range?, settings?, depositUsd?}
// Whether the contract would accept the strategy, every problem by its place, the builder's advice, the strategy in
// plain English, and who would run it (the hook inside swaps, or keepers). Free and instant: no history is replayed.
import { check } from "@/lib/agent/handlers";
import { limited, options, readBody, send } from "@/lib/agent/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;
export const OPTIONS = options;

export async function POST(req: Request) {
  const busy = limited(req, "check", 120);
  if (busy) return busy;
  const b = await readBody(req);
  return b instanceof Response ? b : send(await check(b));
}
