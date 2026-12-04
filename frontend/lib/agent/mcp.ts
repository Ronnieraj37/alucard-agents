// The agent API as an MCP server: the same operations as /api/v1 (lib/agent/handlers.ts), as tools an agent can call
// without writing HTTP. Stateless: every request gets a fresh server, so it runs on serverless functions.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { FORMAT, HONESTY, type Result, WHAT, check, pools, prepare, replay } from "./handlers";

const INSTRUCTIONS = `${WHAT}

How to use it: call get_strategy_format once, then list_pools to see pools and their prices. Write a strategy and call
check_strategy until contractAccepts is true (every problem names its field). Then replay_strategy, with windows: true
to see many periods rather than one. If the owner wants it, prepare_open_position returns unsigned transactions for
the owner's wallet; never present them as sent.

${HONESTY} Never tell the owner a strategy will earn or beat holding.`;

const pool = z.union([z.number().int(), z.string()]).describe("a pool index or name from list_pools");
const strategy = z
  .record(z.string(), z.unknown())
  .describe("{down?: Lane, up?: Lane, plan?: Plan}; see get_strategy_format. Example: {down: {trigger: {kind: \"leave\"}, actions: [{kind: \"withdraw\", pct: 100}]}}");
const range = z.record(z.string(), z.unknown()).optional().describe("{lowPct, highPct} around the price now (default -5/+5), {low, high} in prices, or {full: true}");
const settings = z.record(z.string(), z.unknown()).optional().describe("{keeperFeeBps 0-100, slippagePct 0.1-25.5, expiryDays 1-365}");

/** A tool's answer: the same JSON the HTTP API returns; a refusal is an error the agent can fix. */
const reply = (r: Result) => ({
  content: [{ type: "text" as const, text: JSON.stringify(r.body, null, 1) }],
  structuredContent: r.body,
  isError: r.body.ok !== true,
});
/** The tool's arguments as the API's body, without the fields the agent left out. */
const bodyOf = (args: Record<string, unknown>) => Object.fromEntries(Object.entries(args).filter(([, v]) => v !== undefined));

const READ = { readOnlyHint: true, openWorldHint: true } as const;

export function makeServer() {
  const s = new McpServer({ name: "alucard", version: "1.0.0" }, { instructions: INSTRUCTIONS });

  s.registerTool(
    "get_strategy_format",
    { title: "Strategy format", description: "The strategy format: conditions, steps, plan, range, settings and replay options, with examples. Read this before writing a strategy.", annotations: { readOnlyHint: true } },
    async () => ({ content: [{ type: "text", text: JSON.stringify({ what: WHAT, format: FORMAT, honesty: HONESTY }, null, 1) }] }),
  );

  s.registerTool(
    "list_pools",
    {
      title: "List pools",
      description: "Every Uniswap v4 pool Alucard runs on this chain: its price now (quote per base), whether that price is near Chainlink's (the contracts act only then), the pools it can move into, and the histories a replay can use.",
      annotations: READ,
    },
    async () => reply(await pools()),
  );

  s.registerTool(
    "check_strategy",
    {
      title: "Check a strategy",
      description: "Whether the contract would accept a strategy, every problem by field, the builder's advice, the strategy in plain English, and who runs it (the hook inside swaps, or keepers). Instant; replays nothing.",
      inputSchema: { pool, strategy, range, settings, depositUsd: z.number().positive().optional().describe("the deposit's value in USD, if known (decides hook or keepers)") },
      annotations: READ,
    },
    async (args) => reply(await check(bodyOf(args))),
  );

  s.registerTool(
    "replay_strategy",
    {
      title: "Replay a strategy on history",
      description:
        "Replay a strategy on real swaps (recorded Ethereum mainnet Uniswap v3, 2026-04-05 to 2026-10-03) or the pool's Chainlink prices (last 180 days), next to the same position with no strategy and to holding. windows: true replays many overlapping periods and counts how often the strategy did better. Evidence about the past, not a forecast.",
      inputSchema: {
        pool,
        strategy,
        range,
        settings,
        history: z.string().optional().describe("a history id from the pool's histories in list_pools, or \"chainlink\""),
        days: z.number().optional().describe("1-180, default 30 (a single run)"),
        start: z.union([z.string(), z.number()]).optional().describe("an ISO date or unix seconds"),
        depositUsd: z.number().optional().describe("default 10000"),
        windows: z.union([z.boolean(), z.object({ windowDays: z.number().optional(), everyDays: z.number().optional() })]).optional().describe("true, or {windowDays, everyDays}; default 30-day windows every 7 days"),
        events: z.boolean().optional().describe("include every step the strategy ran"),
      },
      annotations: READ,
    },
    async (args) => reply(await replay(bodyOf(args))),
  );

  s.registerTool(
    "prepare_open_position",
    {
      title: "Prepare the transactions to open a position",
      description:
        "Unsigned transactions that open a position with this strategy from the owner's wallet: approvals still missing, then SharedPositions.join (the hook runs it) or ConditionalOrders.createOrder (keepers run it). Nothing is signed or sent; whoever sends them owns the position.",
      inputSchema: {
        pool,
        strategy,
        range,
        settings,
        owner: z.string().describe("the owner's wallet address, which will sign"),
        amount: z.object({ token: z.enum(["base", "quote"]), amount: z.number().positive() }).describe("how much of one token to put in; the other is worked out from the price"),
      },
      annotations: READ,
    },
    async (args) => reply(await prepare(bodyOf(args))),
  );

  return s;
}
