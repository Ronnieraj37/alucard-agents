// GET /api/v1/alerts?owner=0x...&since=<unix>&limit=50 — recent alerts from Hedera HCS (lib/agent/handlers.ts).
import { alerts } from "@/lib/agent/handlers";
import { limited, options, send } from "@/lib/agent/http";

export const runtime = "nodejs";
export const OPTIONS = options;

export async function GET(req: Request) {
  const hit = limited(req, "alerts", 60);
  if (hit) return hit;

  const url = new URL(req.url);
  const input: Record<string, unknown> = {};
  for (const [k, v] of url.searchParams.entries()) {
    if (k === "limit") {
      const n = Number(v);
      input.limit = v !== "" && Number.isFinite(n) ? n : v;
    } else if (k === "since") {
      const n = Number(v);
      input.since = v !== "" && /^\d+(\.\d+)?$/.test(v) && Number.isFinite(n) ? n : v;
    } else {
      input[k] = v;
    }
  }

  return send(await alerts(input));
}
