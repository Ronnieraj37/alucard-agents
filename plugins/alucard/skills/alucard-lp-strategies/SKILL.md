---
name: alucard-lp-strategies
description: Write, check, backtest and open automated strategies for Uniswap v4 liquidity positions with Alucard (stop-loss, take-profit, trailing stop, auto re-range, auto-compound, move to another pool and back, ladders), bring an existing Uniswap v3 or v4 position under one, set up or run a playbook (an agent switches a position between strategies the owner approved, inside limits a contract enforces), and read position alerts from Hedera. Use this whenever someone wants to protect, automate, rebalance, re-range, monitor or backtest a Uniswap / concentrated-liquidity LP position, asks what happened to their positions or wants alerts when prices fall, already holds a Uniswap position NFT and asks what to do when the price moves, has just planned or opened a position (for example with Uniswap's liquidity-planner) and needs it managed, wants an agent to manage liquidity within limits they set (a playbook), is the agent of a playbook vault, or mentions Alucard, even if they don't name the tool.
---

# Alucard LP strategies

Alucard runs a liquidity provider's own strategy on a Uniswap v4 position. A strategy is a set of rules ("when the
price leaves my range, withdraw and convert to USDC") that the contracts enforce on-chain: either the Alucard hook runs
it inside the swap that crosses the price, or any keeper runs it for a fee the owner sets. The money stays in Uniswap
v4 until the owner withdraws.

Your job is to help the owner turn what they want into a precise strategy, show them honest evidence of how it would
have behaved, and, only if they ask, hand them transactions to sign. The owner decides. Alucard deliberately does not
pick or rate strategies, so you don't either: present the evidence and the trade-offs, not a recommendation dressed
up as certainty.

## Connecting

Prefer the MCP tools if they are available (`get_strategy_format`, `list_pools`, `check_strategy`,
`replay_strategy`, `run_research`, `verify_research_report`, `prepare_open_position`, `prepare_migrate_position`,
`prepare_playbook`, `get_playbook`, `prepare_playbook_switch`, `get_alerts`). They are read-only: nothing signs or moves money. Installed as the `alucard` plugin, the MCP server is
`$ALUCARD_MCP_URL` (default `http://localhost:3000/api/mcp`).

Without MCP, use the HTTP API through `scripts/alucard.sh` (set `ALUCARD_URL`, default `http://localhost:3000`):

```bash
scripts/alucard.sh pools
scripts/alucard.sh check   request.json     # or pipe JSON on stdin: echo '{...}' | scripts/alucard.sh check
scripts/alucard.sh replay  request.json
scripts/alucard.sh research request.json   # {pool, candidates: [{name, strategy}], select?, purpose?}
scripts/alucard.sh prepare request.json
scripts/alucard.sh migrate request.json    # {position: {version: "v3"|"v4", tokenId}, strategy, pool?, range?}
scripts/alucard.sh playbook request.json   # {pool, strategies: [2-8], agent, owner, amount, cooldownMinutes?, maxSwitchesPerDay?}
scripts/alucard.sh vault 0x...              # read a playbook vault: its book, what is live, what the agent may do now
scripts/alucard.sh switch  request.json    # {vault, to}: the agent's unsigned switch, or why not now
scripts/alucard.sh format                   # the full strategy format with examples
```

Both return the same JSON. A refusal is `{ok: false, errors: [{path, message}]}`, where `path` names the exact field
to fix, so fix that field and call again rather than rewriting the whole strategy.

## Workflow

### 0. Where the owner is coming from

- **They have no position yet**: follow the workflow below, and open it with `prepare_open_position` at the end.
- **They already hold a Uniswap position** (a v3 or v4 position NFT, from app.uniswap.org, Uniswap's
  `liquidity-planner` skill, or anywhere else): ask for its NFT id and version, write and replay the strategy for
  its pool and its own range, and at the end use `prepare_migrate_position` (step 6b). Uniswap's liquidity-planner
  stops once the position is opened and leaves it unmanaged; this is the step after it.

### 1. Understand what the owner wants

Before writing anything, make sure you know:
- **Which pool**, and roughly how much. Call `list_pools`: prices are always *quote per 1 base* (`priceMeans`), so
  for LINK/WETH a price of 0.0055 means WETH per LINK. Note `nearChainlink`: when false, the contracts won't run
  any step at that pool's price until it is close to Chainlink's again.
- **What worries them or what they want to capture**: a crash, missing a rally, the range going stale, fees sitting
  idle. One sentence from the owner usually maps to one or two lanes.
- **How hands-off they want to be.** Repeating strategies (re-range, compound) run many times and pay the keeper
  fee each time.

If something important is missing (they say "protect me" but not from what), ask one short question instead of guessing.

### 2. Write two or three candidates

Start from the recipes in `references/recipes.md`. They are the app's own templates and each is known to be accepted
by the contract. Usually offer:
- the simplest strategy that does what they asked,
- a variant that trades something off (e.g. a confirmed or trailing stop instead of an immediate one),
- and keep "no strategy" as the baseline the replay always includes.

Read `references/format.md` when you need a condition or step not covered by a recipe.

### 3. Check each one

Call `check_strategy` until `contractAccepts` is true. Then read:
- `advice`: things the builder would warn a person about. Pass them on.
- `explain`: the strategy in plain English. Show this to the owner; it is what will actually run.
- `runsBy`: `hook` (a plain exit, done inside the swap, no keeper fee) or `keepers` (with the reason).

### 4. Replay on history

Call `replay_strategy` with `windows: true` first. A single period is one roll of the dice, so many overlapping
windows show how often a strategy did better and by how much. Then run one single period (for example the most
recent 30 or 60 days) if the owner wants a concrete story with events.

How to read the windows result:
- `beatNoStrategy` / `beatHold` out of `count`: how often it ended with more money than the same position with no
  strategy, or than simply holding the tokens.
- `medianVsNoStrategy`, `worstVsNoStrategy`, `bestVsNoStrategy`: dollars, on the replay deposit (default $10,000).
- `independentWindows`: windows overlap, so there are far fewer independent samples than `count`. With six or so,
  a 12-of-22 result is close to a coin flip. Say so.
- `stepRanIn`: in how many windows the strategy actually did anything. In the others it ended exactly like no
  strategy, which is why a stop-loss often shows a median of +0. Judge it by `whenItRanBeatNoStrategy` out of
  `stepRanIn`, and by the worst case. If it rarely ran, there is little evidence either way.

### 4b. Choosing between candidates: use a research run

Picking the best of several replays on the same history fits the past: the winner is partly the luckiest. When
you are choosing, send *all* candidates to `run_research` at once, with a selection rule
(`mostWindowsBeatNoStrategy` by default, `bestMedianVsNoStrategy`, or `bestWorstVsNoStrategy`) and the owner's
request as `purpose`. The server replays every candidate on training history (5 April to 31 July 2026), lets the rule
pick, and replays only the winner on held-out history (1 August to 3 October) that nobody looked at. It returns a
signed report listing every candidate, refused ones included.

- Put every variant you are seriously considering into one run. Don't run research again and again until the
  held-out number looks good: that turns the held-out history into training history, and the owner can't tell.
- Present the held-out result as the headline, the training result as context. They often disagree. A strategy
  that won on training and then lost on held-out history is a real and useful finding; say it plainly.
- Quote the report's `summary` lines, its `reportId`, and how many candidates were tried. The owner (or anyone) can
  check that a report wasn't edited with `verify_research_report`.

Outside a research run, don't tune parameters against the same history over and over (trying 3%, 4%, 5%... and
keeping the best). If you did try several variants, tell the owner how many.

### 5. Present

If you ran research, lead with its held-out result and summary. Otherwise use this shape, and keep the numbers exactly as the tool returned them:

```
## <pool>, <range>: <n> candidates

| Strategy | What it does | Runs by | Beat no strategy | Beat holding | Median vs no strategy | Worst |
|---|---|---|---|---|---|---|
| A: ... | <explain line> | hook / keepers | 12 of 22 | 10 of 22 | +$219 | −$555 |

What this means: <two or three plain sentences: the trade-off each one makes, and how much the history can and can't tell>
Caveats: <the ones that matter here: keeper fees, few independent windows, recorded mainnet data vs a testnet pool, Chainlink-path fees are a lower bound>
```

Things to get right:
- A stop-loss here returns the *range's tokens* (or converts them to one token if the strategy says so), not a
  fixed dollar amount. Describe it that way.
- Never say a strategy *will* earn, beat holding, or is safe. Say what it did on this history.
- If every candidate lost to no strategy, say that plainly. It is a useful answer.

### 6. Prepare transactions (only when the owner asks)

`prepare_open_position` needs `amount` (`{token: "base" | "quote", amount}`); `owner` (the address that will sign) is
optional. Without it you get a preview (the strategy in words, `deposit`, `exitCost`, `warnings`) and the link, and no
calls; with it, also the approvals still missing plus `join` or `createOrder`. Either way, give the owner
`review.markdown` and nothing else: one line, e.g.
`[Open this strategy in Alucard and sign · alucard-agents.vercel.app](…)`. Never paste calldata or the raw link into the
chat. Copy it exactly as returned, never retyped: it ends in a checksum, and a changed character makes the page refuse
it. Tell them to open it in their own browser, where their wallet is, not in a browser of yours. The link carries your
suggestion, never a wallet: the app shows the strategy, lets them replay it on real swaps and change the amount, and
builds the calls for the wallet they connect. The page decodes every call from its own data, says in words what it does,
flags anything unexpected (an unlimited approval, a contract it does not know), and sends the calls one by one from
the owner's wallet; the transactions travel in the URL's #fragment, which never reaches a server. Show the
owner what each transaction does, the `deposit` amounts (expected and at most), and the `warnings`. You never sign or
send them yourself, and you should not describe them as sent. A 409 on the `pool` field means the pool's price is away
from Chainlink's right now, so the hook takes no deposit; offer to wait or use a keeper-run strategy. A 409 on
`strategy` means a trailing condition reads a pool that is away from Chainlink's price (it starts from that price).

`exitCost` (also in 6b) is what the strategy's swaps would cost at the pool's depth today, quoted by Uniswap's v4
Quoter: for each step that converts or re-centres, the amount it would sell, what it returns, and `costPct` (the pool
fee plus price impact). Mention it when a step sells: on a thin pool a "convert to USDC" can cost more than the move
it protects against. It is today's depth, not the depth on the day the step runs.

### 6b. Bring an existing Uniswap position under the strategy (only when the owner asks)

`prepare_migrate_position` takes `position: {version: "v3" | "v4", tokenId}` and the strategy. It reads the
position from Uniswap's own contract (v4 PositionManager or v3 NonfungiblePositionManager), and returns, unsigned:
the call that closes it there (its tokens and all its fees go to the owner's wallet), any approvals, then `join` or
`createOrder` that reopens the same tokens in the Alucard pool with those two tokens, in the position's own range
unless you send `range`. Show the owner:
- `existing`: what the position holds now, and in which pool,
- `into`: the pool, who runs it, the range (and whether it was kept), what goes in, and `leftInWallet` (slippage
  plus 2% is held back so a price move between the calls cannot make the last one fail; fees come on top),
- `exitCost`, `warnings`, and that only the wallet holding the NFT can send the first call.

The first call carries a `gas` limit: tell the owner's wallet to use it. A 409 on `owner` means someone else holds
the position; a 404 means it does not exist or was already closed; a 409 on `position` with no matching pool means
Alucard has no pool for that pair (list_pools shows the pairs). Never describe the calls as sent.

### 7. A playbook: an agent switches between strategies the owner approved (only when the owner asks)

Some owners want a strategy that changes with the market (a wide exit while it is calm, a tight stop when it gets
rough) without writing a new one each time or handing over their keys. A playbook is that: the owner approves a book
of 2 to 8 exact strategies for one position, and names an agent (an address: you, a bot, a friend) that may only
switch the live strategy between them. The contract (`PlaybookVault`, one per playbook, owned by the owner alone)
enforces it:

- the agent can switch to a strategy of the book, and nothing else: it cannot write a rule, move or take tokens,
  change the expiry or the agent, or cancel;
- at most once per cooldown (at least 10 minutes) and a daily number of times (1 to 24), both set by the owner;
- never while the live strategy is acting (one of its sides is true, or its hold is counting): a stop that has
  triggered runs as approved, the agent cannot dodge it;
- the owner can switch at once, set any rule by hand (which takes the agent off), remove or replace the agent,
  collect payouts, and close and take everything out, at any time.

Setting one up: write and check each strategy of the book as in steps 2 to 4 (replay them over the same windows, so
the owner can compare them), then `prepare_playbook` with the book in order (the first one is live from the start),
`agent`, `owner`, `amount`, `cooldownMinutes` and `maxSwitchesPerDay`. Strategies must stay in the position's pool
(no `plan` that moves the money). Show the owner what `agent` says the agent may and may not do, each strategy's explanation and `exitCost`,
and give them `review.url`. Say plainly what a switch can do: it changes which of their approved rules is live, so it
can make a stop tighter or looser within the book; it restarts a trailing stop from the price at that moment.

Being the agent: `get_playbook` (or `alucard.sh vault`) says what is live, the book in words, and `agentNow`:
whether you may switch now, and if not why (cooling down until when, the day's switches used, the live strategy
acting). Decide with evidence (replays of the book's strategies on recent history, research runs), and switch only
when it changes something the owner would care about; record why for the owner. `prepare_playbook_switch` returns
the unsigned `switchTo`, already simulated from the agent's address, or the contract's reason it would fail. Sign it
with the agent's own key only (the repository's `frontend/scripts/playbook-agent.ts` does this from a terminal).
Never ask the owner for their key, and never present a switch as advice they must follow: they see every switch
(the `Switched` event, and the Pool page of the app) and can undo it.

### 8. Alerts: what happened to the owner's positions

Alucard's watcher publishes alerts (`price_drop`, `price_jump`, `out_of_range`, `back_in_range`, `step_near`, `step_ran`,
`waiting_on_guard`, `playbook_switched`, `claim_waiting`) to a public Hedera Consensus Service (HCS) topic. Contracts
already run stops and triggers on-chain; alerts inform the owner and never act on their own.

- **When to check:** call `get_alerts` (`GET /api/v1/alerts?owner=0x...&since=...`) whenever the owner asks "what
  happened", wants to know why a position moved, or asks about recent price drops.
- **How to explain:** state what happened in plain words, include the time and the HashScan link if helpful, and if the
  alert has an `action.url`, show it only as a one-line markdown link (e.g. `[Add a stop](...)`). Never present a
  suggested action as already done, and never act on it yourself.
- **Two ways to stay updated:**
  1. **Live (Claude Code):** run `OWNER=0x... npx tsx scripts/hedera-listen.ts` (from `frontend/`) under your Monitor
     tool. It streams the Hedera mirror node over gRPC and prints one JSON line per alert. When a line arrives, explain
     it in plain words and send a push notification to the owner's phone if the client supports it.
  2. **Scheduled (any agent):** run `get_alerts` on a schedule (e.g. every 15 minutes with `/loop 15m` or a scheduled
     task) and tell the owner what is new.

