// Hedera Consensus Service (HCS) integration for Alucard alerts (testnet).
// Reads use the Hedera Mirror Node REST API (no SDK or key needed, works on Vercel).
// Writes dynamically import @hashgraph/sdk so serverless routes never bundle it.
import fs from "node:fs";
import path from "node:path";
import { type Hex, getAddress, isAddress, keccak256, toHex } from "viem";

export type AlertKind =
  | "price_drop"
  | "price_jump"
  | "out_of_range"
  | "back_in_range"
  | "step_near"
  | "step_ran"
  | "waiting_on_guard"
  | "playbook_switched"
  | "claim_waiting";

export type AlertSubject = {
  pool: number | null;
  position: string | null;
  vault: string | null;
};

export type AlertAction = {
  text: string;
  url: string;
};

export type AlertMessage = {
  v: 1;
  app: "alucard";
  chainId: number;
  kind: AlertKind;
  at: number;
  owner: string;
  subject: AlertSubject;
  title: string;
  body: string;
  data?: Record<string, unknown>;
  action?: AlertAction;
};

export type StoredAlert = AlertMessage & {
  consensus_timestamp: string;
  sequence_number: number;
  hashscanUrl: string;
};

export type PublishResult = {
  topicId: string;
  sequenceNumber: number;
  consensusTimestamp: string;
  hashscanUrl: string;
};

const MIRROR_BASE = "https://testnet.mirrornode.hedera.com/api/v1";
export const HASHSCAN_TOPIC_BASE = "https://hashscan.io/testnet/topic";

export const ALERTS_TOPIC = "0.0.11750247";

/** Resolve the Hedera testnet alerts topic ID from env or deployments/hedera.json. */
export function getTopicId(): string | null {
  const fromEnv = process.env.HEDERA_TOPIC_ID?.trim();
  if (fromEnv) return fromEnv;
  for (const rel of ["deployments/hedera.json", "../deployments/hedera.json"]) {
    const p = path.resolve(process.cwd(), rel);
    try {
      if (fs.existsSync(p)) {
        const j = JSON.parse(fs.readFileSync(p, "utf8")) as { alertsTopic?: string };
        if (j.alertsTopic) return j.alertsTopic;
      }
    } catch {
      // ignore malformed deployment file
    }
  }
  // the public testnet topic (deployments/hedera.json), for deployments that do not ship that file
  return ALERTS_TOPIC;
}

export function topicHashscanUrl(topicId: string): string {
  return `${HASHSCAN_TOPIC_BASE}/${topicId}`;
}

/** Deterministic keccak256 hash of an owner address for private alert mode (ALERTS_PUBLIC=0). */
export function hashOwner(owner: string): Hex {
  return keccak256(toHex(owner.toLowerCase()));
}

/** Format owner for publication: raw checksummed address by default, or hash when ALERTS_PUBLIC=0. */
export function formatAlertOwner(owner: string, publicAlerts = process.env.ALERTS_PUBLIC !== "0"): string {
  if (!publicAlerts) return hashOwner(owner);
  return isAddress(owner) ? getAddress(owner) : owner;
}

/** Check whether an alert's owner field matches the given owner address (raw or hashed). */
export function matchesOwner(alertOwner: string, targetOwner: string): boolean {
  const a = alertOwner.toLowerCase();
  const t = targetOwner.toLowerCase();
  if (a === t) return true;
  if (a === hashOwner(t).toLowerCase()) return true;
  if (isAddress(targetOwner)) {
    const checksummedHash = keccak256(toHex(getAddress(targetOwner))).toLowerCase();
    if (a === checksummedHash) return true;
  }
  return false;
}

/** Validate that a decoded JSON payload is a well-formed Alucard v1 alert. */
export function isAlertMessage(x: unknown): x is AlertMessage {
  if (!x || typeof x !== "object" || Array.isArray(x)) return false;
  const a = x as Record<string, unknown>;
  return (
    a.v === 1 &&
    a.app === "alucard" &&
    typeof a.chainId === "number" &&
    typeof a.kind === "string" &&
    typeof a.at === "number" &&
    typeof a.owner === "string" &&
    typeof a.title === "string" &&
    typeof a.body === "string" &&
    !!a.subject &&
    typeof a.subject === "object"
  );
}

/** Publish an alert to the configured Hedera testnet topic. Never throws past the caller. */
export async function publishAlert(alert: AlertMessage, topicId = getTopicId()): Promise<PublishResult | null> {
  const accountId = process.env.HEDERA_ACCOUNT_ID?.trim();
  const privateKeyStr = process.env.HEDERA_PRIVATE_KEY?.trim();
  if (!topicId || !accountId || !privateKeyStr) {
    console.error("[hedera] skipping publish: HEDERA_TOPIC_ID, HEDERA_ACCOUNT_ID, or HEDERA_PRIVATE_KEY not set");
    return null;
  }

  try {
    const payload = JSON.stringify(alert);
    if (Buffer.byteLength(payload, "utf8") > 1024) {
      console.error(`[hedera] warning: alert payload is ${Buffer.byteLength(payload, "utf8")} bytes (>1024B)`);
    }

    const sdk = await import("@hashgraph/sdk");
    const client = sdk.Client.forTestnet();
    const key = privateKeyStr.startsWith("0x")
      ? sdk.PrivateKey.fromStringECDSA(privateKeyStr.slice(2))
      : sdk.PrivateKey.fromString(privateKeyStr);
    client.setOperator(sdk.AccountId.fromString(accountId), key);

    try {
      const tx = await new sdk.TopicMessageSubmitTransaction()
        .setTopicId(sdk.TopicId.fromString(topicId))
        .setMessage(payload)
        .execute(client);
      const receipt = await tx.getReceipt(client);
      const record = await tx.getRecord(client);
      const sequenceNumber = Number(receipt.topicSequenceNumber ?? 0);
      const consensusTimestamp = record.consensusTimestamp
        ? `${record.consensusTimestamp.seconds.toString()}.${String(record.consensusTimestamp.nanos.toNumber()).padStart(9, "0")}`
        : String(Math.floor(Date.now() / 1000));
      return {
        topicId,
        sequenceNumber,
        consensusTimestamp,
        hashscanUrl: topicHashscanUrl(topicId),
      };
    } finally {
      client.close();
    }
  } catch (err) {
    console.error("[hedera] failed to publish alert:", err instanceof Error ? err.message : String(err));
    return null;
  }
}

export type ReadAlertsOptions = {
  owner?: string;
  since?: number;
  limit?: number;
  topicId?: string | null;
};

export type ReadAlertsResult = {
  topicId: string | null;
  hashscanUrl: string | null;
  alerts: StoredAlert[];
};

type MirrorMessage = {
  consensus_timestamp: string;
  sequence_number: number;
  message: string;
};

/** Read alerts from the Hedera testnet Mirror Node REST API. Works on Vercel without @hashgraph/sdk. */
export async function readAlerts(opts: ReadAlertsOptions = {}): Promise<ReadAlertsResult> {
  const topicId = opts.topicId === undefined ? getTopicId() : opts.topicId;
  if (!topicId) {
    return { topicId: null, hashscanUrl: null, alerts: [] };
  }

  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 100);
  // Fetch extra if filtering by owner so we still return up to `limit` matching alerts.
  const fetchLimit = opts.owner ? Math.min(limit * 3, 100) : limit;
  const url = new URL(`${MIRROR_BASE}/topics/${encodeURIComponent(topicId)}/messages`);
  url.searchParams.set("order", "desc");
  url.searchParams.set("limit", String(fetchLimit));
  if (opts.since !== undefined && Number.isFinite(opts.since)) {
    url.searchParams.set("timestamp", `gte:${Math.floor(opts.since)}.000000000`);
  }

  const res = await fetch(url.toString(), { next: { revalidate: 0 } });
  if (res.status === 404) {
    return { topicId, hashscanUrl: topicHashscanUrl(topicId), alerts: [] };
  }
  if (!res.ok) {
    throw new Error(`Hedera mirror node returned ${res.status}`);
  }

  const json = (await res.json()) as { messages?: MirrorMessage[] };
  const hashscanUrl = topicHashscanUrl(topicId);
  const alerts: StoredAlert[] = [];

  for (const m of json.messages ?? []) {
    try {
      const raw = Buffer.from(m.message, "base64").toString("utf8");
      const parsed = JSON.parse(raw) as unknown;
      if (!isAlertMessage(parsed)) continue;
      if (opts.since !== undefined && parsed.at < opts.since) continue;
      if (opts.owner && !matchesOwner(parsed.owner, opts.owner)) continue;
      alerts.push({
        ...parsed,
        consensus_timestamp: m.consensus_timestamp,
        sequence_number: m.sequence_number,
        hashscanUrl,
      });
      if (alerts.length >= limit) break;
    } catch {
      // skip non-JSON or malformed messages
    }
  }

  return { topicId, hashscanUrl, alerts };
}
