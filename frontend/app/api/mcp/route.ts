// POST /api/mcp — the Alucard MCP server (Streamable HTTP, stateless, JSON responses). Add it to an MCP client by URL,
// e.g. `claude mcp add --transport http alucard https://<host>/api/mcp`. Tools: lib/agent/mcp.ts.
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { CORS, limited, options } from "@/lib/agent/http";
import { appOrigin } from "@/lib/agent/handlers";
import { makeServer } from "@/lib/agent/mcp";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;
export const OPTIONS = options;

const withCors = (res: Response) => {
  const h = new Headers(res.headers);
  for (const [k, v] of Object.entries(CORS)) h.set(k, v);
  return new Response(res.body, { status: res.status, headers: h });
};

export async function POST(req: Request) {
  const busy = limited(req, "mcp", 120);
  if (busy) return busy;
  const server = makeServer(appOrigin(req));
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  await server.connect(transport);
  try {
    return withCors(await transport.handleRequest(req));
  } finally {
    await server.close();
  }
}

// stateless: no stream to open and no session to end
const notHere = () =>
  withCors(Response.json({ jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed: this server is stateless; POST JSON-RPC to /api/mcp" }, id: null }, { status: 405, headers: { allow: "POST, OPTIONS" } }));
export const GET = notHere;
export const DELETE = notHere;
