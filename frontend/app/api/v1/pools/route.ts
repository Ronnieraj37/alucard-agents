// GET /api/v1/pools — every pool on this chain, its price now (and whether it is near Chainlink's), what it can move
// into, and which histories a replay can use.
import { pools } from "@/lib/agent/handlers";
import { limited, options, send } from "@/lib/agent/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const OPTIONS = options;

export async function GET(req: Request) {
  return limited(req, "pools", 60) ?? send(await pools());
}
