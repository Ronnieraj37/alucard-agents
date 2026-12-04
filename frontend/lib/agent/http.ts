// The HTTP side of the agent API: JSON in and out, CORS open (any agent may call it; nothing here signs or holds
// money), and a per-caller rate limit. The operations themselves are in handlers.ts, shared with the MCP server.
import { NextResponse } from "next/server";
import { type Result, refusal } from "./handlers";

export const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, DELETE, OPTIONS",
  "access-control-allow-headers": "content-type, accept, mcp-session-id, mcp-protocol-version, last-event-id",
  "access-control-expose-headers": "mcp-session-id, mcp-protocol-version",
};

export const send = (r: Result) => NextResponse.json(r.body, { status: r.status, headers: CORS });
export const options = () => new Response(null, { status: 204, headers: CORS });

const hits = new Map<string, number[]>();
/** At most `perMinute` calls a minute per caller (by forwarded IP) for this kind of call. */
export function limited(req: Request, kind: string, perMinute: number): Response | null {
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "local";
  const key = `${kind}:${ip}`;
  const now = Date.now();
  const h = (hits.get(key) ?? []).filter((t) => now - t < 60_000);
  h.push(now);
  hits.set(key, h);
  return h.length > perMinute ? send(refusal([{ path: "", message: `too many calls: at most ${perMinute} a minute` }], 429)) : null;
}

/** The JSON body, or the refusal to send. */
export async function readBody(req: Request): Promise<Record<string, unknown> | Response> {
  try {
    const v = await req.json();
    if (v && typeof v === "object" && !Array.isArray(v)) return v;
  } catch {
    return send(refusal([{ path: "", message: "the body is not valid JSON" }]));
  }
  return send(refusal([{ path: "", message: "the body must be a JSON object" }]));
}
