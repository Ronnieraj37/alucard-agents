// The review page's reader (lib/review.ts), checked the way an attacker would try it: links made by the API read
// cleanly, and a link that was edited to pay someone else, approve a stranger, call an unknown contract or send extra
// ETH is refused. Run with the API up (it asks it for real links first):
//   API=http://localhost:3100 npx tsx scripts/review-check.ts
import { encodeAbiParameters, encodeFunctionData, getAddress, maxUint256, type Hex } from "viem";
import { positionManagerAbi } from "../lib/abis-extra";
import { testTokenAbi } from "../lib/generated/abis";
import { CHAIN_ID } from "../lib/chain";
import { CORE, POOLS } from "../lib/pools";
import { createHash } from "node:crypto";
import { decodeReview, encodeReview, parseReview, reviewCalls, type ReviewPayload } from "../lib/review";
import { decodeIntent } from "../lib/intent";

/** A link body made by hand (with a valid checksum), to see what the page does with what the API never makes. */
async function encodeIntentRaw(x: object): Promise<string> {
  const z = new Uint8Array(await new Response(new Blob([JSON.stringify(x)]).stream().pipeThrough(new CompressionStream("deflate-raw"))).arrayBuffer());
  const body = Buffer.from(z).toString("base64url");
  return `${body}.${createHash("sha256").update(body).digest("base64url").slice(0, 8)}`;
}

const API = process.env.API ?? "http://localhost:3100";
const OWNER = getAddress("0x00000000000000000000000000000000000a9e17");
const THIEF = getAddress("0x000000000000000000000000000000000000dead");
let failures = 0;
const check = (ok: boolean, what: string, detail?: unknown) => {
  console.log(`${ok ? "  ok  " : "  FAIL"} ${what}`);
  if (!ok) {
    failures++;
    if (detail !== undefined) console.log("      ", JSON.stringify(detail).slice(0, 600));
  }
};
const read = (p: ReviewPayload, signer?: string) => {
  const d = decodeReview(encodeReview(p.chainId, p.from, p.txs));
  if ("error" in d) throw new Error(d.error);
  return reviewCalls(d.payload, signer);
};
const clean = (r: ReturnType<typeof reviewCalls>) => r.problems.length === 0 && r.steps.every((s) => s.problems.length === 0 && s.kind !== "unknown");

async function main() {
  console.log("links the API makes");
  const usdc = POOLS.find((p) => p.name === "WBTC_USDC_3000")!;
  const res = await fetch(`${API}/api/v1/positions/prepare`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ pool: usdc.index, owner: OWNER, amount: { token: "quote", amount: 500 }, strategy: { down: { trigger: { kind: "leave" }, actions: [{ kind: "withdraw", pct: 100 }, { kind: "convert", to: "quote" }] } } }),
  }).then((r) => r.json());
  check(res.ok && typeof res.review?.url === "string" && res.review.url.includes("/open#"), "prepare returns a link to open it in the app", res.review ?? res);
  const short = String(res.review?.callsUrl ?? "").match(/\/sign\/([A-Za-z0-9_-]{16})$/);
  check(!!short, "and a short link to review these exact calls", res.review?.callsUrl);
  const frag = encodeReview(res.chainId, res.from, res.transactions);
  if (short) {
    const kept = await fetch(`${API}/api/v1/reviews/${short[1]}`);
    const text = await kept.text();
    const hash = createHash("sha256").update(text).digest("base64url");
    check(kept.ok && hash.startsWith(short[1]), "the short link loads text that hashes to its id (what the page checks)");
    const both = parseReview(text);
    const long = decodeReview(frag);
    check(!("error" in both) && !("error" in long) && JSON.stringify(both.payload) === JSON.stringify(long.payload), "it holds exactly the calls of the long link");
    const wrong = await fetch(`${API}/api/v1/reviews/${short[1].slice(0, 15)}${short[1].endsWith("A") ? "B" : "A"}`);
    check(wrong.status === 404, "a link with one character changed finds nothing", wrong.status);
  }
  const host = new URL(API).host;
  check(res.review?.markdown === `[Open this strategy in Alucard and sign · ${host}](${res.review?.url})`, "it comes as a one-line markdown link that names the real host", res.review?.markdown);

  console.log("\nthe link to open it in the app");
  const ofrag = String(res.review?.url ?? "").split("#")[1] ?? "";
  const oi = await decodeIntent(ofrag);
  check("intent" in oi && oi.intent.kind === "open" && oi.intent.chainId === CHAIN_ID && (oi.intent.req as { pool: number }).pool === usdc.index, "it reads back as this pool's suggestion", oi);
  check("intent" in oi && !("owner" in oi.intent.req), "it carries no wallet: the owner connects theirs on the page");
  check(String(res.review?.url).length < 600, `it is short enough to pass on (${String(res.review?.url).length} characters)`);
  let changedRefused = 0;
  const positions = [0, 5, Math.floor(ofrag.length / 2), ofrag.length - 12, ofrag.length - 1];
  for (const i of positions) {
    const c = ofrag[i] === "A" ? "B" : "A";
    const r = await decodeIntent(ofrag.slice(0, i) + c + ofrag.slice(i + 1));
    if ("error" in r) changedRefused++;
  }
  check(changedRefused === positions.length, "one character changed anywhere: refused, not misread", changedRefused);
  check("error" in (await decodeIntent(ofrag.slice(0, -3))), "a cut-off link is refused");
  const withOwner = await encodeIntentRaw({ v: 1, kind: "open", chainId: CHAIN_ID, req: { pool: 1, owner: THIEF } });
  check("error" in (await decodeIntent(withOwner)), "a link that names a wallet is refused");
  const preview = await fetch(`${API}/api/v1/positions/prepare`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ pool: usdc.index, amount: { token: "quote", amount: 500 }, strategy: { down: { trigger: { kind: "leave" }, actions: [{ kind: "withdraw", pct: 100 }, { kind: "convert", to: "quote" }] } } }),
  }).then((r) => r.json());
  check(preview.ok && preview.preview === true && !("transactions" in preview) && !("from" in preview) && String(preview.review?.url).includes("/open#") && !preview.review?.callsUrl, "with no owner: a preview and the link, and no calls", preview);

  console.log("\nwhat an attacker would try on the store and the page");
  const put = await fetch(`${API}/api/v1/reviews/AAAAAAAAAAAAAAAA`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ v: 1, chainId: CHAIN_ID, from: OWNER, txs: [] }) });
  check(put.status === 405, "nobody can store calls of their own: only prepare writes reviews", put.status);
  for (const bad of ["..%2F..%2Fetc", "AAAA", "AAAAAAAAAAAAAAAAAAAA", "%3Cscript%3E"]) {
    const r = await fetch(`${API}/api/v1/reviews/${bad}`);
    check(r.status === 404, `a malformed id (${bad}) finds nothing`, r.status);
  }
  const page = await fetch(`${API}/sign/AAAAAAAAAAAAAAAA`);
  const csp = page.headers.get("content-security-policy") ?? "";
  check(/frame-ancestors 'self'/.test(csp) && page.headers.get("x-frame-options") === "SAMEORIGIN", "no other site can frame the sign page (clickjacking)", csp);
  check(page.headers.get("x-content-type-options") === "nosniff", "the browser does not guess content types");
  // what the page does with what the server returns: the hash must start with the id
  if (short) {
    const text = await (await fetch(`${API}/api/v1/reviews/${short[1]}`)).text();
    const swapped = text.replace(OWNER.slice(2), THIEF.slice(2));
    check(!createHash("sha256").update(swapped).digest("base64url").startsWith(short[1]), "calls swapped behind the link no longer hash to its id, so the page refuses them");
  }
  const d = decodeReview(frag);
  check(!("error" in d), "the link reads back");
  if (!("error" in d)) {
    const r = reviewCalls(d.payload, OWNER);
    check(clean(r), "every call in it is recognised and safe", r);
    check(r.steps.at(-1)?.kind === "openKeepers", "it ends by opening the order keepers run");
    const text = r.steps.at(-1)!.lines.join(" ");
    check(/Strategy: .*(below|falls|leaves)/i.test(text) && /USDC/.test(text), "the page says the strategy in words, from the call itself", r.steps.at(-1)!.lines);
    check(reviewCalls(d.payload, THIEF).problems.some((p) => p.includes("Connect that wallet")), "another wallet is told it is not the one these are for");
  }

  console.log("\nedited links");
  const t0 = POOLS.find((p) => !p.token0.native)!.token0;
  const approve = (spender: Hex) => ({ to: t0.address, data: encodeFunctionData({ abi: testTokenAbi, functionName: "approve", args: [spender, maxUint256] }), value: "0" });
  const base = (txs: ReviewPayload["txs"]): ReviewPayload => ({ v: 1, chainId: CHAIN_ID, from: OWNER, txs });

  check(clean(read(base([approve(CORE.conditionalOrders)]))), "an approval to ConditionalOrders is fine");
  const stranger = read(base([approve(THIEF)]));
  check(stranger.steps[0].problems.length > 0, "an approval to anyone else is refused");

  const close = (to: Hex) => {
    const burn = encodeAbiParameters([{ type: "uint256" }, { type: "uint128" }, { type: "uint128" }, { type: "bytes" }], [42n, 0n, 0n, "0x"]);
    const take = encodeAbiParameters([{ type: "address" }, { type: "address" }, { type: "address" }], [POOLS[0].key.currency0, POOLS[0].key.currency1, to]);
    const unlock = encodeAbiParameters([{ type: "bytes" }, { type: "bytes[]" }], ["0x0311", [burn, take]]);
    return { to: CORE.positionManager, data: encodeFunctionData({ abi: positionManagerAbi, functionName: "modifyLiquidities", args: [unlock, maxUint256] }), value: "0" };
  };
  check(clean(read(base([close(OWNER)]))), "closing a Uniswap v4 position to the owner is fine");
  check(read(base([close(THIEF)])).steps[0].problems.some((p) => p.includes("not to you")), "closing it to someone else is refused");

  const other = (actions: Hex) => {
    const unlock = encodeAbiParameters([{ type: "bytes" }, { type: "bytes[]" }], [actions, []]);
    return { to: CORE.positionManager, data: encodeFunctionData({ abi: positionManagerAbi, functionName: "modifyLiquidities", args: [unlock, maxUint256] }), value: "0" };
  };
  check(read(base([other("0x01")])).steps[0].kind === "unknown", "any other PositionManager action is refused");
  check(read(base([{ to: THIEF, data: "0x", value: "1000" }])).steps[0].kind === "unknown", "a call to an unknown address is refused");
  check(read(base([{ ...approve(CORE.conditionalOrders), value: "1" }])).steps[0].problems.length > 0, "an approval that sends ETH is refused");

  if (!("error" in d)) {
    const open = d.payload.txs.at(-1)!;
    check(read(base([{ ...open, value: "1000000000000000000000" }])).steps[0].problems.length > 0, "opening an ERC-20 pool while sending ETH is refused");
  }
  check(read({ ...base([approve(CORE.conditionalOrders)]), chainId: 1 }).problems.length > 0, "a link for another chain says so");
  check("error" in decodeReview("not-a-link"), "a damaged link is refused");
  check("error" in decodeReview(encodeReview(CHAIN_ID, OWNER, Array(9).fill(approve(CORE.conditionalOrders)))), "a link with too many calls is refused");

  console.log("\nplaybook links");
  const pb = await fetch(`${API}/api/v1/playbooks/prepare`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ pool: usdc.index, owner: OWNER, agent: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8", amount: { token: "quote", amount: 500 }, strategies: [{ down: { trigger: { kind: "leave" }, actions: [{ kind: "withdraw", pct: 100 }] } }, { down: { trigger: { kind: "trail", trailPct: 5 }, actions: [{ kind: "withdraw", pct: 100 }] } }] }),
  }).then((r) => r.json());
  const pd = decodeReview(encodeReview(pb.chainId, pb.from, pb.transactions));
  const pi = await decodeIntent(String(pb.review?.url ?? "").split("#")[1] ?? "");
  check("intent" in pi && pi.intent.kind === "playbook" && Array.isArray(pi.intent.req.strategies) && !("owner" in pi.intent.req), "prepare_playbook links to the playbook in the app, without the wallet", pi);
  check(!("error" in pd), "prepare_playbook returns a review link that reads back", pb.errors ?? pb.review);
  if (!("error" in pd)) {
    const r = reviewCalls(pd.payload, OWNER);
    check(clean(r) && r.steps.at(-1)?.kind === "openPlaybook", "every call in it is recognised and safe, ending with the playbook", r.steps.map((s) => [s.kind, s.problems]));
    const create = pd.payload.txs.at(-1)!;
    check(read(base([{ ...create, value: "1000000000000000000" }])).steps[0].problems.length > 0, "a playbook in an ERC-20 pool that sends ETH is refused");
    check(clean(read(base([approve(CORE.playbookFactory!)]))), "an approval to the PlaybookFactory is fine");
  }

  console.log(failures ? `\n${failures} FAILED` : "\nall passed");
  process.exit(failures ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
