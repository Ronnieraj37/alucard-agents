// POST /api/v1/positions/prepare {pool, strategy, range?, settings?, owner, amount: {token: "base"|"quote", amount}}
// The unsigned transactions that open the position with this strategy from `owner`'s wallet: any approvals still
// missing, then SharedPositions.join (the hook runs it) or ConditionalOrders.createOrder (keepers run it). The API
// never signs and never holds money; whoever sends the last transaction owns the position.
import { checkStrategy, prepareOpen, ticksFor } from "@/lib/agent/core";
import { body, common, limited, ok, options, refuse } from "@/lib/agent/http";
import type { Problem } from "@/lib/agent/schema";
import { getAddress, isAddress } from "viem";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const OPTIONS = options;

const FIELDS = ["pool", "strategy", "range", "settings", "owner", "amount"];

export async function POST(req: Request) {
  if (limited(req, 30)) return refuse([{ path: "", message: "too many calls: at most 30 a minute" }], 429);
  const b = await body(req);
  if ("error" in b) return b.error;
  const x = b.value;
  const problems: Problem[] = [];
  for (const k of Object.keys(x)) if (!FIELDS.includes(k)) problems.push({ path: k, message: `unknown field; allowed: ${FIELDS.join(", ")}` });
  if (typeof x.owner !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(x.owner)) problems.push({ path: "owner", message: "the wallet that will sign: 0x and 40 hex digits" });
  // mixed case is a checksum: a wrong one is likely a typo; all-lower or all-upper has none to check
  else if (!isAddress(x.owner, { strict: /[a-f]/.test(x.owner.slice(2)) && /[A-F]/.test(x.owner.slice(2)) })) problems.push({ path: "owner", message: "the address's checksum (its mix of capitals) is wrong: check it, or send it all lower case" });
  const a = x.amount as Record<string, unknown> | undefined;
  if (!a || typeof a !== "object" || Array.isArray(a)) problems.push({ path: "amount", message: "is required: {token: \"base\" or \"quote\", amount: a number of tokens}" });
  else {
    for (const k of Object.keys(a)) if (!["token", "amount"].includes(k)) problems.push({ path: `amount.${k}`, message: "unknown field; allowed: token, amount" });
    if (a.token !== "base" && a.token !== "quote") problems.push({ path: "amount.token", message: "must be base or quote" });
    if (typeof a.amount !== "number" || !(a.amount > 0)) problems.push({ path: "amount.amount", message: "must be a number of tokens above 0" });
  }
  if (problems.length) return refuse(problems);
  const c = await common(x);
  if ("error" in c) return c.error;
  const { pool, rules, range, advanced, live } = c.value;
  const check = checkStrategy(pool, rules, ticksFor(pool, range, live.price), live);
  if (!check.contractAccepts) return refuse(check.allProblems.map((m) => ({ path: "strategy", message: m })), 422);
  if (!rules.down.trigger && !rules.up.trigger) return refuse([{ path: "strategy", message: "the strategy is empty: set a step for when the price falls or rises" }]);
  try {
    const out = await prepareOpen(pool, rules, range, advanced, a as { token: "base" | "quote"; amount: number }, getAddress((x.owner as string).toLowerCase()), live);
    if (out.error !== undefined) return refuse([{ path: out.field ?? "", message: out.error }], out.field === "pool" ? 409 : 400);
    return ok({ explain: check.explain, advice: check.advice, ...out });
  } catch (e) {
    return refuse([{ path: "", message: `could not read the chain: ${(e as Error).message.split("\n")[0]}` }], 503);
  }
}
