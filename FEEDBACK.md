# Feedback for the Uniswap Foundation

Our experience building Alucard on the Uniswap stack: first at the Uniswap Hook Incubator (UHI11), then extended for AI
agents at ETHGlobal Agentic Markets (Continuity track). Required for the Uniswap prize, and linked from the
[Uniswap Developer Feedback Form](https://developers.uniswap.org/hackathon-feedback).

<!-- Drafted from the build's own notes and code. Read it, change anything that is not how you saw it, then delete this line. -->

## What we used

- **Uniswap v4 core:** `PoolManager`, a hook with `afterInitialize`, `beforeSwap` and `afterSwap`
  ([`src/RuleHook.sol`](src/RuleHook.sol)), ERC-6909 claims to hold what a shared exit withdraws
  ([`src/SharedPositions.sol`](src/SharedPositions.sol)), and position salts.
- **Uniswap v4 periphery:** `PositionManager` (closing a position with `BURN_POSITION` + `TAKE_PAIR`), and the
  `V4Quoter` (`quoteExactInputSingle`) to price what a strategy's exit swaps would cost at the pool's depth today
  ([`frontend/lib/agent/uniswap.ts`](frontend/lib/agent/uniswap.ts)).
- **Uniswap v3:** `NonfungiblePositionManager` (`decreaseLiquidity` + `collect` + `burn`) to bring a v3 position into v4.
- **uniswap-ai:** our Claude Code plugin (skill and MCP server) follows the layout of the
  [`uniswap-ai`](https://github.com/Uniswap/uniswap-ai) marketplace, and the skill picks up where its
  `liquidity-planner` stops: after the position is open.

## What worked well

- **Hooks inside the swap are the right place for exits.** `afterSwap` lets one ordinary swap withdraw a whole group
  of LPs who chose the same level, so an exit costs the same for 1 LP or 500. Nobody has to run a bot for it.
- **ERC-6909 claims keep the swap cheap and safe.** The hook mints claims for a group's proceeds instead of transferring
  to each LP, so no LP's or token's code runs inside someone else's swap and the cost is per group, not per LP.
- **The Quoter is exactly what an agent needs before it proposes anything.** Each strategy comes with the real cost of
  its exit swaps in that pool today, so an agent can say "this exit would cost about 0.29%" instead of guessing.
- **`PositionManager`'s action bytes are easy to check.** Our review page decodes a close as `0x0311`
  (`BURN_POSITION`, `TAKE_PAIR`) and refuses anything else, so an owner signs only what was explained.
- **The `uniswap-ai` repository was a clear model** for packaging a skill, an MCP server and evals.

## What was hard, or broke

- **A hook cannot tell who the user is.** It sees the router as the sender. We refund the gas of a swap that runs
  exits to `tx.origin`, which is wrong for relayers, smart wallets and aggregators. A standard way for routers to pass
  the originating user (a `hookData` convention, say) would help every hook that pays or credits someone.
- **Testnet pools have no arbitrageurs.** Prices on our Sepolia and Unichain Sepolia pools drift away from the market,
  and our strategies (rightly) refuse to act on a price far from Chainlink's. We had to write and run our own
  arbitrage bot ([`frontend/scripts/arb.ts`](frontend/scripts/arb.ts)) to keep them usable.
- **Deploying to Ethereum Sepolia after its gas repricing.** New code and new accounts cost far more there now, and the
  per-transaction gas cap (16,777,216) stopped our factory from deploying a vault per owner. We moved to EIP-1167 clones
  (45 bytes each). Forge's local gas estimate was also wrong on Sepolia; `--skip-simulation` let the node estimate.
  Not Uniswap's doing, but a note in the v4 deployment docs would save the next team the same afternoon.
- **v3 and v4 positions close in completely different ways** (a multicall of three calls versus action bytes), so
  bringing both into v4 took two code paths and two sets of checks.
- **Deadlines on a local fork.** After our tests moved the fork's clock forward, `PositionManager` calls built with a
  deadline from the real clock failed as `DeadlinePassed` / "Transaction too old". Easy once understood, confusing at first.

## Gaps in the docs

- A table of `PositionManager` action codes with the parameters each expects, with a worked close-and-collect example.
- How to quote a swap in a pool that has a hook (what `hookData` to pass, and what the Quoter does with it).
- Hook patterns for paying or refunding the right party when the swap comes through a router.

## What we wish existed

- **A convention for the originating user in hooks**, as above.
- **A testnet market-maker:** a Uniswap-run arbitrage keeper for the official test tokens, so testnet pools track Chainlink.
- **A read-only Uniswap MCP server for positions:** list an owner's v3 and v4 positions with their ranges, fees and
  tokens. We wrote our own reader to let an agent bring an existing position under a strategy; many agent projects will
  need the same thing.
- **Clear-signing descriptors (ERC-7730) for `PositionManager` and v4 hooks**, so hardware wallets show what a call does.
