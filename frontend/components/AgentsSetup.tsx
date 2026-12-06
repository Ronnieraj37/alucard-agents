"use client";

import { Check, Copy, FileText } from "lucide-react";
import { useEffect, useState } from "react";
import { PUBLIC_URL, TRY, setupSteps } from "@/lib/agentSetup";

function CopyBox({ text, mono = true }: { text: string; mono?: boolean }) {
  const [done, setDone] = useState(false);
  const copy = async () => {
    await navigator.clipboard.writeText(text);
    setDone(true);
    setTimeout(() => setDone(false), 1600);
  };
  return (
    <div className="mt-3 flex items-start gap-2 rounded-xl border border-white/10 bg-black/30 p-2">
      <pre className={`min-w-0 flex-1 overflow-x-auto px-2 py-1.5 text-[13px] leading-relaxed text-[var(--ink)] ${mono ? "font-mono" : "whitespace-pre-wrap"}`}>{text}</pre>
      <button className="btn btn-light shrink-0 !px-3 !py-1.5 text-[12.5px]" onClick={copy} aria-label="Copy">
        {done ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
        {done ? "Copied" : "Copy"}
      </button>
    </div>
  );
}

/** Copy-paste setup for every AI tool: the MCP server, the Claude Code plugin, and a guide any agent can read. */
export default function AgentsSetup() {
  const [base, setBase] = useState(PUBLIC_URL);
  useEffect(() => setBase(window.location.origin), []);
  const steps = setupSteps(base);
  return (
    <div className="mx-auto flex max-w-[820px] flex-col gap-4 px-4 py-8">
      <div>
        <div className="eyebrow mb-3">For AI agents</div>
        <h1 className="page-h">
          Connect your <em>agent.</em>
        </h1>
        <div className="page-sub mt-3">
          Give Claude, ChatGPT, Cursor or any AI the Alucard tools. It researches strategies on real Uniswap history, shows you the evidence, and hands you one link to review
          and sign. It never holds your money or your keys.
        </div>
      </div>

      <div className="card p-5">
        <div className="text-[12px] font-medium uppercase tracking-[0.14em] text-[var(--glow)]">MCP server · no key needed</div>
        <CopyBox text={`${base}/api/mcp`} />
        <div className="mt-3 flex flex-wrap items-center gap-2 text-[12.5px] text-[var(--muted)]">
          <FileText className="h-3.5 w-3.5" />
          No MCP? Give any AI the guide:
          <a className="underline underline-offset-4 hover:text-[var(--ink)]" href="/agents.md" target="_blank" rel="noreferrer">
            {base.replace(/^https?:\/\//, "")}/agents.md
          </a>
        </div>
      </div>

      {steps.map((s) => (
        <div key={s.id} id={s.id} className="card p-5">
          <div className="text-[16px] font-semibold text-[var(--ink)]">{s.name}</div>
          <div className="mt-1 text-[13px] text-[var(--muted)]">
            <span className="text-[var(--ink2)]">{s.where}.</span> {s.steps.join(" ")}
          </div>
          <CopyBox text={s.copy} mono={s.lang !== "text" || !s.copy.includes(" ")} />
        </div>
      ))}

      <div className="card p-5">
        <div className="text-[16px] font-semibold text-[var(--ink)]">Then try asking</div>
        <div className="mt-2 flex flex-col gap-1">
          {TRY.map((t) => (
            <CopyBox key={t} text={t} mono={false} />
          ))}
        </div>
      </div>

      <div className="text-[12.5px] leading-relaxed text-[var(--muted)]">
        Every tool is read-only: the agent can check, replay, research and prepare, but only you sign, in your own wallet. A replay is evidence about the past, not a forecast.
      </div>
    </div>
  );
}
