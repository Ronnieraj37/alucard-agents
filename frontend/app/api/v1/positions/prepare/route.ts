// POST /api/v1/positions/prepare {pool, strategy, range?, settings?, owner, amount: {token: "base"|"quote", amount}}
// The unsigned transactions that open the position with this strategy from `owner`'s wallet: any approvals still
// missing, then SharedPositions.join (the hook runs it) or ConditionalOrders.createOrder (keepers run it). The API
// never signs and never holds money; whoever sends the last transaction owns the position.
import { appOrigin, prepare, withReview } from "@/lib/agent/handlers";
import { limited, options, readBody, send } from "@/lib/agent/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;
export const OPTIONS = options;

export async function POST(req: Request) {
  const busy = limited(req, "prepare", 30);
  if (busy) return busy;
  const b = await readBody(req);
  return b instanceof Response ? b : send(await withReview(await prepare(b), appOrigin(req)));
}
