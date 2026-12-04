// GET /api/v1/playbooks/{vault}: a playbook vault's book in words, the live strategy, whether its agent may switch now
// (and why not), the position, and payouts waiting in the vault for the owner. Only vaults made by this chain's
// PlaybookFactory are read.
import { playbookRead } from "@/lib/agent/handlers";
import { limited, options, send } from "@/lib/agent/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const OPTIONS = options;

export async function GET(req: Request, ctx: { params: Promise<{ vault: string }> }) {
  const busy = limited(req, "playbook-read", 60);
  if (busy) return busy;
  return send(await playbookRead({ vault: (await ctx.params).vault }));
}
