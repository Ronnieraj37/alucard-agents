"use client";

// /open: what an agent suggests, opened in the app (built during ETHGlobal Agentic Markets). The link carries the
// request only (lib/intent.ts): the pool, the strategy or book, the range and an amount, never a wallet. The page asks
// the agent API for a preview (the strategy in words, the deposit, what an exit would cost), lets the owner replay it
// on real swaps and change the amount, and, once their wallet is connected, asks the same API for that wallet's calls.
// Those are shown by the review (components/Review.tsx), which decodes each one from its own data before it can be sent.

import { AlertTriangle, Bot, LineChart, Loader2 } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useAccount, useReadContract } from "wagmi";
import Backtest, { type BacktestRange } from "@/components/Backtest";
import { NoWallet, Notice, Steps } from "@/components/Review";
import { readAdvanced, readRules } from "@/lib/agent/schema";
import { CHAINS, CHAIN_ID, type ChainId, setChain } from "@/lib/chain";
import { rulesAbi } from "@/lib/generated/abis";
import { type Intent, decodeIntent } from "@/lib/intent";
import { CORE, POOLS, type Pool, fmt, priceAtTick } from "@/lib/pools";
import { type ReviewPayload } from "@/lib/review";
import { type Rules } from "@/lib/rules";

type Body = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
type Amount = { token: "base" | "quote"; amount: number };

const ENDPOINT = { open: "/api/v1/positions/prepare", playbook: "/api/v1/playbooks/prepare", migrate: "/api/v1/positions/migrate" } as const;
const TITLE = { open: "a strategy for a new position", playbook: "a playbook: strategies an agent may switch between", migrate: "bringing your Uniswap position under a strategy" } as const;

const findPool = (x: unknown): Pool | undefined =>
  typeof x === "number" ? POOLS.find((p) => p.index === x) : typeof x === "string" ? POOLS.find((p) => [p.name, p.label, String(p.index)].some((n) => n.toLowerCase() === x.trim().toLowerCase())) : undefined;

async function ask(kind: Intent["kind"], req: Record<string, unknown>): Promise<Body> {
  const res = await fetch(ENDPOINT[kind], { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(req) });
  return res.json().catch(() => ({ ok: false, errors: [{ path: "", message: `the API answered ${res.status}` }] }));
}

const errorsOf = (b: Body | null) => (b && !b.ok ? ((b.errors as { path: string; message: string }[]) ?? []).map((e) => (e.path ? `${e.path}: ${e.message}` : e.message)) : []);

export default function OpenIntent() {
  const [fragment, setFragment] = useState<string | null>(null);
  const [read, setRead] = useState<{ intent: Intent } | { error: string } | null>(null);
  useEffect(() => {
    const on = () => setFragment(window.location.hash.slice(1));
    on();
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  useEffect(() => {
    if (fragment === null) return;
    if (!fragment) return setRead({ error: "This page opens from a link your agent gives you. This one carries no suggestion." });
    let stop = false;
    decodeIntent(fragment)
      .catch(() => ({ error: "This link could not be read." }))
      .then((r) => !stop && setRead(r));
    return () => {
      stop = true;
    };
  }, [fragment]);

  return (
    <div className="mx-auto flex max-w-[760px] flex-col gap-4 px-4 py-8">
      <div>
        <div className="eyebrow mb-3">From your agent</div>
        <h1 className="page-h">
          Look, replay, then <em>sign.</em>
        </h1>
        <div className="page-sub mt-3">
          Your agent suggests {read && "intent" in read ? TITLE[read.intent.kind] : "a strategy"}. Read it, replay it on real swaps, change the amount if you like, then connect your wallet: the
          app builds the transactions for it, says what each one does, and nothing is sent until you confirm it in your wallet.
        </div>
      </div>
      {read === null ? null : "error" in read ? <Notice tone="rose" text={read.error} /> : <Suggestion intent={read.intent} />}
    </div>
  );
}

function Suggestion({ intent }: { intent: Intent }) {
  if (intent.chainId !== CHAIN_ID) {
    const known = intent.chainId in CHAINS;
    return (
      <div className="card flex items-center gap-3 p-4 text-[13.5px] text-[var(--amber)]">
        <AlertTriangle className="h-4 w-4 shrink-0" />
        <div className="flex-1">
          {known ? `This is for ${CHAINS[intent.chainId as ChainId].label}; the app is on ${CHAINS[CHAIN_ID].label}.` : `This is for chain ${intent.chainId}, which Alucard does not run on.`}
        </div>
        {known && (
          <button className="btn btn-light" onClick={() => setChain(intent.chainId as ChainId)}>
            Switch to {CHAINS[intent.chainId as ChainId].label}
          </button>
        )}
      </div>
    );
  }
  return intent.kind === "migrate" ? <Migrate intent={intent} /> : <OpenOrPlaybook intent={intent} />;
}

/** Open a position, or a playbook: a preview with no wallet, the replay, the amount, then the calls for the wallet. */
function OpenOrPlaybook({ intent }: { intent: Intent }) {
  const { address } = useAccount();
  const req = intent.req;
  const pool = findPool(req.pool);
  const [amount, setAmount] = useState<Amount | null>(() => {
    const a = req.amount as Amount | undefined;
    return a && (a.token === "base" || a.token === "quote") && typeof a.amount === "number" ? a : null;
  });
  const [text, setText] = useState(amount ? String(amount.amount) : "");
  const [preview, setPreview] = useState<Body | null>(null);
  const [built, setBuilt] = useState<{ for: string; body: Body } | null>(null);
  const [building, setBuilding] = useState(false);
  const [replay, setReplay] = useState<number | null>(null);

  // the preview: the same API, no wallet (the page never sends one it was not given by the wallet itself)
  useEffect(() => {
    if (!amount) return;
    let stop = false;
    setPreview(null);
    setBuilt(null);
    const t = setTimeout(() => {
      ask(intent.kind, { ...req, amount })
        .then((b) => !stop && setPreview(b))
        .catch(() => !stop && setPreview({ ok: false, errors: [{ path: "", message: "the API did not answer; reload to try again" }] }));
    }, 400);
    return () => {
      stop = true;
      clearTimeout(t);
    };
  }, [intent, amount]); // eslint-disable-line react-hooks/exhaustive-deps

  const build = async () => {
    if (!address || !amount) return;
    setBuilding(true);
    const body = await ask(intent.kind, { ...req, amount, owner: address }).catch(() => ({ ok: false, errors: [{ path: "", message: "the API did not answer" }] }));
    setBuilt({ for: address, body });
    setBuilding(false);
  };
  const payload: ReviewPayload | null =
    built?.body.ok && built.for === address ? { v: 1, chainId: built.body.chainId, from: built.body.from, txs: built.body.transactions } : null;

  // what the replay needs: the strategies as the app's own model, the settings, and the range around today's price
  const { data: state } = useReadContract({ address: CORE.rules, abi: rulesAbi, functionName: "poolState", args: [pool?.index ?? 0], query: { enabled: !!pool } });
  const price = pool && state ? priceAtTick(pool, Number(state[1])) : 0;
  const strategies = useMemo(() => {
    const list = intent.kind === "open" ? [req.strategy] : Array.isArray(req.strategies) ? req.strategies : [];
    return list.map((s) => readRules(s).rules);
  }, [intent]); // eslint-disable-line react-hooks/exhaustive-deps
  const advanced = useMemo(() => readAdvanced(req.settings).advanced, [intent]); // eslint-disable-line react-hooks/exhaustive-deps
  const range: BacktestRange | null = useMemo(() => {
    const r = preview?.range as { tickLower: number; tickUpper: number } | undefined;
    if (!pool || !r || !price) return null;
    const [a, b] = [priceAtTick(pool, r.tickLower), priceAtTick(pool, r.tickUpper)].sort((x, y) => x - y);
    return { loPct: (a / price - 1) * 100, hiPct: (b / price - 1) * 100 };
  }, [preview, pool, price]);

  if (!pool) return <Notice tone="rose" text={`The pool in this link (${String(req.pool)}) is not one Alucard runs on this network.`} />;
  const errors = errorsOf(preview);
  const deposit = preview?.ok ? Object.entries(preview.deposit as Record<string, { expected: number; atMost: number }>) : [];
  const words: { title: string; lines: string[]; cost?: Body }[] =
    intent.kind === "open"
      ? preview?.ok
        ? [{ title: "The strategy", lines: preview.explain as string[], cost: preview.exitCost }]
        : []
      : ((preview?.book as Body[] | undefined) ?? []).map((s) => ({ title: `Strategy ${s.index}${s.index === 0 ? " · live first" : ""}`, lines: s.explain as string[], cost: s.exitCost }));
  const usd = (c?: Body) => {
    const swaps = (c?.swaps as { side: string; sells: string; costPct: number }[] | undefined) ?? null;
    if (!swaps) return null;
    if (!swaps.length) return "Its steps swap nothing, so an exit costs only gas.";
    return `If it exits: ${swaps.map((w) => `the ${w.side} side sells ${w.sells} at about ${w.costPct}% (pool fee and price impact today)`).join("; ")}.`;
  };

  return (
    <>
      <div className="card flex flex-col gap-3 p-4">
        <div className="flex flex-wrap items-baseline gap-2">
          <div className="text-[15px] font-medium text-[var(--ink)]">{pool.label}</div>
          {price > 0 && (
            <div className="text-[12.5px] text-[var(--muted)]">
              now {fmt(price)} {pool.quote.symbol} per {pool.base.symbol}
            </div>
          )}
        </div>
        <label className="flex flex-col gap-1.5 text-[12.5px] text-[var(--muted)]">
          How much to put in
          <div className="flex gap-2">
            <input
              className="input flex-1"
              inputMode="decimal"
              value={text}
              onChange={(e) => {
                setText(e.target.value);
                const v = parseFloat(e.target.value);
                if (v > 0) setAmount({ token: amount?.token ?? "quote", amount: v });
              }}
            />
            <select className="input !w-auto" value={amount?.token ?? "quote"} onChange={(e) => setAmount({ token: e.target.value as Amount["token"], amount: amount?.amount ?? (parseFloat(text) || 0) })}>
              <option value="quote">{pool.quote.symbol}</option>
              <option value="base">{pool.base.symbol}</option>
            </select>
          </div>
        </label>
        {deposit.length > 0 && (
          <div className="text-[12.5px] text-[var(--muted)]">
            Goes in: {deposit.map(([k, d]) => `${fmt(d.expected)} ${k} (at most ${fmt(d.atMost)})`).join(" + ")}
            {preview?.runsBy ? ` · run by ${preview.runsBy === "hook" ? "the hook, inside swaps" : "keepers"}` : ""}
          </div>
        )}
        {intent.kind === "playbook" && (
          <div className="flex items-start gap-2 text-[12.5px] text-[var(--muted)]">
            <Bot className="mt-0.5 h-4 w-4 shrink-0" />
            <div>
              Agent <span className="font-mono text-[var(--ink)]">{String(req.agent)}</span> may only switch between the strategies below: at most every {String(req.cooldownMinutes ?? 60)} minutes and{" "}
              {String(req.maxSwitchesPerDay ?? 6)} times a day. It can never move your tokens or write a strategy, and you can remove it any time. Only accept if you know this address is your agent.
            </div>
          </div>
        )}
      </div>

      {!amount && <Notice tone="muted" text="Type an amount to see the deposit and the strategy." />}
      {amount && !preview && (
        <div className="flex items-center gap-2 text-[13px] text-[var(--muted)]">
          <Loader2 className="h-4 w-4 animate-spin" /> Reading the pool…
        </div>
      )}
      {errors.length > 0 && <Notice tone="rose" text={`Alucard would not open this: ${errors.join("; ")}`} />}
      {((preview?.warnings as string[] | undefined) ?? []).map((w) => (
        <Notice key={w} tone="amber" text={w[0].toUpperCase() + w.slice(1) + "."} />
      ))}

      {words.map((w, i) => (
        <div key={i} className="card flex flex-col gap-2 p-4">
          <div className="flex items-center gap-2">
            <div className="text-[14px] font-medium text-[var(--ink)]">{w.title}</div>
            {strategies[i] && advanced && range && price > 0 && (
              <button className="btn btn-light ml-auto !px-2.5 !py-1 text-[11.5px]" onClick={() => setReplay(i)}>
                <LineChart className="h-3.5 w-3.5" /> Replay on real swaps
              </button>
            )}
          </div>
          <ul className="flex flex-col gap-1 text-[12.5px] leading-relaxed text-[var(--muted)]">
            {w.lines.map((l, k) => (
              <li key={k}>{l}</li>
            ))}
            {usd(w.cost) && <li className="text-[var(--muted2)]">{usd(w.cost)}</li>}
          </ul>
        </div>
      ))}
      {replay !== null && strategies[replay] && advanced && range && (
        <Backtest pool={pool} price={price} range={range} rules={strategies[replay] as Rules} advanced={advanced} onClose={() => setReplay(null)} />
      )}

      {preview?.ok &&
        (payload ? (
          <Steps payload={payload} />
        ) : address ? (
          <div className="flex flex-col gap-2">
            {errorsOf(built?.body ?? null).length > 0 && built?.for === address && <Notice tone="rose" text={errorsOf(built.body).join("; ")} />}
            <button className="btn btn-dark !rounded-[14px] !py-3" disabled={building} onClick={build}>
              {building ? <Loader2 className="h-4 w-4 animate-spin" /> : null} Prepare the transactions for {address.slice(0, 6)}…{address.slice(-4)}
            </button>
          </div>
        ) : (
          <NoWallet />
        ))}
    </>
  );
}

/** Bring a Uniswap position over: only the wallet holding it can, so nothing is built until it is connected. */
function Migrate({ intent }: { intent: Intent }) {
  const { address } = useAccount();
  const pos = intent.req.position as { version?: string; tokenId?: string | number } | undefined;
  const [built, setBuilt] = useState<{ for: string; body: Body } | null>(null);
  const [building, setBuilding] = useState(false);
  const build = async () => {
    if (!address) return;
    setBuilding(true);
    const body = await ask("migrate", { ...intent.req, owner: address }).catch(() => ({ ok: false, errors: [{ path: "", message: "the API did not answer" }] }));
    setBuilt({ for: address, body });
    setBuilding(false);
  };
  const done = built && built.for === address && built.body.ok ? built.body : null;
  return (
    <>
      <div className="card flex flex-col gap-2 p-4 text-[13px] text-[var(--muted)]">
        <div className="text-[15px] font-medium text-[var(--ink)]">
          Your Uniswap {pos?.version} position #{String(pos?.tokenId)}
        </div>
        <div>It is closed on Uniswap&apos;s own contract (its tokens and fees go to your wallet) and reopened in Alucard with the strategy your agent suggests. Connect the wallet that holds it.</div>
        {done && (
          <ul className="flex flex-col gap-1 text-[12.5px] leading-relaxed">
            {((done.explain as string[] | undefined) ?? []).map((l) => (
              <li key={l}>{l}</li>
            ))}
          </ul>
        )}
      </div>
      {done ? (
        <Steps payload={{ v: 1, chainId: done.chainId, from: done.from, txs: done.transactions }} />
      ) : address ? (
        <div className="flex flex-col gap-2">
          {built?.for === address && <Notice tone="rose" text={errorsOf(built.body).join("; ")} />}
          <button className="btn btn-dark !rounded-[14px] !py-3" disabled={building} onClick={build}>
            {building ? <Loader2 className="h-4 w-4 animate-spin" /> : null} Prepare the transactions for {address.slice(0, 6)}…{address.slice(-4)}
          </button>
        </div>
      ) : (
        <NoWallet />
      )}
    </>
  );
}
