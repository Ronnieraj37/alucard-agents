// The agent API as an MCP server: the same operations as /api/v1 (lib/agent/handlers.ts), as tools an agent can call
// without writing HTTP. Stateless: every request gets a fresh server, so it runs on serverless functions.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { FORMAT, HONESTY, type Result, WHAT, alerts, check, migrate, playbookRead, playbookSwitch, pools, prepareFor, replay, research, verify, withReview } from "./handlers";
import { SELECT_RULES } from "./research";
import { CHART_HTML, CHART_MIME, CHART_URI } from "./mcpChart";

const INSTRUCTIONS = `${WHAT}

How to use it: call get_strategy_format once, then list_pools to see pools and their prices. Write a strategy and call
check_strategy until contractAccepts is true (every problem names its field). Then replay_strategy, with windows: true
to see many periods rather than one. To choose between several strategies, use run_research: it picks on training
history and scores the choice on held-out history, which keeps you from fitting the past. If the owner wants it, prepare_open_position returns a link that opens your
suggestion in the app (leave owner out if you do not know their wallet; with it you also get the unsigned calls). Never
present anything as sent. If the owner already has a Uniswap position (a v3 or v4 position NFT),
prepare_migrate_position closes it on Uniswap's contract and reopens the same tokens with the strategy, keeping its
range unless you send one. All of them return review.markdown: show the owner that one line and nothing else (no
calldata, no raw link), copied exactly, never retyped (it ends in a checksum). They open it in their own browser, where
their wallet is, not in yours: the app shows the strategy and its replay, and builds the calls for the wallet they connect. Both report exitCost: what the strategy's swaps would cost at the pool's depth today.

To act for the owner over time without holding their money, use a playbook: prepare_playbook opens the position in the
owner's own vault with 2 to 8 strategies the owner approves (research them first), and names you as the agent. You may
then only switch between those strategies: get_playbook says whether you may switch now and why not, and
prepare_playbook_switch gives the switchTo call to sign with your own key. You can never write a strategy, move tokens,
or switch while the live strategy is acting (a stop that triggered runs as approved). Say why you switch.

To stay updated on what happened to an owner's positions, call get_alerts (from Alucard's public alert feed on Hedera): call it when the owner asks "what happened", or run it on a schedule. Each alert has at most one suggested action link (action.url): present it only as a one-line markdown link like review.markdown (never act on it yourself).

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
/** Hosts that support MCP Apps show the result as a chart (lib/agent/mcpChart.ts); others read the JSON. */
const CHART = { ui: { resourceUri: CHART_URI }, "openai/outputTemplate": CHART_URI } as const;

export function makeServer(origin = "http://localhost:3000") {
  const s = new McpServer({ name: "alucard", version: "1.0.0" }, { instructions: INSTRUCTIONS });

  s.registerResource(
    "replay-chart",
    CHART_URI,
    { title: "Replay chart", description: "Charts a replay_strategy or run_research result in the chat", mimeType: CHART_MIME },
    async (uri) => ({ contents: [{ uri: uri.href, mimeType: CHART_MIME, text: CHART_HTML, _meta: { ui: { prefersBorder: false } } }] }),
  );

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
      _meta: CHART,
      annotations: READ,
    },
    async (args) => reply(await replay(bodyOf(args))),
  );

  s.registerTool(
    "run_research",
    {
      title: "Research: pick a strategy on history, score it on unseen history",
      description:
        "Send every candidate strategy you are considering (1-12) and a selection rule. Each is replayed on training history (2026-04-05 to 2026-07-31) only; the rule picks one; only that one is replayed on held-out history (2026-08-01 to 2026-10-03) it never saw, next to no strategy and holding. Returns a signed report of every trial. Use this instead of tuning with replay_strategy when you are choosing between strategies: the held-out score is the honest one. Show the owner the report's summary, including how many candidates were tried.",
      inputSchema: {
        pool,
        candidates: z.array(z.object({ name: z.string(), strategy, range })).min(1).max(12).describe("every strategy you are considering, in your order of preference (ties go to the earlier one)"),
        select: z.enum(Object.keys(SELECT_RULES) as [keyof typeof SELECT_RULES]).optional().describe(Object.entries(SELECT_RULES).map(([k, v]) => `${k}: ${v}`).join("; ") + ". Default mostWindowsBeatNoStrategy."),
        range: range.describe("the range for candidates that give none (default -5/+5%)"),
        settings,
        history: z.string().optional().describe("a recorded history id from list_pools (not chainlink)"),
        depositUsd: z.number().int().optional().describe("default 10000"),
        windowDays: z.number().int().optional().describe("7-45, default 21"),
        everyDays: z.number().int().optional().describe("1-30, default 7"),
        purpose: z.string().optional().describe("what the owner asked for, recorded in the report"),
      },
      _meta: CHART,
      annotations: READ,
    },
    async (args) => reply(await research(bodyOf(args))),
  );

  s.registerTool(
    "verify_research_report",
    {
      title: "Verify a research report",
      description: "Whether a research report is exactly as this server signed it (nothing edited).",
      inputSchema: { report: z.record(z.string(), z.unknown()), signature: z.string() },
      annotations: { readOnlyHint: true },
    },
    async (args) => reply(verify(bodyOf(args))),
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
        owner: z.string().optional().describe("the owner's wallet, if you know it. Leave out to get only the link: the page builds the calls for the wallet the owner connects"),
        amount: z.object({ token: z.enum(["base", "quote"]), amount: z.number().positive() }).describe("how much of one token to put in; the other is worked out from the price"),
      },
      annotations: READ,
    },
    async (args) => reply(await prepareFor("open", bodyOf(args), origin)),
  );

  s.registerTool(
    "prepare_migrate_position",
    {
      title: "Bring an existing Uniswap position under a strategy",
      description:
        "For an owner who already holds a Uniswap position NFT (v4 PositionManager or v3 NonfungiblePositionManager): unsigned calls that close it on Uniswap's contract (its tokens and fees go to the owner) and reopen the same tokens in an Alucard pool with this strategy, in its own range unless range is given. Only the wallet holding the NFT can send them. Nothing is signed or sent.",
      inputSchema: {
        position: z.object({ version: z.enum(["v3", "v4"]), tokenId: z.union([z.number().int().positive(), z.string()]) }).describe("the Uniswap position: v3 or v4, and its NFT id"),
        strategy,
        pool: pool.optional().describe("the Alucard pool to move into (default: the position's own pool, else one with the same two tokens)"),
        range: z.record(z.string(), z.unknown()).optional().describe("leave out to keep the position's own range; else {lowPct, highPct}, {low, high} or {full: true}"),
        settings,
        owner: z.string().optional().describe("the wallet you expect holds the position; refused if it does not"),
      },
      annotations: READ,
    },
    async (args) => {
      const x = bodyOf(args);
      return reply(await withReview(await migrate(x), origin, "migrate", x));
    },
  );

  s.registerTool(
    "prepare_playbook",
    {
      title: "Prepare a playbook: a position with approved strategies an agent may switch between",
      description:
        "Unsigned calls for the owner: approve PlaybookFactory for exactly what the position takes, then PlaybookFactory.create, which makes the owner's own vault and opens the position with strategies[0]. The agent named may later only switch the position between the strategies in the book, after a cooldown, within a daily limit, and never while the live strategy is acting. Every strategy is checked here as check_strategy would, for this pool and range. Nothing is signed or sent.",
      inputSchema: {
        pool,
        strategies: z.array(z.record(z.string(), z.unknown())).min(2).max(8).describe("2 to 8 strategies in the strategy format, one leg each (no plan); the first is live when the position opens"),
        agent: z.string().describe("the address the agent signs its switches with"),
        owner: z.string().optional().describe("the wallet that signs and owns the vault, if you know it. Leave out to get only the link: the page builds the calls for the wallet the owner connects"),
        amount: z.object({ token: z.enum(["base", "quote"]), amount: z.number().positive() }).describe("how much to put in, in base or quote tokens"),
        range,
        settings,
        cooldownMinutes: z.number().int().optional().describe("minutes between the agent's switches, at least 10 (default 60)"),
        maxSwitchesPerDay: z.number().int().optional().describe("switches the agent may make per UTC day, 1 to 24 (default 6)"),
      },
      annotations: READ,
    },
    async (args) => reply(await prepareFor("playbook", bodyOf(args), origin)),
  );

  s.registerTool(
    "get_playbook",
    {
      title: "Read a playbook vault",
      description:
        "A playbook vault made by Alucard's PlaybookFactory: its strategies in words, which is live, whether its agent may switch now (and every reason it may not: cooldown, daily limit, the live strategy acting, no agent, closed or expired), the position's tokens, and payouts waiting in the vault for the owner.",
      inputSchema: { vault: z.string().describe("the vault's address (VaultCreated event of the create transaction)") },
      annotations: READ,
    },
    async (args) => reply(await playbookRead(bodyOf(args))),
  );

  s.registerTool(
    "prepare_playbook_switch",
    {
      title: "Prepare the agent's switch to another strategy of the book",
      description:
        "The agent's own unsigned call PlaybookVault.switchTo(to), refused with the reason if the vault would refuse it now, and simulated from the agent's address. Sign it with the agent's key; the owner is not asked. Nothing is signed or sent here.",
      inputSchema: {
        vault: z.string().describe("the playbook vault"),
        to: z.number().int().min(0).max(7).describe("the index of the strategy in the vault's book"),
      },
      annotations: READ,
    },
    async (args) => reply(await playbookSwitch(bodyOf(args))),
  );

  s.registerTool(
    "get_alerts",
    {
      title: "Read alerts for an owner",
      description:
        "What happened to an owner's positions since a time, from Alucard's public alert feed on Hedera Consensus Service (price drops, range exits, executed steps, playbook switches, waiting claims). Each alert has a suggested action link at most. Read-only.",
      inputSchema: {
        owner: z.string().optional().describe("the owner's wallet address (0x...)"),
        since: z.union([z.number(), z.string()]).optional().describe("unix seconds or an ISO date"),
        limit: z.number().int().min(1).max(100).optional().describe("maximum alerts to return (1-100, default 50)"),
      },
      annotations: READ,
    },
    async (args) => reply(await alerts(bodyOf(args))),
  );

  return s;
}
