# Recipes

These are the Alucard app's own strategy templates (`frontend/lib/rules.ts`, `TEMPLATES`), written as API JSON. Each
goes in the request's `strategy` field. Change the numbers to what the owner wants; `check_strategy` tells you if a
change breaks something.

`P` means the pool's price now from `list_pools` (quote per base). For price levels, put them outside the range: a
level inside the range fires at once.

## Contents
- Exits: exit when out of range, take profit, stop loss, confirmed stop loss, trailing stop, exit both ways, leave when fees dry up
- Keep earning: auto re-range, auto-compound, compound when fees add up, take profit in steps
- Move and come back: move to another pool while out of range, hold a token and come back on a turn

## Exits

**Exit when out of range** (either way; a plain exit, so the hook runs it inside the swap, no keeper fee)
```json
{"down": {"trigger": {"kind": "leave"}, "actions": [{"kind": "withdraw", "pct": 100}]},
 "up":   {"trigger": {"kind": "leave"}, "actions": [{"kind": "withdraw", "pct": 100}]}}
```

**Take profit** (withdraw when the price rises out of range)
```json
{"up": {"trigger": {"kind": "leave"}, "actions": [{"kind": "withdraw", "pct": 100}]}}
```

**Stop loss** (exit to the quote token, e.g. USDC, if the price falls out of range)
```json
{"down": {"trigger": {"kind": "leave"}, "actions": [{"kind": "withdraw", "pct": 100}, {"kind": "convert", "to": "quote"}]}}
```

**Confirmed stop loss** (only if the price stays below the range for 30 minutes in a row; fewer exits on wicks)
```json
{"down": {"trigger": {"kind": "leave"}, "actions": [{"kind": "withdraw", "pct": 100}, {"kind": "convert", "to": "quote"}], "holdMinutes": 30}}
```

**Trailing stop** (exit to the quote token if the price falls 5% from its high)
```json
{"down": {"trigger": {"kind": "trail", "trailPct": 5}, "actions": [{"kind": "withdraw", "pct": 100}, {"kind": "convert", "to": "quote"}]}}
```

**Exit both ways at chosen prices** (stop loss below, take profit above; use levels about 10% from `P`, outside the range)
```json
{"down": {"trigger": {"kind": "price", "price": 0.9}, "actions": [{"kind": "withdraw", "pct": 100}, {"kind": "convert", "to": "quote"}]},
 "up":   {"trigger": {"kind": "price", "price": 1.1}, "actions": [{"kind": "withdraw", "pct": 100}]}}
```
(replace 0.9 and 1.1 with `0.9 × P` and `1.1 × P`)

**Leave when fees dry up** (withdraw if the position earns less than 5% a year). Either lane works. This condition
is a reason to leave, so its steps must withdraw everything (or move the money): a partial withdraw is refused.
```json
{"down": {"trigger": {"kind": "apr", "aprPct": 5}, "actions": [{"kind": "withdraw", "pct": 100}]}}
```

## Keep earning

**Auto re-range** (re-centre ±5% around the price whenever it leaves, by 1%; repeats, paying the keeper fee each time)
```json
{"down": {"trigger": {"kind": "leave", "bufferPct": 1}, "actions": [{"kind": "follow", "widthPct": 5}], "repeat": true},
 "up":   {"trigger": {"kind": "leave", "bufferPct": 1}, "actions": [{"kind": "follow", "widthPct": 5}], "repeat": true}}
```
Add `"maxRuns": 10` to cap how often it can run.

**Auto-compound** (reinvest fees every day)
```json
{"up": {"trigger": {"kind": "timer", "hours": 24}, "actions": [{"kind": "readd"}], "repeat": true}}
```

**Compound when fees add up** (reinvest once fees reach 0.5% of the position; fewer runs, fewer keeper fees)
```json
{"up": {"trigger": {"kind": "fees", "feesPct": 0.5}, "actions": [{"kind": "readd"}], "repeat": true}}
```

**Take profit in steps** (withdraw 25% at a level above the range, then every 5% higher, at most 4 times; start about 5% above `P` and outside the range)
```json
{"up": {"trigger": {"kind": "price", "price": 1.05}, "actions": [{"kind": "withdraw", "pct": 25}], "repeat": true, "stepPct": 5, "maxRuns": 4}}
```
(replace 1.05 with `1.05 × P`)

## Move and come back

**Move to another pool while out of range** (below the range: swap to the shared token and move into another pool;
come back once the price is 1% back inside the range). `parkPool` must be one of the pool's `canMoveInto` from
`list_pools`.
```json
{"down": {"trigger": {"kind": "leave"}, "actions": [{"kind": "move"}]},
 "plan": {"where": "park", "parkPool": 8, "parkWidthPct": 5, "returnTo": "same",
          "back": {"up": {"trigger": {"kind": "price", "backIn": true, "bufferPct": 1}, "actions": [{"kind": "move"}]}}}}
```

**Hold a token, come back on a turn** (out of range: hold the quote token below, the base token above; come back
centred on the price after a 10% turn)
```json
{"down": {"trigger": {"kind": "leave"}, "actions": [{"kind": "move", "to": "quote"}]},
 "up":   {"trigger": {"kind": "leave"}, "actions": [{"kind": "move", "to": "base"}]},
 "plan": {"where": "wait", "returnTo": "recentre",
          "back": {"down": {"trigger": {"kind": "trail", "trailPct": 10}, "actions": [{"kind": "move"}]},
                   "up":   {"trigger": {"kind": "trail", "trailPct": 10}, "actions": [{"kind": "move"}]}}}}
```
