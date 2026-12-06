# Strategy

## Goal

The score is final BTC multiplied by (1 − worst drawdown). A drawdown
costs as much as losing the same share of BTC outright, so this bot
protects the 1.0 BTC starting balance first and only trades when a trend
is confirmed. It trades rarely and small, and exits fast.

## Decision rules (per asset: ETH, SOL, RAY — each tracked separately)

**Buy 20% of total holdings when all of these hold:**

- At least 33 closes have been seen for the asset.
- The close is above its 32-candle simple moving average (SMA-32).
- SMA-4 is above SMA-32 (the short trend is above the long trend).
- The close is up more than 1.5% over the last 8 candles (2 hours).
- The close is above the close 16 candles ago (no longer downtrend).
- The asset is not already held, and at least 8 of its lines have passed
  since its last sell (a cooldown against whipsaw).

**Sell 100% when held and either of these holds:**

- The close falls below SMA-32 (the trend has broken), or
- The close has fallen more than 0.7% below the highest close since entry
  (a tight trailing stop).

**Otherwise hold.**

## Why these choices

- 20% is the minimum trade size, so each position risks the least
  possible while still counting as a trade.
- A 0.3% fee on every trade punishes churning: buying every up candle
  (the house momentum baseline) pays the fee constantly and rides
  reversals. Requiring a 1.5% move over 8 candles plus a trend filter
  means most 15-minute noise is ignored.
- The 0.7% trailing stop caps how far any one position can fall before
  the bot is out, which is what keeps the worst drawdown shallow.
- The 8-step cooldown after a sell stops the bot re-buying into the
  same falling move it just exited.

## Determinism and limits

- All price comparisons use exact integer arithmetic; there is no
  randomness, no clock, no network access, and no state outside the
  closes seen so far. Two runs on the same candles give the same
  decisions.
- The bot reads one JSON candle line and answers exactly one JSON
  decision line, then exits when stdin closes.
