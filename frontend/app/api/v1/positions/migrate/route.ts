// POST /api/v1/positions/migrate {position: {version: "v3"|"v4", tokenId}, strategy, pool?, range?, settings?, owner?}
// An existing Uniswap position under a strategy: the unsigned calls that close it on Uniswap's own position manager
// (v4 PositionManager or v3 NonfungiblePositionManager) and reopen the same tokens in an Alucard pool with the
// strategy. The API never signs and never holds money; only the wallet holding the position NFT can send the first call.
import { appOrigin, migrate, withReview } from "@/lib/agent/handlers";
import { limited, options, readBody, send } from "@/lib/agent/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;
export const OPTIONS = options;

export async function POST(req: Request) {
  const busy = limited(req, "migrate", 30);
  if (busy) return busy;
  const b = await readBody(req);
  return b instanceof Response ? b : send(await withReview(await migrate(b), appOrigin(req), "migrate", b));
}
