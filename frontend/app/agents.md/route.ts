// The plain-text guide any AI can read: GET /agents.md (lib/agentSetup.ts).
import { agentsMarkdown } from "@/lib/agentSetup";

export function GET(req: Request) {
  const origin = new URL(req.url).origin;
  return new Response(agentsMarkdown(origin), { headers: { "content-type": "text/markdown; charset=utf-8", "cache-control": "public, max-age=300" } });
}
