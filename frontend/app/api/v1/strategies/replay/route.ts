// POST /api/v1/strategies/replay {pool, strategy, range?, settings?, history?, days?, start?, depositUsd?, windows?, events?}
// Replays the strategy on real history with the app's backtest engine (the same steps the contract runs) next to the
// same position with no strategy and to holding the tokens. With `windows`, it replays many windows across the
// history and reports how often the strategy did better, so one lucky period does not decide. A replay is evidence,
// not a forecast: it never says a strategy will earn.
import { replay } from "@/lib/agent/handlers";
import { limited, options, readBody, send } from "@/lib/agent/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;
export const OPTIONS = options;

export async function POST(req: Request) {
  const busy = limited(req, "replay", 20);
  if (busy) return busy;
  const b = await readBody(req);
  return b instanceof Response ? b : send(await replay(b));
}
