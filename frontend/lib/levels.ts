// Exit levels of a shared position (src/SharedPositions.sol), with no React: the server (agent API) uses them too.
import { type Pool, maxUsable, minUsable, tickAtPrice } from "./pools";

export const NO_LOWER = -8388608; // int24 min: that side is off
export const NO_UPPER = 8388607;

/** Exit prices (in the app's terms) as the contract's levels. A price is moved outward to the pool's tick spacing. */
export function levelsFor(pool: Pool, low: number | null, high: number | null): [number, number] {
  const s = pool.key.tickSpacing;
  // the app's low price is the pool's lower tick only if the base token is token0
  const [a, b] = pool.baseIs0 ? [low, high] : [high, low];
  const clamp = (t: number) => Math.min(maxUsable(s) - s, Math.max(minUsable(s) + s, t));
  return [
    a === null ? NO_LOWER : clamp(Math.floor(tickAtPrice(pool, a) / s + 1e-6) * s),
    b === null ? NO_UPPER : clamp(Math.ceil(tickAtPrice(pool, b) / s - 1e-6) * s),
  ];
}
