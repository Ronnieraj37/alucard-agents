// POST /api/v1/playbooks/prepare {pool, strategies: [...], agent, owner, amount, range?, settings?, cooldownMinutes?, maxSwitchesPerDay?}
// The owner's unsigned calls to open a position in their own PlaybookVault with a book of 2 to 8 approved strategies.
// The agent named may then only switch the position between them (src/agents/PlaybookVault.sol). Built during ETHGlobal
// Agentic Markets.
import { appOrigin, playbookPrepare, withReview } from "@/lib/agent/handlers";
import { limited, options, readBody, send } from "@/lib/agent/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;
export const OPTIONS = options;

export async function POST(req: Request) {
  const busy = limited(req, "playbook", 30);
  if (busy) return busy;
  const b = await readBody(req);
  return b instanceof Response ? b : send(await withReview(await playbookPrepare(b), appOrigin(req)));
}
