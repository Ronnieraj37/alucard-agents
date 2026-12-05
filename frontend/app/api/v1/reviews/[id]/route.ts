// GET /api/v1/reviews/{id}: the exact JSON of a review a prepare call kept (lib/agent/reviewStore.ts). The /sign/{id}
// page hashes this text itself and refuses it unless the hash starts with the id.
import { getReview } from "@/lib/agent/reviewStore";
import { limited, options } from "@/lib/agent/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const OPTIONS = options;

export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const busy = limited(req, "review-read", 120);
  if (busy) return busy;
  let json: string | null;
  try {
    json = await getReview((await ctx.params).id);
  } catch {
    return Response.json({ ok: false, error: "the review store did not answer; try again" }, { status: 503, headers: { "access-control-allow-origin": "*" } });
  }
  if (!json) return Response.json({ ok: false, error: "no such review: it expired (links last a week) or the id is wrong" }, { status: 404, headers: { "access-control-allow-origin": "*" } });
  return new Response(json, { headers: { "content-type": "application/json", "cache-control": "no-store", "access-control-allow-origin": "*" } });
}
