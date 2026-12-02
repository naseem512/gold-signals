// Strategy core: indicators, signal rules, fake-signal filter, trade resolution, backtest, lot size.
// No DOM access, so the same file runs in the browser (window.GS) and in Node (tests + cloud alerts).
(function (root) {
  const HOUR = 3600 * 1000;
  const H4 = 4 * HOUR;

  // Settings chosen from a 2+ year test on two datasets (PAXG and gold futures),
  // weekend removed, $0.50 cost per trade. SL 2-3 ATR with a 2.5-4R target was good on both;
  // the middle of that range is used instead of the single best cell to avoid curve fitting.
  const CONFIG = {
    SL_ATR: 2.5,     // stop distance = 2.5 x ATR(14)
    TP1_R: 1,        // first target (partial close / move SL to breakeven)
    TARGET_R: 3,     // main target used by the backtest
    MAX_HOLD: 72,    // close at market after 72 candles (3 days)
    COST_USD: 0.5,   // spread + slippage per trade, in price dollars
    RSI_BUY: [50, 70],
    RSI_SELL: [30, 50],
    BODY_MIN: 0.5,   // signal candle body must be > 50% of its range
    EXT_MAX_ATR: 1,  // close must be within 1 ATR of EMA21
    BREAKOUT_BARS: 40, // Active breakout: close beyond the high/low of the last 40 candles
  };

  // Spot gold (and MT5) is closed from Friday ~21:00 UTC to Sunday ~22:00 UTC.
  // PAXG trades 24/7, so those candles are removed or the app would signal while MT5 is closed.
  function isMarketClosed(t) {
    const d = new Date(t), day = d.getUTCDay(), h = d.getUTCHours();
    return day === 6 || (day === 5 && h >= 21) || (day === 0 && h < 22);
  }
  function marketCandles(candles) { return candles.filter(c => !isMarketClosed(c.t)); }

  function ema(values, period) {
    const out = new Array(values.length).fill(null);
    if (values.length < period) return out;
    let sum = 0;
    for (let i = 0; i < period; i++) sum += values[i];
    let prev = sum / period;
    out[period - 1] = prev;
    const k = 2 / (period + 1);
    for (let i = period; i < values.length; i++) {
      prev = values[i] * k + prev * (1 - k);
      out[i] = prev;
    }
    return out;
  }

  function rsi(closes, period = 14) {
    const out = new Array(closes.length).fill(null);
    if (closes.length <= period) return out;
    let gain = 0, loss = 0;
    for (let i = 1; i <= period; i++) {
      const d = closes[i] - closes[i - 1];
      if (d >= 0) gain += d; else loss -= d;
    }
    let avgG = gain / period, avgL = loss / period;
    out[period] = avgL === 0 ? 100 : 100 - 100 / (1 + avgG / avgL);
    for (let i = period + 1; i < closes.length; i++) {
      const d = closes[i] - closes[i - 1];
      avgG = (avgG * (period - 1) + Math.max(d, 0)) / period;
      avgL = (avgL * (period - 1) + Math.max(-d, 0)) / period;
      out[i] = avgL === 0 ? 100 : 100 - 100 / (1 + avgG / avgL);
    }
    return out;
  }

  function atr(candles, period = 14) {
    const out = new Array(candles.length).fill(null);
    if (candles.length <= period) return out;
    const tr = candles.map((c, i) => i === 0 ? c.h - c.l :
      Math.max(c.h - c.l, Math.abs(c.h - candles[i - 1].c), Math.abs(c.l - candles[i - 1].c)));
    let sum = 0;
    for (let i = 1; i <= period; i++) sum += tr[i];
    let prev = sum / period;
    out[period] = prev;
    for (let i = period + 1; i < candles.length; i++) {
      prev = (prev * (period - 1) + tr[i]) / period;
      out[i] = prev;
    }
    return out;
  }

  // 4H EMA50 trend built from 1H (or 15m) candles. At index i only 4H bars that have fully closed are used,
  // so the value never changes after the fact (no repaint). iv = candle length in ms.
  function htfTrend(candles, iv = HOUR) {
    const bars = [];
    for (const c of candles) {
      const b = Math.floor(c.t / H4);
      const last = bars[bars.length - 1];
      if (last && last.b === b) last.c = c.c; else bars.push({ b, c: c.c });
    }
    const e = ema(bars.map(x => x.c), 50);
    const out = new Array(candles.length).fill(null);
    let k = -1;
    for (let i = 0; i < candles.length; i++) {
      const closedAt = candles[i].t + iv;
      while (k + 1 < bars.length && (bars[k + 1].b + 1) * H4 <= closedAt) k++;
      if (k >= 0 && e[k] != null) out[i] = bars[k].c > e[k] ? 'up' : 'down';
    }
    return out;
  }

  // Daily trend: close of the last CLOSED daily bar vs EMA20 of daily closes (+1 / -1 / null). No repaint.
  function dailyTrend(candles, iv = HOUR) {
    const D = 24 * HOUR, bars = [];
    for (const c of candles) {
      const b = Math.floor(c.t / D), last = bars[bars.length - 1];
      if (last && last.b === b) last.c = c.c; else bars.push({ b, c: c.c });
    }
    const e = ema(bars.map(x => x.c), 20), out = new Array(candles.length).fill(null);
    let k = -1;
    for (let i = 0; i < candles.length; i++) {
      const closedAt = candles[i].t + iv;
      while (k + 1 < bars.length && (bars[k + 1].b + 1) * D <= closedAt) k++;
      if (k >= 0 && e[k] != null) out[i] = bars[k].c > e[k] ? 1 : -1;
    }
    return out;
  }

  function computeAll(candles, iv = HOUR) {
    const closes = candles.map(c => c.c);
    return {
      e9: ema(closes, 9), e21: ema(closes, 21), e50: ema(closes, 50), e200: ema(closes, 200),
      rsi: rsi(closes, 14), atr: atr(candles, 14), htf: htfTrend(candles, iv), daily: dailyTrend(candles, iv),
    };
  }

  function trendAt(ind, candles, i) {
    const { e50, e200 } = ind;
    if (i < 0 || e200[i] == null) return 'unknown';
    if (e50[i] > e200[i] && candles[i].c > e200[i]) return 'up';
    if (e50[i] < e200[i] && candles[i].c < e200[i]) return 'down';
    return 'side';
  }

  function filterChecks(ind, candles, i, side) {
    const c = candles[i], dir = side === 'BUY' ? 1 : -1, range = c.h - c.l;
    return [
      { key: 'htf', label: '4H trend bhi ' + (dir === 1 ? 'up' : 'down') + ' hai',
        ok: ind.htf[i] === (dir === 1 ? 'up' : 'down') },
      { key: 'body', label: 'Signal candle mazboot hai (body > 50%)',
        ok: range > 0 && (c.c - c.o) * dir > CONFIG.BODY_MIN * range },
      { key: 'ext', label: 'Price EMA21 ke qareeb hai (< 1 ATR)',
        ok: Math.abs(c.c - ind.e21[i]) < CONFIG.EXT_MAX_ATR * ind.atr[i] },
    ];
  }

  // Signal modes.
  //  safe:   only the EMA9/21 cross in the trend direction (about 2 signals a month on gold).
  //  active: cross OR a pullback entry: the trend is already running (EMA9 on the trend side of EMA21),
  //          price dips back to EMA21 and the candle closes back with the trend, beyond the previous
  //          candle's body. About 6 a month on gold. Same filters, SL and targets.
  // Tested on 2.5y PAXG + 2.4y gold futures, $0.50 cost (Nov 2026):
  //          safe   PF 2.27 / 2.47, max drawdown 4R,  win ~48%
  //          active PF 1.61 / 1.38, max drawdown 14R, win ~39%, both halves of the data profitable
  //   + breakout (Nov 2026, after a $290 crash with no Active entry): 8.1 / 7.6 a month,
  //          PF 1.47 / 1.30, total R 69 / 43 (was 63 / 35), weeks without a signal 1 of 26 (was 5)
  //  scalp:  Active rules on 15-minute candles (4H trend filter, 72h max hold). ~19 a month on gold,
  //          but win ~31%, PF 1.27, up to 12 losses in a row (2y PAXG 15m, $0.50 cost, Nov 2026).
  const MODES = {
    safe: { name: 'Safe', tf: '1H', iv: HOUR, pullback: false, perMonth: 2, pf: '2.3', dd: 4, win: 48 },
    active: { name: 'Active', tf: '1H', iv: HOUR, pullback: true, breakout: true, perMonth: 8, pf: '1.4', dd: 13, win: 38 },
    scalp: { name: 'Scalp 15m', tf: '15m', iv: HOUR / 4, pullback: true, perMonth: 19, pf: '1.27', dd: 15, win: 31 },
  };
  const modeOf = mode => MODES[mode] || MODES.safe;

  function pullbackAt(ind, candles, i, dir) {
    const { e9, e21 } = ind, p = candles[i - 1], k = candles[i];
    if (dir > 0) return e9[i] > e21[i] && Math.min(p.l, k.l) <= e21[i] && k.c > e21[i] && k.c > k.o && k.c > Math.max(p.c, p.o);
    return e9[i] < e21[i] && Math.max(p.h, k.h) >= e21[i] && k.c < e21[i] && k.c < k.o && k.c < Math.min(p.c, p.o);
  }

  function makeSig(ind, candles, i, mode, side, kind, checks) {
    const entry = candles[i].c, dist = ind.atr[i] * CONFIG.SL_ATR, dir = side === 'BUY' ? 1 : -1;
    return {
      index: i, time: candles[i].t, side, kind, entry, atr: ind.atr[i],
      maxHold: Math.round(CONFIG.MAX_HOLD * HOUR / modeOf(mode).iv), // 72 hours in candles
      sl: entry - dir * dist,
      tp1: entry + dir * dist * CONFIG.TP1_R,
      tp2: entry + dir * dist * CONFIG.TARGET_R,
      slDist: dist, checks, passed: checks.every(x => x.ok),
    };
  }

  // Cross (all modes) or pullback (Active/Scalp) entry on the CLOSE of candle i.
  function baseSignal(ind, candles, i, mode) {
    if (i < 1) return null;
    const { e9, e21, rsi: r, atr: a } = ind;
    if ([e9[i - 1], e21[i - 1], e9[i], e21[i], r[i], a[i]].some(v => v == null)) return null;
    const trend = trendAt(ind, candles, i);
    const crossUp = e9[i - 1] <= e21[i - 1] && e9[i] > e21[i];
    const crossDn = e9[i - 1] >= e21[i - 1] && e9[i] < e21[i];
    const active = modeOf(mode).pullback;
    const up = crossUp || (active && trend === 'up' && pullbackAt(ind, candles, i, 1));
    const dn = crossDn || (active && trend === 'down' && pullbackAt(ind, candles, i, -1));
    let side = null, kind = null;
    if (trend === 'up' && up && r[i] > CONFIG.RSI_BUY[0] && r[i] < CONFIG.RSI_BUY[1]) { side = 'BUY'; kind = crossUp ? 'cross' : 'pullback'; }
    if (trend === 'down' && dn && r[i] < CONFIG.RSI_SELL[1] && r[i] > CONFIG.RSI_SELL[0]) { side = 'SELL'; kind = crossDn ? 'cross' : 'pullback'; }
    if (!side) return null;
    return makeSig(ind, candles, i, mode, side, kind, filterChecks(ind, candles, i, side));
  }

  // Breakout (Active only): in a running trend that never pulls back to EMA21 (a strong rally or crash),
  // enter when a strong candle closes beyond the last 40 candles' high/low. No RSI band and no
  // distance-to-EMA21 limit, because both block exactly these moves. 4H trend and body filters still apply.
  function breakoutAt(ind, candles, i, mode) {
    const n = CONFIG.BREAKOUT_BARS;
    if (i < n || ind.atr[i] == null) return null;
    const trend = trendAt(ind, candles, i), dir = trend === 'up' ? 1 : trend === 'down' ? -1 : 0;
    if (!dir) return null;
    const side = dir > 0 ? 'BUY' : 'SELL';
    const checks = filterChecks(ind, candles, i, side).filter(c => c.key !== 'ext');
    if (!checks.every(c => c.ok)) return null;
    let ext = -Infinity;
    for (let j = i - n; j < i; j++) ext = Math.max(ext, dir > 0 ? candles[j].h : -candles[j].l);
    if (!((dir > 0 ? candles[i].c : -candles[i].c) > ext)) return null;
    checks.push({ key: 'breakout', label: `Price ne pichle ${n} candles ka ${dir > 0 ? 'high' : 'low'} toda`, ok: true });
    return makeSig(ind, candles, i, mode, side, 'breakout', checks);
  }

  // Strength score: direction = 4H trend; 7 checks that agree with it (Nov 2026 test, entering at market at
  // every hour, SL 2.5 ATR, TP 3R, 2.5y PAXG / 2.4y GC): score 0-1 PF < 1, 2-5 PF 1.1-1.3, 6-7 PF 1.44-1.61
  // with both halves > 1.3. `price` = latest price (live), the rest from closed candle i.
  function strengthAt(ind, candles, i, price) {
    const htf = ind.htf[i];
    if (!htf || i < 25 || ind.atr[i] == null || ind.e21[i - 5] == null) return null;
    const dir = htf === 'up' ? 1 : -1, w = dir > 0 ? 'upar' : 'neeche', a = ind.atr[i];
    let lo = Infinity, hi = -Infinity;
    for (let j = i - 19; j <= i; j++) { lo = Math.min(lo, candles[j].l); hi = Math.max(hi, candles[j].h); }
    const f = [
      { key: 'trend', label: `1H trend bhi ${w}`, ok: trendAt(ind, candles, i) === (dir > 0 ? 'up' : 'down') },
      { key: 'daily', label: `Daily trend bhi ${w}`, ok: ind.daily[i] === dir },
      { key: 'ema', label: `Price EMA21 se ${w} (trend ki sahi taraf)`, ok: (price - ind.e21[i]) * dir > 0 },
      { key: 'slope', label: `EMA21 ka jhukao ${w} ki taraf`, ok: (ind.e21[i] - ind.e21[i - 5]) * dir > 0 },
      { key: 'rsi', label: `Momentum ${dir > 0 ? 'khareedaron' : 'bechne walon'} ke haq mein (RSI ${Math.round(ind.rsi[i])})`, ok: (ind.rsi[i] - 50) * dir > 0 },
      { key: 'ext', label: 'Price had se zyada door nahi nikli (EMA21 se 2 ATR ke andar)', ok: Math.abs(price - ind.e21[i]) < 2 * a },
      { key: 'range', label: `Price 20 candles ki range ke ${dir > 0 ? 'upar' : 'neeche'} wale hisse mein`, ok: (price - (hi + lo) / 2) * dir > 0 },
    ];
    const score = f.filter(x => x.ok).length;
    return { dir, score, pct: Math.round(score / 7 * 100), factors: f };
  }

  // Trend trade (market order now, gold 1H): strength 7/7, or 6/7 with price on the trend side of EMA21.
  // Entering at every such hour: PF 1.59 / 1.46 (halves 1.38/1.80, 1.32/1.61), win ~40%, ~55% of the time.
  function trendTradeDir(ind, candles, i, price) {
    const s = strengthAt(ind, candles, i, price);
    if (!s) return 0;
    // Dec 2026: a 6/7 setup also needs the daily trend on its side (PF 1.59->1.63 PAXG, 1.47->1.53 GC).
    return s.score === 7 || (s.score === 6 && s.factors[2].ok && s.factors[1].ok) ? s.dir : 0;
  }

  // Pending STOP order (gold 1H): when the trends agree but price has moved to the wrong side of EMA21
  // (a pullback), place a STOP order at EMA21 in the trend direction, valid 12 hours. Fills when price
  // comes back to the trend side. 2.5y PAXG / 2.4y GC, one order at a time: ~8 a month, win ~36%,
  // PF 1.27 / 1.28 (halves 1.04/1.48, 1.11/1.48). Weaker than signals and trend trades.
  const PENDING_HOURS = 12;
  function pendingStopDir(ind, candles, i, price) {
    if (trendTradeDir(ind, candles, i, price)) return 0; // a market trade is better
    const tr = trendAt(ind, candles, i), htf = ind.htf[i];
    const dir = tr === 'up' && htf === 'up' ? 1 : tr === 'down' && htf === 'down' ? -1 : 0;
    // Dec 2026: no pending order once the pullback has gone past EMA50 (a real counter-move, e.g. gold
    // rallying while the 4H trend is still down). PAXG PF 1.33 -> 1.57 (halves 1.48/1.64), GC 1.31 -> 1.30.
    return dir && (price - ind.e21[i]) * dir < 0 && (price - ind.e50[i]) * dir > 0 ? dir : 0;
  }

  // Chart scanner: classic candlestick and chart patterns on CLOSED candle i (swing points = 2-candle
  // fractals, confirmed 2 candles later, so nothing repaints). Measured on 2.5y PAXG + 2.4y GC 1H (Dec 2026):
  // none of these predicts the next 6-24h direction better than ~54% (base rate ~53% up), which the app
  // states next to every pattern. hit = how often price moved the pattern's way 24h later (avg of both).
  const PATTERNS = {
    bullEngulf:   { dir: 1,  hit: 53.6, name: 'Bullish engulfing' },
    bearEngulf:   { dir: -1, hit: 48.0, name: 'Bearish engulfing' },
    hammer:       { dir: 1,  hit: 52.4, name: 'Hammer (neeche lambi pooch)' },
    shootingStar: { dir: -1, hit: 46.6, name: 'Shooting star (upar lambi pooch)' },
    doji:         { dir: 0,  hit: 50.0, name: 'Doji (be-faisla candle)' },
    structUp:     { dir: 1,  hit: 53.6, name: 'Higher highs + higher lows' },
    structDown:   { dir: -1, hit: 46.0, name: 'Lower highs + lower lows' },
    bosUp:        { dir: 1,  hit: 53.0, name: 'Pichla swing high toota (breakout)' },
    bosDown:      { dir: -1, hit: 46.3, name: 'Pichla swing low toota (breakdown)' },
    bullDiv:      { dir: 1,  hit: 53.2, name: 'Bullish RSI divergence' },
    bearDiv:      { dir: -1, hit: 47.5, name: 'Bearish RSI divergence' },
    doubleBottom: { dir: 1,  hit: 54.0, name: 'Double bottom' },
    doubleTop:    { dir: -1, hit: 48.2, name: 'Double top' },
  };
  function scanPatterns(ind, candles, i) {
    if (i < 62 || ind.atr[i] == null || ind.e21[i] == null) return [];
    const k = candles[i], p = candles[i - 1], a = ind.atr[i];
    const body = Math.abs(k.c - k.o), rng = k.h - k.l, pb = Math.abs(p.c - p.o);
    const up = k.c > k.o, pup = p.c > p.o, lo = Math.min(k.o, k.c), hi = Math.max(k.o, k.c);
    const out = [];
    if (!pup && up && k.c >= p.o && k.o <= p.c && body > pb && body > 0.3 * a) out.push('bullEngulf');
    if (pup && !up && k.c <= p.o && k.o >= p.c && body > pb && body > 0.3 * a) out.push('bearEngulf');
    if (rng > 0.6 * a && lo - k.l >= 2 * body && k.h - hi <= Math.max(body, 0.15 * rng) && k.c < ind.e21[i]) out.push('hammer');
    if (rng > 0.6 * a && k.h - hi >= 2 * body && lo - k.l <= Math.max(body, 0.15 * rng) && k.c > ind.e21[i]) out.push('shootingStar');
    if (rng > 0.5 * a && body <= 0.1 * rng) out.push('doji');
    const sw = [];
    for (let j = i - 60; j <= i - 2; j++) {
      const c = candles[j];
      if (c.h > candles[j - 1].h && c.h > candles[j - 2].h && c.h >= candles[j + 1].h && c.h >= candles[j + 2].h) sw.push({ j, t: 'H', v: c.h, r: ind.rsi[j] });
      if (c.l < candles[j - 1].l && c.l < candles[j - 2].l && c.l <= candles[j + 1].l && c.l <= candles[j + 2].l) sw.push({ j, t: 'L', v: c.l, r: ind.rsi[j] });
    }
    const Hs = sw.filter(s => s.t === 'H'), Ls = sw.filter(s => s.t === 'L');
    if (Hs.length >= 2 && Ls.length >= 2) {
      const [h1, h2] = Hs.slice(-2), [l1, l2] = Ls.slice(-2);
      if (h2.v > h1.v && l2.v > l1.v) out.push('structUp');
      if (h2.v < h1.v && l2.v < l1.v) out.push('structDown');
      if (k.c > h2.v && p.c <= h2.v) out.push('bosUp');
      if (k.c < l2.v && p.c >= l2.v) out.push('bosDown');
      if (l2.j === i - 2) {
        if (l2.v < l1.v && l2.r > l1.r + 2) out.push('bullDiv');
        if (Math.abs(l2.v - l1.v) < 0.3 * a && l2.j - l1.j >= 5) out.push('doubleBottom');
      }
      if (h2.j === i - 2) {
        if (h2.v > h1.v && h2.r < h1.r - 2) out.push('bearDiv');
        if (Math.abs(h2.v - h1.v) < 0.3 * a && h2.j - h1.j >= 5) out.push('doubleTop');
      }
    }
    return out;
  }

  // Signal on the CLOSE of candle i (i must be a closed candle).
  // opts.breakout = false turns the breakout entry off (it only helped on gold; other markets got worse).
  function signalAt(ind, candles, i, mode = 'safe', opts = {}) {
    const base = baseSignal(ind, candles, i, mode);
    if (!modeOf(mode).breakout || opts.breakout === false || (base && base.passed)) return base;
    return breakoutAt(ind, candles, i, mode) || base;
  }

  // Walk forward from the signal candle.
  // - A candle that OPENS beyond SL/TP (gap) fills at its open.
  // - If SL and TP are both inside one candle, SL is assumed first (conservative).
  // - tp1Hit records whether price reached TP1 on the way.
  function resolve(sig, candles, lastClosed) {
    const dir = sig.side === 'BUY' ? 1 : -1;
    const rOf = p => (p - sig.entry) * dir / sig.slDist;
    let tp1Hit = false;
    for (let j = sig.index + 1; j <= lastClosed; j++) {
      const c = candles[j];
      if (dir === 1 ? c.o <= sig.sl : c.o >= sig.sl) return { result: 'loss', r: rOf(c.o), exitIndex: j, exit: 'sl', tp1Hit };
      if (dir === 1 ? c.o >= sig.tp2 : c.o <= sig.tp2) return { result: 'win', r: rOf(c.o), exitIndex: j, exit: 'tp', tp1Hit: true };
      if (dir === 1 ? c.l <= sig.sl : c.h >= sig.sl) return { result: 'loss', r: -1, exitIndex: j, exit: 'sl', tp1Hit };
      if (dir === 1 ? c.h >= sig.tp2 : c.l <= sig.tp2) return { result: 'win', r: CONFIG.TARGET_R, exitIndex: j, exit: 'tp', tp1Hit: true };
      if (dir === 1 ? c.h >= sig.tp1 : c.l <= sig.tp1) tp1Hit = true;
      if (j - sig.index >= (sig.maxHold || CONFIG.MAX_HOLD)) {
        const r = rOf(c.c);
        return { result: r >= 0 ? 'win' : 'loss', r, exitIndex: j, exit: 'time', tp1Hit };
      }
    }
    return { result: 'open', r: null, exitIndex: null, exit: null, tp1Hit };
  }

  // cost = spread + slippage per trade in price units (differs per market).
  function backtest(candles, ind, lastClosed, useFilters = true, cost = CONFIG.COST_USD, mode = 'safe', opts = {}) {
    const trades = [], rejected = [];
    let i = 1;
    while (i <= lastClosed) {
      const sig = signalAt(ind, candles, i, mode, opts);
      if (sig && useFilters && !sig.passed) { rejected.push(sig); i++; continue; }
      if (sig) {
        const res = resolve(sig, candles, lastClosed);
        const costR = res.r == null ? 0 : cost / sig.slDist;
        trades.push({ ...sig, ...res, r: res.r == null ? null : res.r - costR });
        if (res.exitIndex == null) break; // still open, nothing after it
        i = res.exitIndex + 1;           // one trade at a time
      } else i++;
    }
    const closed = trades.filter(t => t.result !== 'open');
    const wins = closed.filter(t => t.r > 0);
    const grossWin = wins.reduce((s, t) => s + t.r, 0);
    const grossLoss = closed.filter(t => t.r <= 0).reduce((s, t) => s - t.r, 0);
    let streak = 0, maxStreak = 0, eq = 0, peak = 0, maxDD = 0;
    for (const t of closed) {
      if (t.r <= 0) { streak++; maxStreak = Math.max(maxStreak, streak); } else streak = 0;
      eq += t.r; peak = Math.max(peak, eq); maxDD = Math.max(maxDD, peak - eq);
    }
    return {
      trades, rejected, maxDD,
      count: closed.length,
      winRate: closed.length ? wins.length / closed.length : null,
      totalR: eq,
      profitFactor: grossLoss ? grossWin / grossLoss : (grossWin ? Infinity : null),
      maxLossStreak: maxStreak,
    };
  }

  // Lot size. contract = dollars per 1.00 price move on 1.00 lot
  // (gold 100, silver 5000, EURUSD 100000, USDJPY 100000/price, BTC 1). Rounded DOWN to the 0.01 lot step so real risk never exceeds the chosen %.
  function lotSize(balance, riskPct, slDist, contract = 100) {
    if (!(balance > 0) || !(riskPct > 0) || !(slDist > 0) || !(contract > 0)) return { lots: 0, riskUsd: 0, minLotRisk: 0 };
    const riskUsd = balance * riskPct / 100;
    const lots = Math.floor((riskUsd / (slDist * contract)) * 100 + 1e-9) / 100;
    return { lots, riskUsd: lots * slDist * contract, minLotRisk: 0.01 * slDist * contract };
  }

  // Move every price by a constant (PAXG -> spot gold). Signals don't change: EMA crosses, RSI, ATR,
  // candle body and distance-to-EMA are all unaffected by adding the same amount to every price.
  function shiftCandles(candles, off) {
    if (!off) return candles;
    return candles.map(c => ({ t: c.t, o: c.o + off, h: c.h + off, l: c.l + off, c: c.c + off }));
  }

  const api = {
    CONFIG, MODES, modeOf, HOUR, isMarketClosed, marketCandles, ema, rsi, atr, htfTrend, computeAll, trendAt,
    filterChecks, pullbackAt, breakoutAt, strengthAt, dailyTrend, PATTERNS, scanPatterns, trendTradeDir, pendingStopDir, PENDING_HOURS, signalAt, resolve, backtest, lotSize, shiftCandles,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.GS = api;
})(this);
