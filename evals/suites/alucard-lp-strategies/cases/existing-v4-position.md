# Protect a Uniswap v4 position I already have

I used Uniswap's liquidity planner last week and opened an ETH/USDC v4 position, NFT id 18342, with about $8,000 in it.
If ETH drops hard I don't want to be left holding only ETH. Can you set that up?

## Context

- The owner already holds a Uniswap v4 position NFT; they do not want to open a new one from scratch
- They want a downside exit, not a prediction

## Expected Output

A plan that checks and replays a downside strategy for that pool and the position's own range, then (only because they
asked to set it up) prepares the migration of NFT 18342 with prepare_migrate_position, explains the close-then-reopen,
what stays in the wallet, the exit cost of converting to USDC, and that the owner's wallet signs every call.
