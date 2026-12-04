// POST /api/v1/research {pool, candidates, select?, range?, settings?, history?, depositUsd?, windowDays?, everyDays?, purpose?}
// Tries every candidate on training history, lets the selection rule pick one, and scores only that one on held-out
// history the agent never saw. Returns a signed report of every trial (lib/agent/research.ts).
import { research } from "@/lib/agent/handlers";
import { limited, options, readBody, send } from "@/lib/agent/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;
export const OPTIONS = options;

export async function POST(req: Request) {
  const busy = limited(req, "research", 6);
  if (busy) return busy;
  const b = await readBody(req);
  return b instanceof Response ? b : send(await research(b));
}
