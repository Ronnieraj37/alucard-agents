// Streams Alucard alerts from the Hedera testnet HCS topic over mirror node gRPC.
// Prints one JSON line per alert to stdout (for Claude Code's Monitor tool or any agent).
// No Hedera private key is required: mirror node subscriptions are public and read-only.
//
// Usage (from frontend/):
//   OWNER=0x... npx tsx scripts/hedera-listen.ts [--since <unix>] [--topic 0.0.x]
import { Client, Timestamp, TopicId, TopicMessageQuery } from "@hashgraph/sdk";
import { getTopicId, isAlertMessage, matchesOwner, topicHashscanUrl } from "../lib/hedera";

function arg(name: string): string | undefined {
  const idx = process.argv.indexOf(name);
  return idx >= 0 && idx + 1 < process.argv.length ? process.argv[idx + 1] : undefined;
}

const owner = (arg("--owner") ?? process.env.OWNER)?.trim();
const topicId = (arg("--topic") ?? getTopicId())?.trim();
const sinceArg = arg("--since");
let lastUnix = sinceArg ? Number(sinceArg) : Math.floor(Date.now() / 1000);

if (!topicId) {
  console.error("No Hedera topic ID configured. Set HEDERA_TOPIC_ID or create deployments/hedera.json.");
  process.exit(1);
}

const seen = new Set<number>();
let backoffMs = 1000;

function subscribe() {
  const client = Client.forTestnet();
  const startTime = new Timestamp(Math.max(0, Math.floor(lastUnix)), 0);

  const query = new TopicMessageQuery()
    .setTopicId(TopicId.fromString(topicId!))
    .setStartTime(startTime);

  query.subscribe(
    client,
    (_msg, err) => {
      console.error(`[hedera-listen] stream error: ${err instanceof Error ? err.message : String(err)}`);
      try {
        client.close();
      } catch {
        // ignore
      }
      const wait = backoffMs;
      backoffMs = Math.min(backoffMs * 2, 30_000);
      setTimeout(subscribe, wait);
    },
    (msg) => {
      backoffMs = 1000;
      const seq = Number(msg.sequenceNumber);
      if (seen.has(seq)) return;
      seen.add(seq);

      const tsSec = msg.consensusTimestamp ? msg.consensusTimestamp.seconds.toNumber() : Math.floor(Date.now() / 1000);
      if (tsSec > lastUnix) lastUnix = tsSec;

      try {
        const raw = Buffer.from(msg.contents).toString("utf8");
        const parsed = JSON.parse(raw) as unknown;
        if (!isAlertMessage(parsed)) return;
        if (owner && !matchesOwner(parsed.owner, owner)) return;

        const out = {
          kind: parsed.kind,
          at: parsed.at,
          title: parsed.title,
          body: parsed.body,
          owner: parsed.owner,
          subject: parsed.subject,
          data: parsed.data ?? null,
          action: parsed.action ?? null,
          sequenceNumber: seq,
          consensusTimestamp: msg.consensusTimestamp
            ? `${msg.consensusTimestamp.seconds.toString()}.${String(msg.consensusTimestamp.nanos.toNumber()).padStart(9, "0")}`
            : null,
          hashscanUrl: topicHashscanUrl(topicId!),
        };
        process.stdout.write(JSON.stringify(out) + "\n");
      } catch {
        // ignore non-JSON messages
      }
    },
  );
}

process.on("SIGINT", () => process.exit(0));
process.on("SIGTERM", () => process.exit(0));

subscribe();
