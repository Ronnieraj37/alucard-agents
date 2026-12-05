"use client";

// /sign: the owner reviews and sends what an agent prepared (built during ETHGlobal Agentic Markets). The link carries
// the transactions in its #fragment; every call is decoded by lib/review.ts and explained from its own data, so what
// the agent says about it is never shown. A call Alucard does not recognise, or one that pays anyone but the owner,
// cannot be sent from here. Steps go one at a time, in order, each simulated first.

import { AlertTriangle, Check, ExternalLink, Loader2, ShieldCheck } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { type Hex } from "viem";
import { useAccount, useChainId, usePublicClient, useSendTransaction, useSwitchChain } from "wagmi";
import { toast } from "@/components/Toasts";
import { CHAINS, CHAIN_ID, type ChainId, explorerTx, setChain } from "@/lib/chain";
import { positionManagerAbi } from "@/lib/abis-extra";
import { TX_GAS_CAP, withHeadroom } from "@/lib/gas";
import { testTokenAbi } from "@/lib/generated/abis";
import { type ReviewPayload, type Step, decodeReview, parseReview, reviewCalls } from "@/lib/review";
import { explain } from "@/lib/tx";

type Status = { state: "todo" | "done" | "sending" | "failed"; hash?: string; error?: string };

/** sha256 of the text, base64url: a short link's id is its first 16 characters. */
async function hashOf(text: string): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
  return btoa(String.fromCharCode(...d)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** Where this browser remembers that it sent a step: by chain, sender and the exact call. */
const sentKey = async (p: ReviewPayload, s: Step) => `alucard:sent:${await hashOf(JSON.stringify([p.chainId, p.from, s.tx.to, s.tx.data, s.tx.value]))}`;

/** `id`: a short link (/sign/<id>), loaded from the server and refused unless it hashes to the id. Else the #fragment. */
export default function Review({ id }: { id?: string }) {
  const [fragment, setFragment] = useState<string | null>(null);
  const [kept, setKept] = useState<{ payload: ReviewPayload } | { error: string } | null>(null);
  useEffect(() => {
    if (id) return;
    const read = () => setFragment(window.location.hash.slice(1));
    read();
    window.addEventListener("hashchange", read);
    return () => window.removeEventListener("hashchange", read);
  }, [id]);
  useEffect(() => {
    if (!id) return;
    let stop = false;
    (async () => {
      const res = await fetch(`/api/v1/reviews/${encodeURIComponent(id)}`, { cache: "no-store" });
      const text = await res.text();
      if (!res.ok) {
        let why = `the server answered ${res.status}`;
        try {
          why = (JSON.parse(text) as { error?: string }).error ?? why;
        } catch {}
        return { error: `This link cannot be read: ${why}. Ask your agent to prepare it again.` };
      }
      if (!(await hashOf(text)).startsWith(id)) return { error: "What the server returned for this link is not what the link was made for (its hash does not match). Do not sign anything from it." };
      return parseReview(text);
    })()
      .catch(() => ({ error: "This link could not be loaded. Check your connection and reload." }))
      .then((r) => {
        if (!stop) setKept(r);
      });
    return () => {
      stop = true;
    };
  }, [id]);
  const decoded = useMemo(() => (id ? kept : fragment ? decodeReview(fragment) : null), [id, kept, fragment]);
  const empty = !id && fragment === "";
  const loading = id ? kept === null : fragment === null;

  return (
    <div className="mx-auto flex max-w-[760px] flex-col gap-4 px-4 py-8">
      <div>
        <div className="eyebrow mb-3">From your agent</div>
        <h1 className="page-h">
          Review, then <em>sign.</em>
        </h1>
        <div className="page-sub mt-3">
          An agent prepared these transactions. Alucard read each one from its own data and says below what it does. Nothing is sent until you
          confirm it in your wallet, one step at a time.
        </div>
      </div>
      {loading ? (
        id ? <Notice tone="muted" text="Loading the transactions…" /> : null
      ) : empty ? (
        <Notice tone="muted" text="This page opens from a link an agent gives you (prepare_open_position, prepare_migrate_position or prepare_playbook). This one carries no transactions." />
      ) : decoded && "error" in decoded ? (
        <Notice tone="rose" text={decoded.error} />
      ) : decoded ? (
        <Steps payload={decoded.payload} />
      ) : null}
    </div>
  );
}

export function Notice({ tone, text }: { tone: "muted" | "rose" | "amber"; text: string }) {
  const color = tone === "rose" ? "text-[var(--rose)]" : tone === "amber" ? "text-[var(--amber)]" : "text-[var(--muted)]";
  return (
    <div className={`card flex items-start gap-3 p-4 text-[13.5px] ${color}`}>
      {tone !== "muted" && <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />}
      <div>{text}</div>
    </div>
  );
}

export function Steps({ payload }: { payload: ReviewPayload }) {
  const { address } = useAccount();
  const walletChain = useChainId();
  const { switchChain } = useSwitchChain();
  const client = usePublicClient();
  const { sendTransactionAsync } = useSendTransaction();
  const known = payload.chainId in CHAINS;
  const { steps, problems } = useMemo(() => reviewCalls(payload, address), [payload, address]);
  const [status, setStatus] = useState<Status[]>(() => steps.map(() => ({ state: "todo" })));

  // after a reload, or a step sent elsewhere: an approval already given, or a Uniswap position already closed, is done
  useEffect(() => {
    if (!client || payload.chainId !== CHAIN_ID) return;
    let stop = false;
    Promise.all(
      steps.map(async (s): Promise<boolean> => {
        if (s.check?.approve) {
          const a = await client.readContract({ address: s.check.approve.token, abi: testTokenAbi, functionName: "allowance", args: [payload.from, s.check.approve.spender] }).catch(() => 0n);
          return a >= s.check.approve.amount;
        }
        if (s.check?.nft)
          return client
            .readContract({ address: s.check.nft.manager, abi: positionManagerAbi, functionName: "ownerOf", args: [s.check.nft.tokenId] })
            .then(() => false)
            .catch(() => true);
        return false;
      }),
    ).then((done) => {
      if (!stop) setStatus((cur) => cur.map((st, i) => (done[i] && st.state === "todo" ? { state: "done" } : st)));
    });
    return () => {
      stop = true;
    };
  }, [client, payload, steps]);

  // a step this browser already sent (a reload, or the link opened again) shows as sent, with its transaction, and
  // is not offered again: sending the same open twice would open two positions
  useEffect(() => {
    if (!client || payload.chainId !== CHAIN_ID) return;
    let stop = false;
    steps.forEach(async (s, i) => {
      const hash = localStorage.getItem(await sentKey(payload, s)) as Hex | null;
      if (!hash || stop) return;
      setStatus((cur) => cur.map((x, k) => (k === i && x.state === "todo" ? { state: "sending", hash } : x)));
      const rc = await client.waitForTransactionReceipt({ hash, timeout: 120_000 }).catch(() => null);
      if (stop) return;
      setStatus((cur) =>
        cur.map((x, k) =>
          k !== i || x.hash !== hash ? x : rc?.status === "success" ? { state: "done", hash } : rc ? { state: "failed", hash, error: "It was sent from this browser and failed on-chain. You can send it again." } : { state: "failed", hash, error: "It was sent from this browser before; its transaction is not confirmed yet. Check it before sending again." },
        ),
      );
    });
    return () => {
      stop = true;
    };
  }, [client, payload, steps]);

  const blocked = problems.length > 0 || steps.some((s) => s.problems.length > 0);
  const next = status.findIndex((s) => s.state !== "done");
  const allDone = next === -1;

  const send = useCallback(
    async (i: number) => {
      const s = steps[i];
      setStatus((cur) => cur.map((x, k) => (k === i ? { state: "sending" } : x)));
      try {
        const req = { account: address as Hex, to: s.tx.to, data: s.tx.data, value: BigInt(s.tx.value) };
        // simulate first: a call that would fail says why here, before the wallet opens
        // ask twice: right after the previous step, a node can still be a block behind (its approval not seen yet)
        const estimate = await client!.estimateGas(req).catch(() => new Promise((r) => setTimeout(r, 3000)).then(() => client!.estimateGas(req)));
        const given = s.tx.gas ? BigInt(s.tx.gas) : 0n;
        const want = withHeadroom(estimate) > given ? withHeadroom(estimate) : given;
        const gas = want > TX_GAS_CAP && estimate <= TX_GAS_CAP ? TX_GAS_CAP : want;
        const hash = await sendTransactionAsync({ ...req, gas });
        localStorage.setItem(await sentKey(payload, s), hash);
        setStatus((cur) => cur.map((x, k) => (k === i ? { state: "sending", hash } : x)));
        const id = toast({ tone: "pending", title: `Step ${i + 1}: submitted`, body: "Waiting for the block…", hash });
        const rc = await client!.waitForTransactionReceipt({ hash });
        if (rc.status !== "success") throw new Error(`Step ${i + 1} failed on-chain`);
        toast({ id, tone: "ok", title: `Step ${i + 1}: confirmed`, hash });
        setStatus((cur) => cur.map((x, k) => (k === i ? { state: "done", hash } : x)));
      } catch (e) {
        setStatus((cur) => cur.map((x, k) => (k === i ? { state: "failed", error: explain(e) } : x)));
      }
    },
    [address, client, payload, sendTransactionAsync, steps],
  );

  return (
    <>
      {!known && <Notice tone="rose" text={`These transactions are for chain ${payload.chainId}, which Alucard does not run on.`} />}
      {known && payload.chainId !== CHAIN_ID && (
        <div className="card flex items-center gap-3 p-4 text-[13.5px] text-[var(--amber)]">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <div className="flex-1">These transactions are for {CHAINS[payload.chainId as ChainId].label}. The app is on {CHAINS[CHAIN_ID].label}.</div>
          <button className="btn btn-light" onClick={() => setChain(payload.chainId as ChainId)}>
            Switch the app
          </button>
        </div>
      )}
      {known && payload.chainId === CHAIN_ID && (
        <>
          <div className="text-[12.5px] font-medium text-[var(--muted)]">
            {steps.length} step{steps.length === 1 ? "" : "s"} · to be sent from {payload.from}
          </div>
          {problems.filter((p) => !p.startsWith("These transactions are for chain")).map((p) => (
            <Notice key={p} tone="amber" text={p} />
          ))}
          {steps.some((s) => s.problems.length > 0) && (
            <Notice tone="rose" text="At least one call below is not safe to sign, so nothing here can be sent. Do not sign these calls anywhere else either." />
          )}
          <div className="flex flex-col gap-3">
            {steps.map((s, i) => (
              <StepCard key={i} n={i + 1} step={s} status={status[i]} canSend={!blocked && i === next && !!address && walletChain === CHAIN_ID} onSend={() => send(i)} />
            ))}
          </div>
          {address && walletChain !== CHAIN_ID && !blocked && (
            <button className="btn btn-light !rounded-[14px] !py-3" onClick={() => switchChain({ chainId: CHAIN_ID })}>
              Switch your wallet to {CHAINS[CHAIN_ID].label}
            </button>
          )}
          {!address && !blocked && !allDone && <NoWallet />}
          {allDone && (
            <div className="card flex items-center gap-3 p-4 text-[13.5px] text-[var(--sage)]">
              <Check className="h-4 w-4 shrink-0" />
              <div className="flex-1">All done. Your position and its strategy are on your Pool page.</div>
              <Link className="btn btn-light" href="/pool">
                Open Pool
              </Link>
            </div>
          )}
        </>
      )}
    </>
  );
}

/** Before a wallet is connected: how to connect, or, in a browser with no wallet (an agent's own, say), where to go. */
export function NoWallet() {
  const [hasWallet, setHasWallet] = useState<boolean | null>(null);
  const [copied, setCopied] = useState(false);
  useEffect(() => setHasWallet(typeof window !== "undefined" && !!(window as { ethereum?: unknown }).ethereum), []);
  if (hasWallet === null) return null;
  if (hasWallet) return <Notice tone="muted" text="Connect the wallet these are for (top right) to send them." />;
  const copy = async () => {
    await navigator.clipboard.writeText(window.location.href).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };
  return (
    <div className="card flex flex-col gap-3 p-4 text-[13.5px] text-[var(--amber)]">
      <div className="flex items-start gap-3">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
        <div>
          This browser has no wallet. If an agent opened this page in its own browser, open the link in the browser where your wallet is (Chrome with MetaMask, Rabby, Coinbase Wallet…), or in your
          wallet app&apos;s browser on your phone.
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <code className="min-w-0 flex-1 truncate rounded-[10px] bg-white/5 px-3 py-2 font-mono text-[12px] text-[var(--ink)]">{typeof window !== "undefined" ? window.location.href : ""}</code>
        <button className="btn btn-light !px-3 !py-2 text-[12px]" onClick={copy}>
          {copied ? "Copied" : "Copy link"}
        </button>
      </div>
    </div>
  );
}

function StepCard({ n, step, status, canSend, onSend }: { n: number; step: Step; status: Status; canSend: boolean; onSend: () => void }) {
  const bad = step.problems.length > 0;
  return (
    <div className={`card flex flex-col gap-2 p-4 ${bad ? "shadow-[inset_0_0_0_1px_rgba(251,127,154,0.5)]" : ""}`}>
      <div className="flex items-start gap-3">
        <div className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-white/5 text-[12px] font-medium text-[var(--muted)]">
          {status.state === "done" ? <Check className="h-3.5 w-3.5 text-[var(--sage)]" /> : n}
        </div>
        <div className="min-w-0 flex-1">
          <div className="text-[14.5px] font-medium text-[var(--ink)]">{step.title}</div>
          <ul className="mt-1.5 flex flex-col gap-1 text-[12.5px] leading-relaxed text-[var(--muted)]">
            {step.lines.map((l, k) => (
              <li key={k} className="break-words">
                {l}
              </li>
            ))}
          </ul>
          {step.problems.map((p) => (
            <div key={p} className="mt-2 flex items-start gap-2 text-[12.5px] text-[var(--rose)]">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" /> {p}
            </div>
          ))}
          {status.state === "failed" && <div className="mt-2 text-[12.5px] text-[var(--rose)]">{status.error}</div>}
          <div className="mt-2 flex flex-wrap items-center gap-2 text-[11.5px] text-[var(--muted2)]">
            <span className="break-all font-mono">to {step.tx.to}</span>
            {status.hash && (
              <a className="inline-flex items-center gap-1 text-[var(--glow)]" href={explorerTx(status.hash)} target="_blank" rel="noreferrer">
                transaction <ExternalLink className="h-3 w-3" />
              </a>
            )}
          </div>
        </div>
        {!bad && status.state !== "done" && (
          <button className="btn btn-dark shrink-0" disabled={!canSend || status.state === "sending"} onClick={onSend}>
            {status.state === "sending" ? <Loader2 className="h-4 w-4 animate-spin" /> : <ShieldCheck className="h-4 w-4" />}
            {status.state === "sending" ? "Sending" : status.state === "failed" ? "Try again" : "Sign"}
          </button>
        )}
      </div>
    </div>
  );
}
