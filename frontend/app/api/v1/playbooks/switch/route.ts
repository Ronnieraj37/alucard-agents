// POST /api/v1/playbooks/switch {vault, to}: the agent's own unsigned switchTo(to), checked against the vault's limits
// and simulated from the agent's address. The agent signs it with its key; the API never signs.
import { playbookSwitch } from "@/lib/agent/handlers";
import { limited, options, readBody, send } from "@/lib/agent/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const OPTIONS = options;

export async function POST(req: Request) {
  const busy = limited(req, "playbook-switch", 60);
  if (busy) return busy;
  const b = await readBody(req);
  return b instanceof Response ? b : send(await playbookSwitch(b));
}
