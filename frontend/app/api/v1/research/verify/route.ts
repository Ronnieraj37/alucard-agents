// POST /api/v1/research/verify {report, signature} — whether a research report is unchanged since this server signed it.
import { verify } from "@/lib/agent/handlers";
import { limited, options, readBody, send } from "@/lib/agent/http";

export const runtime = "nodejs";
export const OPTIONS = options;

export async function POST(req: Request) {
  const busy = limited(req, "verify", 60);
  if (busy) return busy;
  const b = await readBody(req);
  return b instanceof Response ? b : send(verify(b));
}
