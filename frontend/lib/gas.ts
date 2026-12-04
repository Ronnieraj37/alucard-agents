/**
 * Gas limit to send for an estimate made a moment before the transaction lands.
 *
 * Between the estimate and the block, a swap in one of our pools can take a longer path: the hook fills limit orders
 * the price has crossed (~120k each with the refund, see test/FillGas.t.sol) and withdraws shared positions. For each of those it wants
 * 250k gas left (SharedPositions.MIN_RUN_GAS) and refuses the swap otherwise, though it uses about 190k. A plain
 * multiplier is too small for cheap calls, so the room is a base of BASE gas, or 30% of the estimate when that is more.
 * Ethereum Sepolia charges far more for writing state: there three shared exits made a swap use 1.09M gas, and it
 * needed a 1.36M limit. Only the gas used is paid.
 */
export const BASE = 1_200_000n;

/** The most gas one transaction may ask for (EIP-7825): nodes refuse a transaction with a higher limit. */
export const TX_GAS_CAP = 16_777_216n;

export function withHeadroom(estimate: bigint): bigint {
  const pct = (estimate * 3n) / 10n;
  const limit = estimate + (pct > BASE ? pct : BASE);
  return limit > TX_GAS_CAP && estimate <= TX_GAS_CAP ? TX_GAS_CAP : limit;
}
