// GET /api/v1/pools — every pool Alucard knows on this chain, its price now, what it can move into, and which
// histories a replay can use for it.
import { listPools } from "@/lib/agent/core";
import { limited, ok, options, refuse } from "@/lib/agent/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const OPTIONS = options;

export async function GET(req: Request) {
  if (limited(req, 60)) return refuse([{ path: "", message: "too many calls: at most 60 a minute" }], 429);
  return ok({ pools: await listPools() });
}
