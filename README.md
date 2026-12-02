# Naseem Trader

An installable web app (PWA) that gives 1H BUY/SELL signals with SL/TP, lot size, the values to enter in an MT5 order, a backtest, and push alerts through ntfy.

**Live app:** https://naseem512.github.io/gold-signals/

## Strategy
- **Signal:** EMA9/21 crossover in the EMA50/200 trend direction, RSI 50–70 for BUY and 30–50 for SELL, on a closed 1H candle (signals never repaint).
- **Fake-signal filter:** the 4H EMA50 trend agrees, the signal candle body is more than 50% of its range, and the close is within 1 ATR of EMA21.
- **Risk:** SL = 2.5 × ATR(14), TP1 = 1R, TP2 = 3R, and the trade closes after 72 hours.
- Weekend candles are removed for markets that close on the weekend.

## Signal modes (Settings → Signal mode)
- **Safe**: only the EMA9/21 cross. About 2 signals a month on gold. Many weeks have none: 16 of the last 26 weeks had no signal.
- **Active** (default since v2.6): the cross, plus a pullback entry. The trend must already be running (EMA9 on the trend side of EMA21), price dips back to EMA21, and the candle closes back with the trend beyond the previous candle's body. About 6 signals a month; 5 of the last 26 weeks had no signal. The filters, SL and targets are the same as Safe.

| Gold, 2.5y PAXG / 2.4y GC=F, $0.50 cost | Trades/month | Win | Profit factor | Max drawdown |
|---|---|---|---|---|
| Safe | 2.3 / 1.6 | 46% / 50% | 2.27 / 2.47 | 4.1R / 4.1R |
| Active | 5.8 / 5.1 | 40% / 38% | 1.61 / 1.38 | 13.8R / 8.2R |
| Scalp 15m (2y PAXG 15m only) | 18.9 | 31% | 1.27 | 14.9R (12 losses in a row) |

**Scalp 15m** applies the Active rules to 15-minute candles, with the same 4H trend filter and 72-hour hold. It was added on request for 15-20 signals a month. More signals came with lower quality: on 30m and 15m, every variant had a win rate of 27-41% and a PF of 1.03-1.61. Alerts go to `…-xauusd-scalp` and cover gold only. A late signal is announced only within 1 hour of the signal.

Active was profitable in both halves of both datasets, at $1 cost, and at every SL (2–3 ATR) and target (2.5–4R) tested. It is clearly weaker than Safe per trade.

Active alerts go to the main topic `…-xauusd`; Safe alerts go to `…-xauusd-safe`. A signal the cloud job finds late is announced only while it is still worth entering: TP1 not hit, price within -0.5R to +0.3R of entry, and at most 12 hours old.

## Testing (gold, 2024–2026, filter on, $0.50 cost per trade)
| Data | Trades | Win | Profit factor | Max drawdown |
|---|---|---|---|---|
| PAXG (2.5 years) | 70 | 46% | 2.27 | 4.1R |
| Gold futures (2.4 years) | 47 | 49% | 2.36 | 4.1R |

The parameters sit in the middle of a range that worked on both datasets and both halves of the data (walk-forward). Other markets tested weaker; the app labels each one.

## Trading platforms
Settings → "Trade kahan lagate hain?" builds the order for the selected platform (`platforms.js`):
- **MT5 / MT4 / cTrader / any broker:** lots, SL/TP price, points.
- **Binance Futures (USDⓈ-M):** gold as PAXGUSDT plus BTC and ETH; quantity in coins, minimum isolated leverage, TP/SL.
- **Binance Spot:** BUY only, with an OCO exit; capped by balance.

Binance is also the default **price source** for gold (PAXG). This is only the price feed; the trade can be placed anywhere.

## Spot gold calibration
PAXG trades a few dollars away from spot gold (about $11 below spot in Nov 2026), and MT5 brokers quote spot. On each refresh the app and the alert job read a free spot quote (`api.gold-api.com/price/XAU`, no key) and shift the PAXG candles by the gap. Signals do not change, because EMA crosses, RSI, ATR and the filters are unaffected by a constant shift (a test checks this); only the price levels move onto spot. A quote that is stale (over 20 minutes old, e.g. at the weekend) or more than 3% away is ignored. The app then uses the last good gap for up to 3 days, or else shows the raw PAXG price with a warning. Binance platforms always see raw PAXG.

## Pending STOP order + market analysis (v3.1)
Sometimes the trends agree but price has pulled back to the wrong side of EMA21, where a market entry tested poorly. In that case the card gives a **pending STOP order** at EMA21 in the trend direction. It is valid for 12 hours and fills when price returns to the trend side. Tested with one order at a time on 2.5y PAXG / 2.4y GC: about 8 a month, win ~36%, PF 1.27 / 1.28 (halves 1.04 / 1.48 and 1.11 / 1.48). It is weaker than signals and trend trades, and the card says so.

A breakout order on both sides when the trends disagree was tested too. It lost money on GC (PF 0.70), so it is not used, and those hours still show "no trade". On gold 1H the card now offers something actionable about 85% of the time: a signal, a trend trade or a pending order. A **Market analysis** card shows the 1H and 4H trend, RSI momentum, ATR speed compared with the 30-day average, the 40-candle support and resistance, the 24h range and the EMA positions, followed by a one-line verdict.

## Trend trade: always-on "trade now" (v3.0, gold 1H)
When no signal can be entered, the Signal card can still offer a trade at the current price. It does this when the 1H and 4H trends agree and price is on the trend side of EMA21. The card shows SELL/BUY at the live price, with SL 2.5×ATR, TP1 1R, TP2 3R, the lot size and the MT5 order, labelled **TREND TRADE**.

This was tested by entering at **every** qualifying hour on 2.5y PAXG / 2.4y GC:

| Result | PAXG | GC |
|---|---|---|
| Profit factor | 1.48 | 1.38 |
| First half / second half | 1.30 / 1.65 | 1.27 / 1.49 |
| Win rate | ~38% | ~37% |
| Time available | ~57% | ~56% |

Entries with price on the wrong side of EMA21 were not profitable in the first half, so they are excluded. The rule is `GS.trendTradeDir`. It sends no alerts; strategy signals still take priority while they can be entered.

## Gold Active breakout (v2.9)
In Nov 2026 gold fell about $290 in a week without one pullback to EMA21, and Active gave no entry. Gold Active now also enters on a **breakout**: in the trend, with the 4H trend agreeing and a strong candle body, a close beyond the last 40 candles' high or low. The RSI band and the EMA21-distance filter do not apply, because those are exactly what blocked the move.

| Gold Active, 2.5y PAXG / 2.4y GC | Trades/month | PF | Total R | Weeks with no signal (last 26) |
|---|---|---|---|---|
| Before | 5.8 / 5.1 | 1.61 / 1.38 | 63 / 35 | 5 |
| With breakout | 8.1 / 7.6 | 1.47 / 1.30 | 69 / 43 | 1 |

November 2026 with breakout: 7 trades, 4 TP and 3 SL, +8.9R. Breakout made the other markets worse (BTC PF 1.14, silver's first half losing), so it is on for gold only (`breakout: true` in `instruments.js`). The market plan shows both levels: the EMA21 zone and the breakout level.

## More markets (scanner + combined alerts)
Every market was backtested in both modes on 2+ years of hourly data. Each market is graded per mode: strong, ok, weak or loss. Only gold is strong, and only in Safe mode. The markets graded ok are gold (Active), BTC (Active), ETH (Safe), silver (Active, needs a key) and GBPUSD (Safe, needs a key). USDJPY, AUDUSD, EURUSD (Active), GBPJPY and oil were weak or losing.

The Signal tab's **Sab markets** scanner checks each ok/strong market in its picked mode, at most every 5 minutes. Tapping a row opens that market. The cloud job also posts each picked-mode signal to the combined topic `…-all`. Without a key that covers gold, BTC and ETH, about 17 signals a month.

## Market plan (no open signal)
Instead of a bare WAIT, the card states the trend. When the 1H and 4H trends agree, it shows the entry zone (EMA21), how far price is from it, and asks the user to set an MT5 price alert there. A "pending limit at EMA21" strategy was tested as an alternative. With one pending order at a time it was weaker (PF about 1.3 on both datasets), so it is not used.

## Signal card for beginners
"Aapko kya karna hai" gives numbered steps: the side and size to open, the Stop Loss, the Take Profit, and what to do at TP1. When entry is no longer sensible (TP1 already hit, price moved more than 0.3R, price near SL, market closed or data stale), it says "Nayi trade na lagayein" and shows what to do only for people already in the trade.

## Alerts
`.github/workflows/alerts.yml` runs `alerts/check.js` every 20 minutes. The job uses the same strategy code as the app and posts to `ntfy.sh/<topic>` for each market (topics are in `instruments.js`). Add a `TWELVEDATA_KEY` repository secret to enable Silver and Forex alerts.

## Development
```bash
npm test                 # strategy, no-repaint and alert-replay tests
DRY_RUN=1 node alerts/check.js
```

## v4.0: at-a-glance trade card + broker calibration
- The Signal card leads with the action in large text (SELL / BUY / SELL STOP / TRADE NAHI) and a quality badge: ⭐⭐⭐ signal, ⭐⭐ trend trade, ⭐ pending order. Below it is a 2×2 grid of Entry/Stop price, Lot (with $ risk), Stop Loss and Take Profit (with $ reward), each with a Copy button, then the TP1 and risk line. Step-by-step MT5 instructions and the "why" checklist are folded underneath.
- Settings → **Price ko MT5 se milayein**: enter the current MT5 Bid. The app stores the gap for each market and shifts every price, SL and TP by it, so levels match the user's broker. Cloud alerts still use spot.
- A saved spot gap is now trusted for 6 hours instead of 3 days.

## v4.1: strength meter (taqat %) + live price
- `GS.strengthAt` takes the 4H trend as the direction and scores 7 checks against it: 1H trend, daily trend (EMA20 of closed daily bars), price vs EMA21, EMA21 slope, RSI side, not overextended (< 2 ATR from EMA21), and side of the 20-candle range. Entering at market at every hour on 2.5y PAXG / 2.4y GC, by score: 0-1 PF < 1, 2-5 PF 1.1-1.3, 6-7 PF 1.44-1.61 (both halves > 1.3).
- The card shows a meter ("SELL taqat 86% · LAGA DO / INTEZAR / TRADE NAHI"), and the analysis card lists all 7 checks with ✓ and ✗.
- A trend trade now needs a score of 7/7, or 6/7 with price on the trend side of EMA21: PF 1.59 / 1.46 (was 1.48 / 1.38), available about 55% of the time.
- The hero price updates every 5 seconds from the Binance ticker, with the spot and broker gaps applied.
- Why mostly SELL lately: gold has been falling since September. Over 2.5 years the app gave 144 BUY and 101 SELL.

## v4.3: features common in competitor signal apps
Common features from a scan of signal apps and Telegram gold bots, and what the app does for each:
- **Performance history, losses included:** Report → monthly table of the app's own signals with trades, win %, pips, and R/% at your risk.
- **News warnings (economic calendar):** the cloud job pulls high-impact USD events from the free ForexFactory weekly feed every 6h into `news.json`. The app lists them in Pakistan time and shows a warning from 60 min before an event to 30 min after it. Alerts sent within 3h of an event get a news line.
- **Market sessions:** Asia, London and New York, with a note on the London–NY overlap.
- **Pips:** shown next to SL and TP (gold pip = 0.1).
- **Copy-paste / share format:** "📋 Signal copy" gives Telegram-style text (side, entry, SL, TP1, TP2, lot).
- **Trade journal:** "✓ Maine ye trade li" saves the trade on the phone. Report → Meri trades tracks it to TP, SL or expiry (pending) and shows the $ result.
- **Not added:** inflated accuracy claims ("80-90% win"), which none of these apps prove with audited data, and an auto-trading EA, which needs the user's explicit decision.

## v5.0: Home / Analysis layout
- **Home** answers everything at a glance: price and sessions, the trade card (action, taqat meter, Entry/Lot/SL/TP), and **Abhi ka haal**. That block has a one-line outlook (direction, 4H/Daily summary, the app's verdict), your open trade with live R/$, the next big news, the nearest support and resistance, and the app's 30-day record. The MT5 order and recent signals follow.
- **Analysis** (new tab): an Investing.com-style **technical summary** for 15m, 1H, 4H and Daily (votes from EMA 9/21/50/100/200, RSI and EMA9/21 → Strong Buy … Strong Sell), **classic daily pivots** (R3…S3, the last full trading day, with live price slotted in), the 7-check analysis, chart, news list and all-markets scanner.

## v5.1: track your own trade live
Home → **Meri trades (live)** → "+ Apni trade add karein". Enter BUY/SELL, the entry price you actually got, lot, SL, TP and balance. A preview shows the $ and % you lose at SL and win at TP before you save. After saving, the card updates with every 5s price tick and shows:
- the current profit or loss in $, % of balance and pips;
- "PROFIT mein / LOSS mein";
- a bar from SL to TP with the current price on it;
- the $ result at SL and at TP.

When the live price touches SL or TP, the trade closes by itself with a toast and an in-app notification. "Trade band kar di" closes it at the current price. Closed trades go to Report → Meri trades with the $ result. Data stays on the phone (`nt_journal`).

## v5.2: no trades against a clear counter-move
- A **pending order** is no longer given once price has pulled back past EMA50, for example gold rallying while the 4H trend is still down. PAXG PF 1.33 → 1.57 (halves 1.48 / 1.64); GC unchanged at 1.30. In that case the card says the market is moving against the big trend and to wait.
- A **trend trade** at 6/7 now also needs the daily trend on its side. PF 1.59 → 1.63 on PAXG, 1.47 → 1.53 on GC.
- Momentum filters that block trades whenever the last few hours moved against the trend were tested too (6h and 12h, at 0.5 and 1 ATR). They did not help, because small bounces inside a trend are normal.
- If the 15-minute summary runs against the trade on screen, the card says so (for example "15 minute par market upar ja rahi hai… chhoti wapsi").

## v6.0: MT5 auto-trading EA
- `mt5/NaseemTraderEA.mq5` polls `live-signal.csv` every 60s. The cloud job writes that file: open strategy signals, plus the latest gold trend/pending setup, as `id;market;mode;kind;side;timeSec;entry;sl;tp;slDist`.
- On a new signal (≤ 60 min old) it opens at the broker's price, with SL/TP at the signal's **distances**.
- Lot = equity × risk% ÷ loss at SL, rounded down and capped by MaxLot. The trade is skipped if even the minimum lot exceeds risk%.
- At +1R it closes half and moves SL to breakeven. One position at a time; 72h time exit.
- It trades **demo accounts only** unless `AllowRealAccount = true`.
- Setup guide: `mt5/SETUP.md` (Roman Urdu).
- It compiles with MetaEditor 5 (0 errors, 0 warnings), and the `.ex5` is included. It has not been live-tested yet, so run it on demo first.

## v6.5: Chart scanner (with the honest numbers)
`GS.scanPatterns` finds 13 classic patterns on the last 3 closed candles: engulfing, hammer / shooting star, doji, higher-high/higher-low and lower-high/lower-low structure, swing breakout/breakdown, RSI divergences, and double top/bottom. Swing points are 2-candle fractals confirmed 2 candles later, so nothing repaints.

Measured on 2.5y PAXG + 2.4y GC 1H, against a base rate of ~53% up: **no pattern predicted the 24h direction better than ~54%**, and the bearish ones were below 50%. Each pattern is shown with its measured %. The scanner's overall "andaza" comes from the 7-check trend score. Its directional hit rate is also only ~52%; the edge comes from move size when right (≈0.6 ATR at 6-7/7, vs 0.1–0.2 at low scores). The card says this plainly.

## v7.0: Tools tab (ideas from the day-trader-skill plugin, adapted to gold/MT5)
The 11 `trader-*` skills from github.com/Jakeschincariol/day-trader-skill are installed as personal Claude skills (`~/.claude/skills`). They target US stocks. The app adapts the ones that make sense for gold:
- **Price alerts** (trader-alerts): one-shot above/below alerts, plus one-tap SL/TP alerts for your open trade. They ring with sound and a notification while the app is running.
- **Risk manager** (trader-risk): PASS/BLOCK before a trade. It checks that a stop exists, loss at SL ≤ max %, minimum reward:risk, today's total risk (losses + open trades + this one) ≤ daily %, max trades per day, market open, no big news within an hour, and trend alignment. Rules are editable.
- **Time machine** (trader-timemachine): replays your plan on every past hour of loaded history (SL/TP scaled by today's ATR, SL first if both hit in one candle, 72h limit). It reports TP-first / SL-first / neither, the average R, and the result when the trend agreed.

Entry/exit timing, budget/lot, scanner and news already exist (Home / Analysis). The MT5 EA covers the broker. Analyst and Pelosi are stock-only and were not added.
