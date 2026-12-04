"use client";

// The owner's playbooks (built during ETHGlobal Agentic Markets): positions held in their own PlaybookVault, where an
// agent may switch between strategies the owner approved. Each vault is read through the agent API's reader
// (GET /api/v1/playbooks/{vault}), so the owner sees exactly what the agent sees, and every control the owner has is
// here: switch at once, remove the agent, collect payouts, close and take everything out.

import { Bot, ExternalLink, Loader2, ShieldOff, Wallet, X } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { type Abi, type Hex } from "viem";
import { useAccount, usePublicClient } from "wagmi";
import { explorerAddress } from "@/lib/chain";
import { playbookFactoryAbi, playbookVaultAbi } from "@/lib/generated/abis";
import { CORE, POOLS, fmt } from "@/lib/pools";
import { useTx } from "@/lib/tx";

type BookEntry = { index: number; live: boolean; explain: string[]; keeperFeePct: number; slippagePct: number };
type Vault = {
  vault: Hex;
  owner: Hex;
  agent: Hex;
  open: boolean;
  pool: { index: number; name?: string };
  live: { index: number | null; note?: string };
  liveRule: string[];
  book: BookEntry[];
  agentNow: { canSwitch: boolean; why: string[]; nextSwitchAt: number; leftToday: number; cooldownMinutes: number; maxSwitchesPerDay: number };
  position: Record<string, number> | null;
  heldInVault: Record<string, number>;
  expiry: number;
};

const ZERO = "0x0000000000000000000000000000000000000000";
const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

/** The vaults `owner` made with this chain's PlaybookFactory, newest first, each as the agent API reads it. */
function usePlaybooks(owner: Hex | undefined) {
  const client = usePublicClient();
  const [data, setData] = useState<Vault[] | null>(null);
  const [error, setError] = useState(false);
  const load = useCallback(async () => {
    if (!owner || !client || !CORE.playbookFactory) return setData([]);
    try {
      const list = await client.readContract({ address: CORE.playbookFactory, abi: playbookFactoryAbi, functionName: "vaultsOf", args: [owner] });
      const read = await Promise.all([...list].reverse().map((v) => fetch(`/api/v1/playbooks/${v}`).then((r) => r.json())));
      // a closed vault with nothing left in it is history: leave it out
      setData((read.filter((r) => r.ok) as Vault[]).filter((v) => v.open || Object.keys(v.heldInVault).length > 0));
      setError(false);
    } catch {
      setError(true);
    }
  }, [owner, client]);
  useEffect(() => {
    load();
  }, [load]);
  return { data, error, reload: load };
}

export default function Playbooks({ owner, readOnly }: { owner: Hex | undefined; readOnly: boolean }) {
  const q = usePlaybooks(owner);
  if (!CORE.playbookFactory || !owner || !q.data?.length) return null;
  return (
    <section>
      <div className="mb-2 text-[12.5px] font-medium text-[var(--muted)]">Playbooks: an agent switches between strategies you approved</div>
      <div className="flex flex-col gap-3">
        {q.data.map((v) => (
          <VaultCard key={v.vault} v={v} readOnly={readOnly} onDone={q.reload} />
        ))}
      </div>
    </section>
  );
}

function VaultCard({ v, readOnly, onDone }: { v: Vault; readOnly: boolean; onDone: () => void }) {
  const { address } = useAccount();
  const tx = useTx();
  const mine = !readOnly && !!address && address.toLowerCase() === v.owner.toLowerCase();
  const busy = tx.state.busy;
  const pool = POOLS.find((p) => p.index === v.pool.index);
  const act = (label: string, functionName: string, args: readonly unknown[]) =>
    tx.run(async () => {
      await tx.send(label, { address: v.vault, abi: playbookVaultAbi as Abi, functionName, args });
      onDone();
    }, `${label}: done`);
  const held = Object.entries(v.heldInVault);
  const hasAgent = v.agent !== ZERO;

  return (
    <div className="card flex flex-col gap-3 p-4">
      <div className="flex flex-wrap items-center gap-2">
        <div className="text-[14.5px] font-medium text-[var(--ink)]">{v.pool.name ?? `Pool ${v.pool.index}`}</div>
        <span className={`rounded-full px-2 py-0.5 text-[11px] ${v.open ? "bg-[rgba(134,239,172,0.12)] text-[var(--sage)]" : "bg-white/5 text-[var(--muted)]"}`}>{v.open ? "open" : "closed"}</span>
        <a className="ml-auto inline-flex items-center gap-1 font-mono text-[11.5px] text-[var(--muted2)] hover:text-white" href={explorerAddress(v.vault)} target="_blank" rel="noreferrer">
          vault {short(v.vault)} <ExternalLink className="h-3 w-3" />
        </a>
      </div>

      {v.position && (
        <div className="text-[12.5px] text-[var(--muted)]">
          In the position: {Object.entries(v.position).map(([k, n]) => `${fmt(n)} ${k}`).join(" + ")} · ends {new Date(v.expiry * 1000).toISOString().slice(0, 10)}
        </div>
      )}
      {v.live.index === null && v.open && <div className="text-[12.5px] text-[var(--amber)]">Your own rule is live: {v.liveRule.join(" ")}</div>}

      <ol className="flex flex-col gap-1.5">
        {v.book.map((b) => (
          <li key={b.index} className={`flex items-start gap-2 rounded-[10px] px-2.5 py-2 text-[12.5px] leading-relaxed ${b.live ? "bg-white/[0.06] text-[var(--ink)]" : "text-[var(--muted)]"}`}>
            <span className="mt-px w-4 shrink-0 font-mono text-[11px] text-[var(--muted2)]">{b.index}</span>
            <span className="min-w-0 flex-1">
              {b.explain.join(" ") || "No step."} <span className="text-[var(--muted2)]">Keeper fee {b.keeperFeePct}%.</span>
            </span>
            {b.live ? (
              <span className="shrink-0 text-[11px] text-[var(--sage)]">live</span>
            ) : (
              mine &&
              v.open && (
                <button className="btn btn-light shrink-0 !px-2.5 !py-1 text-[11.5px]" disabled={busy} onClick={() => act(`Switch to strategy ${b.index}`, "ownerSwitch", [b.index])} title="You switch at once: no cooldown or daily limit">
                  Switch
                </button>
              )
            )}
          </li>
        ))}
      </ol>

      <div className="flex flex-wrap items-center gap-2 text-[12.5px] text-[var(--muted)]">
        <Bot className="h-4 w-4 shrink-0" />
        {hasAgent ? (
          <span className="min-w-0 flex-1">
            Agent <span className="font-mono">{short(v.agent)}</span>: at most every {v.agentNow.cooldownMinutes} min, {v.agentNow.maxSwitchesPerDay} a day.{" "}
            {v.agentNow.canSwitch
              ? `It may switch now (${v.agentNow.leftToday} left today).`
              : `It may not switch now: ${v.agentNow.why.map((w) => (w.startsWith("cooling down") ? `cooling down until ${new Date(v.agentNow.nextSwitchAt * 1000).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}` : w)).join("; ")}.`}
          </span>
        ) : (
          <span className="min-w-0 flex-1">No agent: only you change this position.</span>
        )}
        {mine && hasAgent && (
          <button className="btn btn-light !px-2.5 !py-1 text-[11.5px]" disabled={busy} onClick={() => act("Remove the agent", "setAgent", [ZERO])}>
            <ShieldOff className="h-3.5 w-3.5" /> Remove agent
          </button>
        )}
      </div>

      {held.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 text-[12.5px]">
          <Wallet className="h-4 w-4 text-[var(--amber)]" />
          <span className="min-w-0 flex-1">Waiting in the vault for you: {held.map(([k, n]) => `${fmt(n)} ${k}`).join(" + ")}</span>
          {mine &&
            held.map(([k]) => {
              const t = pool && [pool.token0, pool.token1].find((x) => x.symbol === k);
              return t ? (
                <button key={k} className="btn btn-dark !px-2.5 !py-1 text-[11.5px]" disabled={busy} onClick={() => act(`Collect ${k}`, "sweep", [t.address, address])}>
                  Collect {k}
                </button>
              ) : null;
            })}
        </div>
      )}

      {mine && (v.open || held.length > 0) && (
        <div className="flex items-center gap-2 border-t border-white/5 pt-3">
          <button className="btn btn-light !px-3 !py-1.5 text-[12px]" disabled={busy} onClick={() => act("Close and withdraw everything", "cancel", [address])}>
            {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <X className="h-3.5 w-3.5" />} Close and withdraw everything
          </button>
          {tx.state.error && <span className="text-[12px] text-[var(--rose)]">{tx.state.error}</span>}
        </div>
      )}
    </div>
  );
}
