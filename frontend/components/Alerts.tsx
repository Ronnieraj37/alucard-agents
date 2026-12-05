"use client";

import { Bell, ExternalLink } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { type Hex } from "viem";

type AlertItem = {
  kind: string;
  at: number;
  title: string;
  body: string;
  sequence_number: number;
  hashscanUrl: string;
  action?: { text: string; url: string };
};

export default function Alerts({ owner }: { owner: Hex | undefined }) {
  const [alerts, setAlerts] = useState<AlertItem[]>([]);
  const [topicUrl, setTopicUrl] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);

  const load = useCallback(async () => {
    if (!owner) {
      setAlerts([]);
      setLoaded(false);
      return;
    }
    try {
      const r = await fetch(`/api/v1/alerts?owner=${owner}&limit=10`);
      const j = await r.json();
      if (j.ok) {
        setAlerts(j.alerts ?? []);
        setTopicUrl(j.hashscanUrl ?? null);
      }
    } catch {
      // ignore transient mirror node errors
    } finally {
      setLoaded(true);
    }
  }, [owner]);

  useEffect(() => {
    load();
  }, [load]);

  if (!owner || !loaded) return null;

  return (
    <section>
      <div className="mb-2 flex items-center justify-between text-[12.5px] font-medium text-[var(--muted)]">
        <span>Alerts: recorded on Hedera</span>
        {topicUrl && (
          <a className="inline-flex items-center gap-1 font-mono text-[11.5px] text-[var(--muted2)] hover:text-white" href={topicUrl} target="_blank" rel="noreferrer">
            HashScan <ExternalLink className="h-3 w-3" />
          </a>
        )}
      </div>
      <div className="card flex flex-col gap-3 p-4">
        {alerts.length === 0 ? (
          <div className="flex items-center gap-2 text-[12.5px] text-[var(--muted)]">
            <Bell className="h-3.5 w-3.5 text-[var(--muted2)]" />
            No alerts yet for this wallet.
          </div>
        ) : (
          <div className="flex flex-col gap-2.5">
            {alerts.map((a) => (
              <div key={`${a.sequence_number}-${a.at}`} className="flex flex-col gap-1 border-b border-white/[0.06] pb-2.5 last:border-b-0 last:pb-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[13.5px] font-medium text-[var(--ink)]">{a.title}</span>
                  <span className="font-mono text-[11px] text-[var(--muted2)]">{new Date(a.at * 1000).toISOString().slice(0, 16).replace("T", " ")} UTC</span>
                  <a className="ml-auto inline-flex items-center gap-1 font-mono text-[11px] text-[var(--muted2)] hover:text-white" href={a.hashscanUrl} target="_blank" rel="noreferrer">
                    #{a.sequence_number} <ExternalLink className="h-3 w-3" />
                  </a>
                </div>
                <div className="text-[12.5px] text-[var(--muted)]">{a.body}</div>
                {a.action && (
                  <div>
                    <a className="inline-flex items-center gap-1 text-[12px] font-medium text-[var(--amber)] hover:underline" href={a.action.url}>
                      {a.action.text} →
                    </a>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
        <div className="border-t border-white/[0.06] pt-2 text-[11.5px] text-[var(--muted2)]">
          In an agent: call <code className="text-[var(--muted)]">get_alerts</code> or stream <code className="text-[var(--muted)]">scripts/hedera-listen.ts</code>.
        </div>
      </div>
    </section>
  );
}
