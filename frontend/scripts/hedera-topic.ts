// Creates the Alucard alerts HCS topic on Hedera testnet once and records it in deployments/hedera.json.
//
// Usage (from frontend/):
//   HEDERA_ACCOUNT_ID=0.0.x HEDERA_PRIVATE_KEY=... npx tsx scripts/hedera-topic.ts [--force]
//
// To rerun and create a new topic (overwriting deployments/hedera.json), pass --force.
import fs from "node:fs";
import path from "node:path";
import { AccountId, Client, PrivateKey, TopicCreateTransaction } from "@hashgraph/sdk";
import { topicHashscanUrl } from "../lib/hedera";

function loadEnvLocal() {
  const envPath = path.resolve(process.cwd(), ".env.local");
  if (!fs.existsSync(envPath)) return;
  for (const line of fs.readFileSync(envPath, "utf8").split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    const k = trimmed.slice(0, eq).trim();
    let v = trimmed.slice(eq + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1);
    }
    if (!process.env[k]) process.env[k] = v;
  }
}

async function main() {
  loadEnvLocal();
  const force = process.argv.includes("--force");
  const outPath = path.resolve(process.cwd(), "../deployments/hedera.json");

  if (fs.existsSync(outPath) && !force) {
    const existing = JSON.parse(fs.readFileSync(outPath, "utf8")) as { alertsTopic?: string };
    console.log(`Topic already exists in deployments/hedera.json: ${existing.alertsTopic}`);
    console.log(`HashScan: ${topicHashscanUrl(existing.alertsTopic ?? "")}`);
    console.log("Pass --force to create a new topic and overwrite deployments/hedera.json.");
    return;
  }

  const accountId = process.env.HEDERA_ACCOUNT_ID?.trim();
  const privateKeyStr = process.env.HEDERA_PRIVATE_KEY?.trim();
  if (!accountId || !privateKeyStr) {
    console.error("Missing HEDERA_ACCOUNT_ID or HEDERA_PRIVATE_KEY (set in env or frontend/.env.local).");
    process.exit(1);
  }

  const key = privateKeyStr.startsWith("0x")
    ? PrivateKey.fromStringECDSA(privateKeyStr.slice(2))
    : PrivateKey.fromString(privateKeyStr);

  const client = Client.forTestnet();
  client.setOperator(AccountId.fromString(accountId), key);

  try {
    const tx = await new TopicCreateTransaction()
      .setTopicMemo("alucard alerts v1")
      .setSubmitKey(key.publicKey)
      .execute(client);
    const receipt = await tx.getReceipt(client);
    const topicId = receipt.topicId?.toString();
    if (!topicId) throw new Error("TopicCreateTransaction receipt missing topicId");

    const record = {
      network: "testnet",
      alertsTopic: topicId,
      createdAt: new Date().toISOString(),
    };
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, JSON.stringify(record, null, 2) + "\n", "utf8");

    console.log(`Created Hedera testnet topic: ${topicId}`);
    console.log(`HashScan: ${topicHashscanUrl(topicId)}`);
    console.log(`Saved to deployments/hedera.json`);
  } finally {
    client.close();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : String(e));
  process.exit(1);
});
