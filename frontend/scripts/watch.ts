// Watcher: checks Chainlink prices, the owner's positions, playbooks, and waiting claims,
// publishes alerts to Hedera HCS, and suggests /open#... links when useful.
//
// Usage (from frontend/):
//   OWNER=0x... [VAULTS=0x..,0x..] [HEDERA_*] RPC_URL=... npx tsx scripts/watch.ts [--every 60] [--dry]
import fs from "node:fs";
import path from "node:path";
import { type Hex, createPublicClient, getAddress, http, isAddress } from "viem";
import { checkStrategy, client as defaultClient, liveState } from "../lib/agent/core";
import { readPlaybook } from "../lib/agent/playbook";
import { CHAIN, CHAIN_ID, rpcUrl } from "../lib/chain";
import { conditionalOrdersAbi, playbookFactoryAbi, priceFeedsAbi, sharedPositionsAbi } from "../lib/generated/abis";
import { type AlertKind, type AlertMessage, formatAlertOwner, publishAlert } from "../lib/hedera";
import { encodeIntent } from "../lib/intent";
import { CORE, POOLS, type Pool, TOKENS, priceAtTick, priceRange } from "../lib/pools";
import { type RulePosition, loadRulePosition } from "../lib/positions";
import { type Rules } from "../lib/rules";

export type PriceSample = { t: number; chainlink: number | null; pool: number };

export type WatchState = {
  prices: Record<number, PriceSample[]>;
  positions: Record<
    string,
    {
      inRange: boolean;
      status: string;
      liveIsHome: boolean;
      lastRunDown: number;
      lastRunUp: number;
    }
  >;
  vaults: Record<
    string,
    {
      liveIndex: number | null;
    }
  >;
  cooloff: Record<string, number>;
};

export const defaultState = (): WatchState => ({
  prices: {},
  positions: {},
  vaults: {},
  cooloff: {},
});

const STATE_PATH = path.resolve(process.cwd(), ".watch-state.json");
const TWO_HOURS = 7200;

export function loadState(filePath = STATE_PATH): WatchState {
  try {
    if (fs.existsSync(filePath)) {
      const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as Partial<WatchState>;
      return {
        prices: parsed.prices ?? {},
        positions: parsed.positions ?? {},
        vaults: parsed.vaults ?? {},
        cooloff: parsed.cooloff ?? {},
      };
    }
  } catch {
    // ignore corrupt state file and start fresh
  }
  return defaultState();
}

export function saveState(state: WatchState, filePath = STATE_PATH) {
  fs.writeFileSync(filePath, JSON.stringify(state, null, 2) + "\n", "utf8");
}

export type PoolSnapshot = {
  pool: Pool;
  poolPrice: number;
  chainlinkPrice: number | null;
  nearChainlink: boolean;
  tick: number;
  sqrtPrice: number;
};

export type PlaybookSnapshot = Awaited<ReturnType<typeof readPlaybook>>;

export type ClaimSnapshot = {
  kind: "owed" | "shared" | "vault";
  subject: { pool: number | null; position: string | null; vault: string | null };
  summary: string;
};

export type WatchSnapshot = {
  pools: PoolSnapshot[];
  positions: RulePosition[];
  playbooks: PlaybookSnapshot[];
  claims: ClaimSnapshot[];
};

export type WatchReader = (owner: Hex, extraVaults: Hex[]) => Promise<WatchSnapshot>;

export async function readChainSnapshot(owner: Hex, extraVaults: Hex[] = []): Promise<WatchSnapshot> {
  const c = createPublicClient({ chain: CHAIN, transport: http(rpcUrl()) });

  const pools = await Promise.all(
    POOLS.map(async (pool): Promise<PoolSnapshot> => {
      const [live, pair] = await Promise.all([
        liveState(pool),
        c.readContract({
          address: CORE.priceFeeds,
          abi: priceFeedsAbi,
          functionName: "pairTick",
          args: [pool.key.currency0, pool.key.currency1],
        }),
      ]);
      const chainlinkPrice = pair[0] ? priceAtTick(pool, Number(pair[1])) : null;
      return {
        pool,
        poolPrice: live.price,
        chainlinkPrice,
        nearChainlink: live.nearChainlink,
        tick: live.tick,
        sqrtPrice: live.sqrtPrice,
      };
    }),
  );

  const orderIds = await c.readContract({
    address: CORE.conditionalOrders,
    abi: conditionalOrdersAbi,
    functionName: "ordersOf",
    args: [owner],
  });
  const loadedPositions = await Promise.all(orderIds.map((id) => loadRulePosition(c, id)));
  const positions = loadedPositions.filter((p): p is RulePosition => p !== null);

  let factoryVaults: Hex[] = [];
  if (CORE.playbookFactory) {
    try {
      const vs = await c.readContract({
        address: CORE.playbookFactory,
        abi: playbookFactoryAbi,
        functionName: "vaultsOf",
        args: [owner],
      });
      factoryVaults = [...vs];
    } catch {
      // ignore if factory not deployed on this fork
    }
  }
  const allVaults = Array.from(new Set([...factoryVaults, ...extraVaults].map((v) => getAddress(v))));
  const playbooks = await Promise.all(allVaults.map((v) => readPlaybook(v)));

  const claims: ClaimSnapshot[] = [];

  // 1. Proceeds/refunds held in ConditionalOrders
  for (const t of TOKENS) {
    try {
      const owed = await c.readContract({
        address: CORE.conditionalOrders,
        abi: conditionalOrdersAbi,
        functionName: "owed",
        args: [owner, t.address],
      });
      if (owed > 0n) {
        const amt = Number(owed) / 10 ** t.decimals;
        claims.push({
          kind: "owed",
          subject: { pool: null, position: null, vault: null },
          summary: `${amt.toFixed(4)} ${t.symbol} waiting to be withdrawn`,
        });
      }
    } catch {
      // skip
    }
  }

  // 2. SharedPositions claimable proceeds
  if (CORE.sharedPositions) {
    try {
      const bucketIds = await c.readContract({
        address: CORE.sharedPositions,
        abi: sharedPositionsAbi,
        functionName: "bucketsOf",
        args: [owner],
      });
      for (const id of bucketIds) {
        const [b, claim] = await Promise.all([
          c.readContract({ address: CORE.sharedPositions, abi: sharedPositionsAbi, functionName: "bucketInfo", args: [id] }),
          c.readContract({ address: CORE.sharedPositions, abi: sharedPositionsAbi, functionName: "claimable", args: [id, owner] }),
        ]);
        if (b.ran && (claim[0] > 0n || claim[1] > 0n)) {
          claims.push({
            kind: "shared",
            subject: { pool: Number(b.pool), position: id.toString(), vault: null },
            summary: `Shared position #${id.toString()} exited and has tokens to claim`,
          });
        }
      }
    } catch {
      // skip
    }
  }

  // 3. Playbook vaults holding payouts
  for (const pb of playbooks) {
    const heldEntries = Object.entries(pb.heldInVault);
    if (heldEntries.length > 0) {
      const poolIdx = typeof pb.pool?.index === "number" ? pb.pool.index : null;
      claims.push({
        kind: "vault",
        subject: { pool: poolIdx, position: pb.orderId, vault: pb.vault },
        summary: `Playbook vault holds ${heldEntries.map(([k, v]) => `${v.toFixed(4)} ${k}`).join(" + ")}`,
      });
    }
  }

  return { pools, positions, playbooks, claims };
}


export type WatchOptions = {
  owner: Hex;
  vaults?: Hex[];
  state?: WatchState;
  now?: number;
  dry?: boolean;
  cooloffSec?: number;
  dropPct?: number;
  windowMin?: number;
  nearPct?: number;
  publicAppUrl?: string;
  reader?: WatchReader;
  publisher?: (alert: AlertMessage) => Promise<unknown>;
  log?: (msg: string) => void;
};

function cooloffKey(kind: AlertKind, subject: AlertMessage["subject"]): string {
  return `${kind}:${subject.pool ?? "-"}:${subject.position ?? "-"}:${subject.vault ?? "-"}`;
}

function fmtNum(n: number): string {
  return n >= 100 ? n.toLocaleString("en-US", { maximumFractionDigits: 1 }) : n.toPrecision(4);
}

/** Suggest "Add a stop" /open#... link if the owner has a position on this pool with no downside step. */
async function buildStopAction(
  pos: RulePosition,
  snap: PoolSnapshot,
  publicAppUrl: string,
): Promise<{ text: string; url: string } | undefined> {
  if (pos.rules.down?.trigger) return undefined;
  const stopRules: Rules = {
    down: { trigger: { kind: "leave" }, actions: [{ kind: "withdraw", pct: 100 }, { kind: "convert", to: "quote" }], repeat: false },
    up: { trigger: null, actions: [], repeat: false },
  };
  const checked = checkStrategy(
    pos.pool,
    stopRules,
    [pos.tickLower, pos.tickUpper],
    { tick: snap.tick, price: snap.poolPrice, sqrtPrice: snap.sqrtPrice, nearChainlink: snap.nearChainlink },
  );
  if (!checked.contractAccepts) return undefined;
  const fragment = await encodeIntent("open", CHAIN_ID, {
    pool: pos.pool.index,
    range: { lowPct: -5, highPct: 5 },
    strategy: stopRules,
  });
  return { text: "Add a stop", url: `${publicAppUrl}/open#${fragment}` };
}

export async function watchOnce(opts: WatchOptions): Promise<{ alerts: AlertMessage[]; state: WatchState }> {
  const now = opts.now ?? Math.floor(Date.now() / 1000);
  const state = opts.state ?? loadState();
  const cooloffSec = opts.cooloffSec ?? 1800;
  const dropPct = opts.dropPct ?? Number(process.env.DROP_PCT ?? 5);
  const windowMin = opts.windowMin ?? Number(process.env.WINDOW_MIN ?? 15);
  const nearPct = opts.nearPct ?? Number(process.env.NEAR_PCT ?? 2);
  const publicAppUrl = (opts.publicAppUrl ?? process.env.PUBLIC_APP_URL ?? "https://alucard-agents.vercel.app").replace(/\/+$/, "");
  const log = opts.log ?? console.log;
  const ownerField = formatAlertOwner(opts.owner);

  const reader = opts.reader ?? readChainSnapshot;
  const snap = await reader(opts.owner, opts.vaults ?? []);
  const poolMap = new Map(snap.pools.map((p) => [p.pool.index, p]));

  const alerts: AlertMessage[] = [];
  const tryEmit = (alert: AlertMessage) => {
    const key = cooloffKey(alert.kind, alert.subject);
    const last = state.cooloff[key];
    if (last !== undefined && now - last < cooloffSec) return;
    state.cooloff[key] = now;
    alerts.push(alert);
  };

  // 1. Price moves (using Chainlink price, never pool price alone)
  const windowSec = windowMin * 60;
  for (const p of snap.pools) {
    const idx = p.pool.index;
    const buf = (state.prices[idx] ?? []).filter((s) => now - s.t <= TWO_HOURS);
    buf.push({ t: now, chainlink: p.chainlinkPrice, pool: p.poolPrice });
    state.prices[idx] = buf;

    if (p.chainlinkPrice === null || p.chainlinkPrice <= 0) continue;
    const inWin = buf.filter((s) => now - s.t <= windowSec && s.chainlink !== null && s.chainlink > 0);
    if (inWin.length < 2) continue;

    let maxSample = inWin[0];
    let minSample = inWin[0];
    for (const s of inWin) {
      if ((s.chainlink ?? 0) > (maxSample.chainlink ?? 0)) maxSample = s;
      if ((s.chainlink ?? Infinity) < (minSample.chainlink ?? Infinity)) minSample = s;
    }

    const dropFromMax = ((p.chainlinkPrice - maxSample.chainlink!) / maxSample.chainlink!) * 100;
    const jumpFromMin = ((p.chainlinkPrice - minSample.chainlink!) / minSample.chainlink!) * 100;

    if (dropFromMax <= -dropPct) {
      const mins = Math.max(1, Math.round((now - maxSample.t) / 60));
      const posOnPool = snap.positions.find((pos) => pos.pool.index === idx);
      const pbOnPool = snap.playbooks.find((pb) => pb.pool?.index === idx && pb.open);
      let action = posOnPool ? await buildStopAction(posOnPool, p, publicAppUrl) : undefined;
      if (!action && pbOnPool && pbOnPool.book.length > 1) {
        action = { text: "Switch playbook", url: `${publicAppUrl}/pool?as=${opts.owner}` };
      }
      tryEmit({
        v: 1,
        app: "alucard",
        chainId: CHAIN_ID,
        kind: "price_drop",
        at: now,
        owner: ownerField,
        subject: { pool: idx, position: posOnPool ? posOnPool.id.toString() : null, vault: pbOnPool ? pbOnPool.vault : null },
        title: `${p.pool.base.symbol} ${dropFromMax.toFixed(1)}% in ${mins} min`,
        body: `Chainlink ${p.pool.base.symbol}/${p.pool.quote.symbol} is ${fmtNum(p.chainlinkPrice)} (pool ${fmtNum(p.poolPrice)}).`,
        data: {
          chainlink: Number(p.chainlinkPrice.toPrecision(6)),
          pool: Number(p.poolPrice.toPrecision(6)),
          changePct: Number(dropFromMax.toFixed(2)),
          windowMin: mins,
        },
        ...(action ? { action } : {}),
      });
    } else if (jumpFromMin >= dropPct) {
      const mins = Math.max(1, Math.round((now - minSample.t) / 60));
      const posOnPool = snap.positions.find((pos) => pos.pool.index === idx);
      tryEmit({
        v: 1,
        app: "alucard",
        chainId: CHAIN_ID,
        kind: "price_jump",
        at: now,
        owner: ownerField,
        subject: { pool: idx, position: posOnPool ? posOnPool.id.toString() : null, vault: null },
        title: `${p.pool.base.symbol} +${jumpFromMin.toFixed(1)}% in ${mins} min`,
        body: `Chainlink ${p.pool.base.symbol}/${p.pool.quote.symbol} is ${fmtNum(p.chainlinkPrice)} (pool ${fmtNum(p.poolPrice)}).`,
        data: {
          chainlink: Number(p.chainlinkPrice.toPrecision(6)),
          pool: Number(p.poolPrice.toPrecision(6)),
          changePct: Number(jumpFromMin.toFixed(2)),
          windowMin: mins,
        },
      });
    }
  }

  // 2. Positions: out_of_range, back_in_range, step_near, step_ran, waiting_on_guard
  for (const pos of snap.positions) {
    const idStr = pos.id.toString();
    const prev = state.positions[idStr];
    const inRange = pos.tick >= pos.tickLower && pos.tick < pos.tickUpper;
    const pSnap = poolMap.get(pos.pool.index);
    const currentPrice = pSnap?.poolPrice ?? priceAtTick(pos.pool, pos.tick);

    if (prev) {
      if (prev.status !== pos.status || prev.liveIsHome !== pos.liveIsHome || prev.lastRunDown !== pos.lastRun.down || prev.lastRunUp !== pos.lastRun.up) {
        tryEmit({
          v: 1,
          app: "alucard",
          chainId: CHAIN_ID,
          kind: "step_ran",
          at: now,
          owner: ownerField,
          subject: { pool: pos.pool.index, position: idStr, vault: null },
          title: `Position #${idStr} step ran`,
          body: `${pos.pool.label} is now ${pos.status} (price ${fmtNum(currentPrice)}).`,
          data: { status: pos.status, price: Number(currentPrice.toPrecision(6)) },
        });
      }

      if (pos.status === "home" && prev.inRange && !inRange) {
        tryEmit({
          v: 1,
          app: "alucard",
          chainId: CHAIN_ID,
          kind: "out_of_range",
          at: now,
          owner: ownerField,
          subject: { pool: pos.pool.index, position: idStr, vault: null },
          title: `Position #${idStr} out of range`,
          body: `${pos.pool.label} moved outside your range at ${fmtNum(currentPrice)}.`,
          data: { price: Number(currentPrice.toPrecision(6)) },
        });
      } else if (pos.status === "home" && !prev.inRange && inRange) {
        tryEmit({
          v: 1,
          app: "alucard",
          chainId: CHAIN_ID,
          kind: "back_in_range",
          at: now,
          owner: ownerField,
          subject: { pool: pos.pool.index, position: idStr, vault: null },
          title: `Position #${idStr} back in range`,
          body: `${pos.pool.label} returned inside your range at ${fmtNum(currentPrice)}.`,
          data: { price: Number(currentPrice.toPrecision(6)) },
        });
      }
    }

    // waiting_on_guard
    if (pSnap && !pSnap.nearChainlink && (pos.ready.down || pos.ready.up || pos.blocked.down || pos.blocked.up)) {
      tryEmit({
        v: 1,
        app: "alucard",
        chainId: CHAIN_ID,
        kind: "waiting_on_guard",
        at: now,
        owner: ownerField,
        subject: { pool: pos.pool.index, position: idStr, vault: null },
        title: `Position #${idStr} waiting on Chainlink guard`,
        body: `A step on ${pos.pool.label} is ready, but the pool price (${fmtNum(pSnap.poolPrice)}) is away from Chainlink.`,
        data: { pool: Number(pSnap.poolPrice.toPrecision(6)), chainlink: pSnap.chainlinkPrice },
      });
    }

    // step_near
    if (pos.status === "home" && currentPrice > 0) {
      const [lo, hi] = priceRange(pos.pool, pos.tickLower, pos.tickUpper);
      const levels: { side: "down" | "up"; level: number }[] = [];
      for (const side of ["down", "up"] as const) {
        const lane = pos.rules[side];
        if (!lane?.trigger) continue;
        if (lane.trigger.kind === "leave") {
          const buf = (lane.trigger.bufferPct ?? 0) / 100;
          levels.push({ side, level: side === "down" ? lo * (1 - buf) : hi * (1 + buf) });
        } else if ((lane.trigger.kind === "price" || lane.trigger.kind === "chainlink") && lane.trigger.price) {
          if (!lane.trigger.poolIndex || lane.trigger.poolIndex === pos.pool.index) {
            levels.push({ side, level: lane.trigger.price });
          }
        }
      }
      for (const { side, level } of levels) {
        if (level <= 0) continue;
        const distPct = Math.abs(((currentPrice - level) / level) * 100);
        const notPastYet = side === "down" ? currentPrice >= level : currentPrice <= level;
        if (notPastYet && distPct <= nearPct) {
          tryEmit({
            v: 1,
            app: "alucard",
            chainId: CHAIN_ID,
            kind: "step_near",
            at: now,
            owner: ownerField,
            subject: { pool: pos.pool.index, position: idStr, vault: null },
            title: `Position #${idStr} ${side} step ${distPct.toFixed(1)}% away`,
            body: `${pos.pool.label} is at ${fmtNum(currentPrice)}; your ${side} rule runs at ${fmtNum(level)}.`,
            data: { price: Number(currentPrice.toPrecision(6)), level: Number(level.toPrecision(6)), distPct: Number(distPct.toFixed(2)) },
          });
          break;
        }
      }
    }

    state.positions[idStr] = {
      inRange,
      status: pos.status,
      liveIsHome: pos.liveIsHome,
      lastRunDown: pos.lastRun.down,
      lastRunUp: pos.lastRun.up,
    };
  }

  // 3. Playbook switches
  for (const pb of snap.playbooks) {
    const vKey = pb.vault.toLowerCase();
    const prev = state.vaults[vKey];
    const liveIdx = pb.live.index;
    const poolIdx = typeof pb.pool?.index === "number" ? pb.pool.index : null;
    if (prev && prev.liveIndex !== liveIdx) {
      const who = liveIdx === null ? "owner (custom rule)" : "agent or owner";
      tryEmit({
        v: 1,
        app: "alucard",
        chainId: CHAIN_ID,
        kind: "playbook_switched",
        at: now,
        owner: ownerField,
        subject: { pool: poolIdx, position: pb.orderId, vault: pb.vault },
        title: `Playbook switched (${who})`,
        body: liveIdx === null ? "The owner set a custom rule on the vault." : `Active strategy is now #${liveIdx}: ${pb.liveRule.join("; ") || "updated"}.`,
        data: { from: prev.liveIndex, to: liveIdx },
      });
    }
    state.vaults[vKey] = { liveIndex: liveIdx };
  }

  // 4. Waiting claims
  for (const c of snap.claims) {
    tryEmit({
      v: 1,
      app: "alucard",
      chainId: CHAIN_ID,
      kind: "claim_waiting",
      at: now,
      owner: ownerField,
      subject: c.subject,
      title: "Tokens waiting to be claimed",
      body: c.summary,
      action: { text: "Claim in Alucard", url: `${publicAppUrl}/pool?as=${opts.owner}` },
    });
  }

  // 5. Deliver alerts
  for (const a of alerts) {
    log(`[watch] ${a.kind}: ${a.title} — ${a.body}`);
    if (!opts.dry) {
      if (opts.publisher) {
        await opts.publisher(a);
      } else {
        await publishAlert(a);
      }
    }
  }

  if (!opts.dry && !opts.state) saveState(state);
  return { alerts, state };
}

async function main() {
  const rawOwner = process.env.OWNER?.trim();
  if (!rawOwner || !isAddress(rawOwner)) {
    console.error("OWNER=0x... is required and must be a valid address.");
    process.exit(1);
  }
  const owner = getAddress(rawOwner);
  const vaults = (process.env.VAULTS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => isAddress(s))
    .map((s) => getAddress(s));

  const dry = process.argv.includes("--dry");
  const everyIdx = process.argv.indexOf("--every");
  const everySec = everyIdx >= 0 && process.argv[everyIdx + 1] ? Number(process.argv[everyIdx + 1]) : 0;

  if (everySec > 0) {
    console.log(`Watching ${owner} every ${everySec}s${dry ? " (dry run)" : ""}...`);
    while (true) {
      try {
        const res = await watchOnce({ owner, vaults, dry });
        if (res.alerts.length === 0) console.log(`[watch] ${new Date().toISOString()} no new alerts`);
      } catch (e) {
        console.error("[watch] error:", e instanceof Error ? e.message : String(e));
      }
      await new Promise((r) => setTimeout(r, everySec * 1000));
    }
  } else {
    const res = await watchOnce({ owner, vaults, dry });
    if (res.alerts.length === 0) console.log("[watch] no new alerts");
  }
}

if (process.argv[1]?.endsWith("watch.ts")) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
