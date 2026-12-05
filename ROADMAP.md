# Roadmap

Done: strategies of the LP's own (conditions, steps, repeats, holds), moves into another pool and back, fee and fee-rate
conditions, trailing stops, run limits, a Chainlink price guard (prices count only near Chainlink; a Chainlink price
condition; swaps anchored to Chainlink, a step waits rather than sell into a push; a tighter band for stablecoin pairs; every admin change behind
a 2-day wait; an optional L2 sequencer check), every contract under 24 KB, the backtest on real mainnet swaps of the same
pair (its steps fire at the same swaps as the contract, and, on the strategies that test covers, the money matches within 0.1%), the AI assistant in the
builder, your own condition (paste any contract that answers true or false), deployments on Ethereum Sepolia and
Unichain Sepolia, and alerts on Hedera Consensus Service (streamed to agents via MCP or gRPC).

Next, all about more options for LPs (Alucard runs the strategies people bring; it does not choose them):

- **Audit and mainnet:** an external audit, then Unichain and Ethereum mainnet.
- **A card gallery:** published strategies and condition contracts, with their backtests across rising, falling and sideways
  markets, and attestations from reviewers (in the spirit of ERC-7484) shown next to each card.
- **Bring an existing position:** adopt a Uniswap v4 NFT position (or migrate a v3 one) instead of creating a new one.
- **Private execution:** send keeper transactions through a private mempool, so nobody can trade just around them.
- **Backtest the price guard:** replay mainnet Chainlink rounds too, so steps the band would have delayed show as delayed;
  count fees in the pool a move goes into.
- **Moves between pools with no token in common:** two swaps on the way (e.g. WBTC/WETH into USDC/USDT).
- **Moves into lending:** hold the token in an ERC-4626 vault while moved, not only in a pool or the PoolManager.
- **More conditions:** volatility, pool volume or liquidity, another pool's fee rate ("move to whichever pool pays more").
- **More alert channels:** Telegram or email (Hedera HCS, read by agents through MCP or the listener, is live).

Next for playbooks (an agent switches a position between strategies the owner approved; built at ETHGlobal Agentic
Markets, deployed on both testnets):

- **Signed switches:** the agent signs why it switches (EIP-712: the vault, the strategy, the reason, the evidence it
  used, such as a research report's hash), and the vault keeps the hash with the switch, so the owner can hold every
  switch to its stated reason.
- **Switch receipts:** after each switch, replay the strategy it replaced over the same days, and show the owner what
  the switch gained or cost. Over time that is the agent's record, measured, not claimed.
- **Notice with veto:** an owner can ask that switches take effect only after a notice period (say an hour), during
  which they can veto it from the app or a notification; for owners who want the last word on every change.
