// The HTTP side of the agent API: JSON in and out, CORS open (any agent may call it; nothing here signs or holds
// money), a per-caller rate limit, and one reader for the fields every endpoint shares (pool, strategy, range,
// settings). Every refusal is {ok:false, errors:[{path, message}]} so an agent can fix the exact field.
import { NextResponse } from "next/server";
import type { Pool } from "../pools";
import type { Advanced, Rules } from "../rules";
import { API_VERSION, type LiveState, chainInfo, findPool, liveState } from "./core";
import { type Problem, type RangeInput, readAdvanced, readRange, readRules } from "./schema";

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-allow-headers": "content-type",
};

export const ok = (body: object, status = 200) => NextResponse.json({ ok: true, apiVersion: API_VERSION, chain: chainInfo(), ...body }, { status, headers: CORS });
export const refuse = (errors: Problem[], status = 400, extra: object = {}) => NextResponse.json({ ok: false, apiVersion: API_VERSION, errors, ...extra }, { status, headers: CORS });
export const options = () => new Response(null, { status: 204, headers: CORS });

const hits = new Map<string, number[]>();
/** At most `perMinute` calls a minute per caller (by forwarded IP). */
export function limited(req: Request, perMinute: number) {
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "local";
  const now = Date.now();
  const h = (hits.get(ip) ?? []).filter((t) => now - t < 60_000);
  h.push(now);
  hits.set(ip, h);
  return h.length > perMinute;
}

export async function body(req: Request): Promise<{ value: Record<string, unknown> } | { error: Response }> {
  try {
    const v = await req.json();
    if (!v || typeof v !== "object" || Array.isArray(v)) return { error: refuse([{ path: "", message: "the body must be a JSON object" }]) };
    return { value: v };
  } catch {
    return { error: refuse([{ path: "", message: "the body is not valid JSON" }]) };
  }
}

export type Common = { pool: Pool; rules: Rules; range: RangeInput; advanced: Advanced; live: LiveState };

/** pool + strategy + range + settings, all checked, and the pool's live price. */
export async function common(b: Record<string, unknown>): Promise<{ value: Common } | { error: Response }> {
  const problems: Problem[] = [];
  const pool = findPool(b.pool);
  if (!pool) problems.push({ path: "pool", message: "unknown pool: give its index or name from GET /api/v1/pools" });
  const r = readRules(b.strategy);
  const g = readRange(b.range);
  const a = readAdvanced(b.settings);
  problems.push(...r.problems, ...g.problems, ...a.problems);
  if (problems.length || !pool || !r.rules || !g.range || !a.advanced) return { error: refuse(problems) };
  let live: LiveState;
  try {
    live = await liveState(pool);
  } catch {
    return { error: refuse([{ path: "pool", message: "could not read the pool's price from the chain right now; try again" }], 503) };
  }
  return { value: { pool, rules: r.rules, range: g.range, advanced: a.advanced, live } };
}

/** A date as unix seconds: a number of seconds, or an ISO date. */
export function readTime(x: unknown, path: string, problems: Problem[]): number | undefined {
  if (x === undefined) return undefined;
  if (typeof x === "number" && Number.isFinite(x) && x > 1e9 && x < 1e10) return Math.floor(x);
  if (typeof x === "string" && !Number.isNaN(Date.parse(x))) return Math.floor(Date.parse(x) / 1000);
  problems.push({ path, message: "a date: unix seconds or an ISO date like 2026-06-01" });
  return undefined;
}
