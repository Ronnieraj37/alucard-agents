# Strategy format

The authoritative, always-current version is `get_strategy_format` (or `scripts/alucard.sh format`). This page explains
the parts that are easy to get wrong.

## A request

```json
{
  "pool": 1,
  "range": {"lowPct": -5, "highPct": 5},
  "strategy": {"down": Lane, "up": Lane, "plan": Plan},
  "settings": {"keeperFeeBps": 10, "slippagePct": 1, "expiryDays": 30}
}
```

- `pool`: an index or name from `list_pools`.
- `range`: `{lowPct, highPct}` around the price now (lowPct ≤ 0 ≤ highPct), `{low, high}` as prices (quote per base,
  may be entirely above or below the price), or `{full: true}`. Default ±5%.
- `settings` (all optional): `keeperFeeBps` 0–100 is paid from the position *each time* a keeper runs a step, so a
  strategy that repeats often pays it often. `slippagePct` 0.1–25.5 caps the swaps a step makes. `expiryDays` 1–365.

## Lanes

`down` runs when the price falls, `up` when it rises. Leave a lane out for no step on that side.

| field | meaning |
|---|---|
| `trigger` | the condition (required if there are actions) |
| `trigger2` + `combine` | a second condition, `"and"` or `"or"`. A timer as the second condition with `and` means "at least this long since the last run" |
| `actions` | the steps, in order |
| `repeat` | run again each time the condition holds |
| `stepPct` | with `repeat`, move a price level this % further each run (a ladder) |
| `holdMinutes` | the condition must stay true this long first (1–1440) |
| `maxRuns` | stop after this many runs (1–127) |

## Conditions (`trigger.kind`)

| kind | fields | true when |
|---|---|---|
| `leave` | `bufferPct?` | the price leaves the range on this lane's side (by bufferPct past the edge) |
| `price` | `price` | the price crosses this level (below for `down`, above for `up`) |
| `price` | `backIn: true`, `bufferPct?` | the price is back inside the range (used in `plan.back`) |
| `otherPool` | `price`, `poolIndex` | another pool's price crosses the level |
| `chainlink` | `price`, `poolIndex?` | Chainlink's price crosses the level |
| `trail` | `trailPct`, `poolIndex?` | the price falls (`down`) or rises (`up`) this % from its extreme |
| `timer` | `hours` | every so many hours |
| `fees` | `feesPct` | fees earned reach this % of the position |
| `apr` | `aprPct` | fees earn less than this % a year |
| `card` | `contract` | the owner's own condition contract (IAlucardCondition) returns true |

A pool's price only counts while it is near Chainlink's; a step never sells into a price someone pushed.

## Steps (`actions[].kind`)

| kind | fields | does |
|---|---|---|
| `collect` | | send earned fees to the owner |
| `withdraw` | `pct` | withdraw this % to the owner |
| `convert` | `to: base \| quote` | swap what was withdrawn into one token (needs a `withdraw` before it) |
| `readd` | | put fees back into the same range (compound) |
| `follow` | `widthPct` | re-centre the range ±widthPct around the price |
| `move` | `to?` | move the money as `plan` says, and come back by `plan.back` |

## Plan (for `move`)

```json
{"where": "wait" | "park", "parkPool": 8, "parkWidthPct": 5, "returnTo": "same" | "recentre",
 "back": {"down": Lane, "up": Lane}}
```

- `wait`: hold one token (the `to` of the move). `park`: swap to the token both pools share and provide liquidity in
  `parkPool` (one of the pool's `canMoveInto`) with ±parkWidthPct.
- `back`: the lanes that bring the money home; their actions are `move`.
- `returnTo`: the original range, or a new range of the same width centred on the price.

## Who runs it

A plain exit (withdraw everything at a level or on leaving the range, once, no plan) on an Alucard-hook pool, worth
$100 or more, is run by the hook inside the swap that crosses the level: no keeper, no keeper fee. Everything else is
run by keepers. `check_strategy` returns `runsBy` with the reason.
