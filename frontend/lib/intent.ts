// What an agent suggests, as a link the owner opens in the app (built during ETHGlobal Agentic Markets).
//
// The link carries the agent's request, not transactions: the pool, the strategy (or the book of a playbook, or the
// Uniswap position to bring over), the range and the amount. It never carries the owner: /open shows the strategy and
// its replay, lets the owner change the amount, and builds the calls for the wallet they connect, through the same
// API an agent uses. The calls are then decoded and checked on the page like any review (lib/review.ts).
//
// Format: base64url(deflate-raw(JSON)) "." checksum, the checksum being the first 8 base64url characters of the
// SHA-256 of what precedes it. An agent that changes a character while passing the link on breaks the checksum, and
// the page refuses it rather than read a different strategy. No storage: the link is the whole request. Works in the
// browser and in Node (CompressionStream, crypto.subtle).

export type IntentKind = "open" | "playbook" | "migrate";
export type Intent = { v: 1; kind: IntentKind; chainId: number; req: Record<string, unknown> };

const KINDS: IntentKind[] = ["open", "playbook", "migrate"];
const MAX_LINK = 6000;

const toB64 = (u8: Uint8Array) => btoa(Array.from(u8, (c) => String.fromCharCode(c)).join("")).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const fromB64 = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4)), (c) => c.charCodeAt(0));
const through = async (bytes: Uint8Array, t: CompressionStream | DecompressionStream) =>
  new Uint8Array(await new Response(new Blob([bytes as BlobPart]).stream().pipeThrough(t)).arrayBuffer());
const sum = async (s: string) => toB64(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)))).slice(0, 8);

/** The #fragment of an /open link for this request. The owner is never in it. */
export async function encodeIntent(kind: IntentKind, chainId: number, req: Record<string, unknown>): Promise<string> {
  const { owner: _owner, ...rest } = req;
  const body = toB64(await through(new TextEncoder().encode(JSON.stringify({ v: 1, kind, chainId, req: rest } satisfies Intent)), new CompressionStream("deflate-raw")));
  return `${body}.${await sum(body)}`;
}

const DAMAGED = "This link is damaged: it was changed after your agent made it (probably while being copied), so Alucard will not guess what it said. Ask your agent for the link again, and to pass it on exactly as the tool returned it.";

/** The request in an /open link's #fragment, or why it cannot be read. */
export async function decodeIntent(fragment: string): Promise<{ intent: Intent } | { error: string }> {
  const f = fragment.replace(/^#/, "");
  const dot = f.lastIndexOf(".");
  if (dot < 1 || f.length > MAX_LINK) return { error: DAMAGED };
  const body = f.slice(0, dot);
  if (f.slice(dot + 1) !== (await sum(body))) return { error: DAMAGED };
  let x: Partial<Intent>;
  try {
    x = JSON.parse(new TextDecoder().decode(await through(fromB64(body), new DecompressionStream("deflate-raw"))));
  } catch {
    return { error: DAMAGED };
  }
  if (x?.v !== 1 || !KINDS.includes(x.kind as IntentKind) || typeof x.chainId !== "number" || !x.req || typeof x.req !== "object" || Array.isArray(x.req))
    return { error: "This link is not a suggestion from an Alucard agent." };
  if ("owner" in x.req) return { error: "This link names a wallet; Alucard links never do. Do not use it." };
  return { intent: x as Intent };
}
