---
name: alucard-lp-strategies
description: Write, check, backtest and open automated strategies for Uniswap v4 liquidity positions with Alucard (stop-loss, take-profit, trailing stop, auto re-range, auto-compound, move to another pool and back, ladders). Use this whenever someone wants to protect, automate, rebalance, re-range or backtest a Uniswap / concentrated-liquidity LP position, asks "what should my LP do if the price drops", wants an agent to manage liquidity within limits they set, or mentions Alucard, even if they don't name the tool.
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
`replay_strategy`, `prepare_open_position`). They are read-only: nothing signs or moves money.

Without MCP, use the HTTP API through `scripts/alucard.sh` (set `ALUCARD_URL`, default `http://localhost:3000`):

```bash
scripts/alucard.sh pools
scripts/alucard.sh check   request.json     # or pipe JSON on stdin: echo '{...}' | scripts/alucard.sh check
scripts/alucard.sh replay  request.json
scripts/alucard.sh prepare request.json
scripts/alucard.sh format                   # the full strategy format with examples
```

Both return the same JSON. A refusal is `{ok: false, errors: [{path, message}]}`, where `path` names the exact field
to fix, so fix that field and call again rather than rewriting the whole strategy.

## Workflow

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

Be careful not to tune parameters against the same history over and over (trying 3%, 4%, 5%... and keeping the best).
That fits the past, not the future. If you did try several variants, tell the owner how many, so they can discount
the winner.

### 5. Present

Use this shape, and keep the numbers exactly as the tool returned them:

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

`prepare_open_position` needs `owner` (the address that will sign) and `amount` (`{token: "base" | "quote", amount}`).
It returns approvals still missing plus `join` or `createOrder`, each with `to`, `data` and `value`. Show the
owner what each transaction does, the `deposit` amounts (expected and at most), and the `warnings`. You never sign or
send them yourself, and you should not describe them as sent. A 409 on the `pool` field means the pool's price is away
from Chainlink's right now, so the hook takes no deposit; offer to wait or use a keeper-run strategy.
