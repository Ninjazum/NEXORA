# Strategy selection benchmark

Does the Strategy Lab pick rules that keep working on data it has not seen? This compares the gate of NEXORA 1.2.1 with the current one on the same candidates and the same candles. Run on 1 January 2027.

Reproduce it with `node scripts/benchmark-trading.mjs` (about a minute after the candles are downloaded).

## Method

- Hourly candles from Binance, 2018 to 2026, for 12 markets. 4h and 1d candles are built from them.
- Every half year, 14 random candidate strategies per market and timeframe go through both gates. Each gate sees only earlier candles.
- What a gate accepts then trades the next six months. Both are charged the costs in `server/trading/costs.js`: for crypto 0.07 % per fill and 0.03 % per day.
- The design was chosen on six markets, 2019 to 2023, and committed before the test data was opened. The test is 2024 to 2026 for those markets, plus six markets that were never used. It was run once and nothing was tuned afterwards.

R is the amount risked on a trade. +0.10R means an average gain of 10 % of the risked amount.

## Test result

| | Strategies | Profitable | Trades | R per trade | Profit factor |
|---|---|---|---|---|---|
| All candidates | 4,312 | 37 % | 197,362 | −0.088 | 0.85 |
| Gate of 1.2.1 | 79 | 41 % | 7,183 | −0.097 | 0.86 |
| Current Lab | 124 | 52 % | 4,458 | +0.076 | 1.11 |

| R per trade | Gate of 1.2.1 | Current Lab |
|---|---|---|
| 1h | −0.125 | +0.111 |
| 4h | −0.040 | −0.033 |
| 1d | −0.041 | +0.204 (only 81 trades) |
| Design markets, 2024 onwards | −0.079 | −0.111 (382 trades) |
| Markets never used for the design | −0.111 | +0.094 |

95 % intervals, resampling whole market-years because trades in the same market overlap: 1.2.1 −0.156 to −0.038; current −0.001 to +0.155; difference +0.088 to +0.261.

## What this does and does not show

- The new gate is clearly better than the old one, which accepted strategies that lost after costs.
- It does **not** prove a profit. The interval touches zero, results on 4h and on the design markets since 2024 are negative, and DOGE alone gives about two thirds of the total R.
- All but two markets are cryptocurrencies that still exist today, which flatters any test. Forex, indices and metals at a broker were not tested; EURUSDT and PAXGUSDT only approximate two of them.
- The costs are assumptions. Use your broker's own.
- Strategies here overlap and are measured per trade. This is not the return of an account.
