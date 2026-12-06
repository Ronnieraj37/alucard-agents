// How to connect an AI agent to Alucard: shared by the /agents page and /agents.md (built during ETHGlobal Agentic Markets).

export const PUBLIC_URL = "https://alucard-agents.vercel.app";

export type SetupStep = { id: string; name: string; where: string; steps: string[]; copy: string; lang: "text" | "bash" | "json" };

export function setupSteps(base = PUBLIC_URL): SetupStep[] {
  const mcp = `${base}/api/mcp`;
  return [
    {
      id: "claude",
      name: "Claude (claude.ai and Claude Desktop)",
      where: "Settings → Connectors → Add custom connector",
      steps: ["Name it Alucard and paste this URL.", "In a chat, turn on the Alucard connector from the tools menu.", "Replays and research show up as charts in the chat."],
      copy: mcp,
      lang: "text",
    },
    {
      id: "claude-code",
      name: "Claude Code",
      where: "In your terminal",
      steps: ["Adds the MCP server for every project. Then ask Claude about your Uniswap position."],
      copy: `claude mcp add --transport http --scope user alucard ${mcp}`,
      lang: "bash",
    },
    {
      id: "claude-code-plugin",
      name: "Claude Code plugin (tools + skill)",
      where: "Inside Claude Code",
      steps: ["Installs the MCP server and the skill that teaches Claude how to research honestly. Run both lines."],
      copy: "/plugin marketplace add Ronnieraj37/alucard-agents\n/plugin install alucard@alucard",
      lang: "text",
    },
    {
      id: "chatgpt",
      name: "ChatGPT",
      where: "Settings → Apps & Connectors → Advanced → Developer mode, then Create",
      steps: ["Name it Alucard, paste this URL, no authentication.", "Pick it from the + menu in a chat."],
      copy: mcp,
      lang: "text",
    },
    {
      id: "cursor",
      name: "Cursor",
      where: "~/.cursor/mcp.json (or Settings → MCP → Add)",
      steps: ["Add this to the file, then reload Cursor."],
      copy: JSON.stringify({ mcpServers: { alucard: { url: mcp } } }, null, 2),
      lang: "json",
    },
    {
      id: "vscode",
      name: "VS Code (Copilot agent mode)",
      where: ".vscode/mcp.json in your project",
      steps: ["Add this file, then start the server from the file or the MCP view."],
      copy: JSON.stringify({ servers: { alucard: { type: "http", url: mcp } } }, null, 2),
      lang: "json",
    },
    {
      id: "any",
      name: "Any other AI",
      where: "Paste this message into the chat",
      steps: ["For an agent that can read web pages but has no MCP: the guide lists every endpoint and the rules."],
      copy: `Read ${base}/agents.md and follow it. Help me protect and automate my Uniswap v4 liquidity position with Alucard: research strategies on real history, show me the evidence, and give me the one-line link to review and sign. Never sign anything yourself.`,
      lang: "text",
    },
  ];
}

export const TRY = [
  "Protect my ETH/USDC liquidity if ETH drops. 500 USDC. Compare a few strategies over many windows and show me the evidence.",
  "Replay a stop that converts to USDC when WETH leaves my range, over many windows, and show the chart.",
  "I hold Uniswap v3 position #1234. What would a trailing stop have done on it? Bring it under one if I agree.",
  "Any Alucard alerts for 0xYourWallet?",
];

/** The plain-text guide at /agents.md: what an agent needs to use Alucard without MCP or a skill. */
export function agentsMarkdown(base = PUBLIC_URL): string {
  const S = setupSteps(base);
  const block = (s: SetupStep) => "```" + (s.lang === "text" ? "" : s.lang) + "\n" + s.copy + "\n```";
  return `# Alucard for AI agents

Alucard is conditional orders and automation for Uniswap v4 liquidity: "if this happens, do that" for an LP position
(stop-loss, take-profit, trailing stop, re-range, compound, move into another pool and come back, or the owner's own
condition contract), enforced on-chain by a Uniswap v4 hook and keepers, with Chainlink guarding every price.

You, the agent, research and propose. The owner signs. The contracts enforce every limit. Nothing here signs or holds
money, and you must never sign or send a transaction for the owner.

Live on Ethereum Sepolia and Unichain Sepolia. App: ${base}

## Connect

MCP server (Streamable HTTP, no key): \`${base}/api/mcp\`

${S.map((s) => `### ${s.name}\n\n${s.where}. ${s.steps.join(" ")}\n\n${block(s)}`).join("\n\n")}

## Without MCP: the HTTP API

Same operations, same JSON. \`GET ${base}/api/v1\` lists every endpoint with its body.

| Method | Path | Does |
|---|---|---|
| GET | /api/v1/pools | pools, their price now, and which histories a replay can use |
| POST | /api/v1/strategies/check | whether the contract accepts a strategy; every problem names its field |
| POST | /api/v1/strategies/replay | replay on real mainnet swaps next to no strategy and holding; \`windows: true\` for many periods |
| POST | /api/v1/research | pick among candidates on training history, score the pick on held-out history; signed report |
| POST | /api/v1/positions/prepare | the suggestion as a one-line link the owner opens to review and sign |
| POST | /api/v1/positions/migrate | bring an existing Uniswap v3/v4 position under a strategy |
| POST | /api/v1/playbooks/prepare | a vault with 2-8 approved strategies an agent may switch between |
| GET | /api/v1/alerts?owner=0x... | alerts for an owner, from a public Hedera Consensus Service topic |

Read the strategy format first: \`GET ${base}/api/v1\` (field \`format\`), or the MCP tool \`get_strategy_format\`.

## How to work

1. \`list_pools\`, then write a strategy and \`check_strategy\` until \`contractAccepts\` is true.
2. \`replay_strategy\` with \`windows: true\`: compare with no strategy and holding over many periods.
3. Choosing between strategies? \`run_research\`: the held-out score is the honest one. Say how many you tried.
4. If the owner wants it, \`prepare_open_position\` (or \`prepare_migrate_position\`). Show the owner only
   \`review.markdown\`, the one-line link, copied exactly: it ends in a checksum, and a changed character is refused.
   The owner opens it in their own browser, where their wallet is.
5. \`get_alerts\` when the owner asks what happened.

## Rules

- A replay is evidence about the past, not a forecast. Never say a strategy will earn or beat holding.
- Never ask the owner for a private key or seed phrase, and never sign for them.
- Never present a transaction as sent. Never retype or shorten a link the tools return.

## Try asking

${TRY.map((t) => `- "${t}"`).join("\n")}
`;
}
