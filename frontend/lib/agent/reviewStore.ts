// Short review links (built during ETHGlobal Agentic Markets). A review link that carries its transactions in the
// #fragment is about 2,000 characters: agents retype it, a character changes, and the page cannot read it. So the
// server keeps each review under the first 16 characters of the SHA-256 of its exact JSON, and the link is
// /sign/<id>. The page fetches the JSON and refuses it unless its own hash of the text starts with the id, so the
// server cannot change what is signed either. The calls are not secret (they go on chain when sent).
//
// Storage: an Upstash Redis over its REST API (KV_REST_API_URL and KV_REST_API_TOKEN, as Vercel's Upstash
// integration sets them, or UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN). Without one, a local server keeps
// them in memory; a deployment without one has no short links, and the long #fragment link is the only one.

import { createHash } from "node:crypto";

const TTL_SECONDS = 7 * 24 * 3600;
// on globalThis: each route bundle loads its own copy of this module, and they must share one store
const g = globalThis as { __alucardReviews?: Map<string, { json: string; until: number }> };
const memory = (g.__alucardReviews ??= new Map());

const redis = () => {
  const url = process.env.KV_REST_API_URL ?? process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN ?? process.env.UPSTASH_REDIS_REST_TOKEN;
  return url && token ? { url: url.replace(/\/$/, ""), token } : null;
};

/** Where reviews are kept here: "redis", "memory" (one local process), or null (no short links). */
export const reviewStore = (): "redis" | "memory" | null => (redis() ? "redis" : process.env.VERCEL ? null : "memory");

/** The id of a review's exact JSON text: the first 16 base64url characters of its SHA-256 (96 bits). */
export const reviewId = (json: string) => createHash("sha256").update(json).digest("base64url").slice(0, 16);

async function command(args: (string | number)[]): Promise<unknown> {
  const r = redis()!;
  const res = await fetch(r.url, { method: "POST", headers: { authorization: `Bearer ${r.token}`, "content-type": "application/json" }, body: JSON.stringify(args), cache: "no-store" });
  if (!res.ok) throw new Error(`review store: ${res.status}`);
  return ((await res.json()) as { result?: unknown }).result;
}

/** Keep a review for a week; its id, or null if this server keeps none (or the store failed). */
export async function putReview(json: string): Promise<string | null> {
  const id = reviewId(json);
  const where = reviewStore();
  if (where === "memory") {
    memory.set(id, { json, until: Date.now() + TTL_SECONDS * 1000 });
    return id;
  }
  if (where === "redis") {
    try {
      // Rewriting is harmless: the id is the hash of the text, so an id can only ever hold the same calls.
      await command(["SET", `review:${id}`, json, "EX", TTL_SECONDS]);
      return id;
    } catch {
      return null;
    }
  }
  return null;
}

/** A kept review's JSON text, or null if there is none (unknown, expired, or no store). */
export async function getReview(id: string): Promise<string | null> {
  if (!/^[A-Za-z0-9_-]{16}$/.test(id)) return null;
  const where = reviewStore();
  if (where === "memory") {
    const m = memory.get(id);
    return m && m.until > Date.now() ? m.json : null;
  }
  if (where === "redis") {
    const v = await command(["GET", `review:${id}`]);
    return typeof v === "string" ? v : null;
  }
  return null;
}
