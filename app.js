(function () {
  'use strict';
  const H = GS.HOUR;
  const $ = id => document.getElementById(id);

  // ---------- storage (wrapped: private mode / blocked storage must not break the app) ----------
  const store = {
    get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : v; } catch { return d; } },
    set(k, v) { try { localStorage.setItem(k, String(v)); } catch { /* ignore */ } },
  };

  const settings = {
    market: store.get('nt_market', 'XAUUSD'),
    platform: store.get('nt_platform', 'mt5'),
    broker: store.get('nt_broker', 'none'),
    mode: ['safe', 'scalp'].includes(store.get('nt_mode', 'active')) ? store.get('nt_mode', 'active') : 'active',
    balance: parseFloat(store.get('nt_balance', store.get('gs_balance', '1000'))) || 1000,
    risk: parseFloat(store.get('nt_risk', store.get('gs_risk', '1'))) || 1,
    contract: store.get('nt_contract', ''),
    key: store.get('nt_key', store.get('gs_key', '')),
    filter: store.get('nt_filter', store.get('gs_filter', '1')) === '1',
  };
  // Deep link from an alert (?m=XAUUSD&mode=active): open the market/mode the alert was about.
  let fromAlert = null;
  try {
    const q = new URLSearchParams(location.search);
    const m = q.get('m'), md = q.get('mode');
    if (m && MARKETS.INSTRUMENTS.some(x => x.id === m)) { settings.market = m; store.set('nt_market', m); fromAlert = m; }
    if (md && GS.MODES[md]) { settings.mode = md; store.set('nt_mode', md); store.set('nt_mode_v26', '1'); fromAlert = (fromAlert || settings.market) + ' · ' + GS.MODES[md].name; }
    if (q.has('m') || q.has('mode')) history.replaceState(null, '', location.pathname);
  } catch { /* ignore */ }
  let migratedToActive = false;
  if (store.get('nt_mode_v26', null) === null) { // v2.6: Active is the default; switch everyone once
    store.set('nt_mode_v26', '1');
    if (settings.mode !== 'active') { settings.mode = 'active'; store.set('nt_mode', 'active'); migratedToActive = true; }
  }
  let inst = MARKETS.byId(settings.market);
  let timer = null, loading = false, lastView = null, loadSeq = 0, lastSource = '', lastData = null, lastBasePrice = null, shown = null, newsEvents = [], lastStrength = null, tech = null, techAt = 0, techFor = '', mkt = { closed: false, stale: false };

  // ---------- formatting ----------
  const fmtP = (n, d = inst.digits) => n == null || !isFinite(n) ? '—' : Number(n).toFixed(d);
  const fmt = (n, d = 2) => n == null || !isFinite(n) ? '—' : Number(n).toFixed(d);
  const pips = d => Math.round(d / inst.pip).toLocaleString('en-US');
  const money = n => (n < 0 ? '-$' : '$') + Math.abs(n).toFixed(2);
  const fmtTime = t => new Date(t).toLocaleString([], { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  // A contract size far from the market's normal one (gold 100) makes lots wrong by the same factor.
  // An impossible contract size (e.g. 0.31 for gold, normal 100) is cleared so lots can't be 300x too big.
  function fixContract(onStart) {
    if (!contractOdd()) return;
    const bad = settings.contract;
    settings.contract = ''; store.set('nt_contract', '');
    if ($('setContract')) $('setContract').value = '';
    setTimeout(() => toast(`Contract size ${bad} ghalat tha, ${inst.id} ka sahi ${inst.contract} laga diya`), onStart ? 1500 : 300);
    if (!onStart && lastData) render(lastData.candles, lastData.source, lastData.offset);
  }
  const contractOdd = () => { const c = parseFloat(settings.contract); return c > 0 && (c < inst.contract / 10 || c > inst.contract * 10); };
  const PLAT = () => PLATFORMS.byId(settings.platform).short;
  // Platform tabs under the header: one tap switches the whole app (order card, steps, lot) to that platform.
  function renderPlatTabs() {
    const br = PLATFORMS.brokerById(settings.broker);
    $('platTabs').innerHTML = PLATFORMS.PLATFORMS.map(p => {
      const na = br.platforms.length && !br.platforms.includes(p.id) && !p.kind.startsWith('binance') && p.id !== 'other';
      return `<button type="button" class="plat-tab${p.id === settings.platform ? ' on' : ''}${na ? ' na' : ''}" data-plat="${p.id}">${esc(p.short)}</button>`;
    }).join('');
    const on = $('platTabs').querySelector('.on'); if (on && on.scrollIntoView) on.scrollIntoView({ block: 'nearest', inline: 'center' });
  }
  function setPlatform(id) {
    settings.platform = PLATFORMS.byId(id).id; store.set('nt_platform', settings.platform);
    if ($('setPlatform')) { $('setPlatform').value = settings.platform; $('setPlatform').dispatchEvent(new Event('change')); }
    renderPlatTabs(); applyMarketUI();
    if (lastData) render(lastData.candles, lastData.source, lastData.offset);
    const br = PLATFORMS.brokerById(settings.broker), p = PLATFORMS.byId(settings.platform);
    toast(p.short + (br.platforms.length && !br.platforms.includes(p.id) && !p.kind.startsWith('binance') && p.id !== 'other' ? ` (${br.name} par shayad nahi milta)` : ': order isi ke hisaab se'));
  }

  const usdPerPoint = price => {
    const c = parseFloat(settings.contract);
    return c > 0 ? c * (inst.usdPerPoint(price) / inst.contract) : inst.usdPerPoint(price);
  };

  // ---------- data ----------
  const MODE = () => GS.modeOf(settings.mode);

  async function fetchBinance(symbol, tf) {
    let all = [], end = null;
    for (let p = 0; p < 4; p++) { // 4000 candles ~ 5.5 months
      const url = `https://data-api.binance.vision/api/v3/klines?symbol=${symbol}&interval=${tf === '15m' ? '15m' : '1h'}&limit=1000` + (end ? '&endTime=' + end : '');
      const res = await fetch(url, { cache: 'no-store' });
      if (!res.ok) throw new Error('Binance ' + res.status);
      const rows = await res.json();
      if (!rows.length) break;
      all = rows.concat(all);
      end = rows[0][0] - 1;
    }
    return all.map(r => ({ t: r[0], o: +r[1], h: +r[2], l: +r[3], c: +r[4] }));
  }

  async function fetchTwelve(symbol, key, tf) {
    const url = `https://api.twelvedata.com/time_series?symbol=${encodeURIComponent(symbol)}&interval=${tf === '15m' ? '15min' : '1h'}&outputsize=5000&timezone=UTC&apikey=${encodeURIComponent(key)}`;
    const res = await fetch(url, { cache: 'no-store' });
    const data = await res.json();
    if (data.status !== 'ok' || !Array.isArray(data.values)) throw new Error('TwelveData: ' + (data.message || 'error'));
    return data.values.slice().reverse().map(v => ({
      t: Date.parse(v.datetime.replace(' ', 'T') + 'Z'), o: +v.open, h: +v.high, l: +v.low, c: +v.close,
    }));
  }

  // Gap between the Binance feed (PAXG) and spot gold. Falls back to the last good value (up to 3 days,
  // e.g. over the weekend when the spot quote is frozen), else null = show the raw feed with a warning.
  async function fetchSpotOffset(m, feedPrice) {
    const key = 'nt_spot_' + m.id;
    try {
      const ctl = new AbortController();
      const tm = setTimeout(() => ctl.abort(), 6000);
      const res = await fetch(MARKETS.SPOT_URL(m.spot), { cache: 'no-store', signal: ctl.signal });
      clearTimeout(tm);
      const off = MARKETS.spotOffset(await res.json(), feedPrice, Date.now());
      if (off != null) { store.set(key, JSON.stringify({ off, t: Date.now() })); return off; }
    } catch { /* fall through to the saved value */ }
    try {
      const saved = JSON.parse(store.get(key, 'null'));
      if (saved && Date.now() - saved.t < 6 * H && isFinite(saved.off)) return saved.off; // older gaps drift too much
    } catch { /* ignore */ }
    return null;
  }

  // Candles for any market. null = this market needs a TwelveData key.
  async function loadFor(m, tf) {
    let candles, source, offset = null;
    if (m.td && settings.key) { candles = await fetchTwelve(m.td, settings.key, tf); source = 'TwelveData ' + m.td; }
    else if (m.binance) {
      candles = await fetchBinance(m.binance, tf); source = 'Binance ' + m.binance;
      if (m.spot) offset = await fetchSpotOffset(m, candles[candles.length - 1].c);
    }
    else return null;
    if (m.closesWeekend) candles = GS.marketCandles(candles);
    if (candles.length < 300) throw new Error('Data kam hai (' + candles.length + ' candles)');
    return { candles, source, offset };
  }

  async function loadCandles() {
    const d = await loadFor(inst, MODE().tf);
    if (!d) throw Object.assign(new Error(`${inst.name} ke liye TwelveData API key chahiye (Settings).`), { needKey: true });
    return d;
  }

  // ---------- all-markets scanner ----------
  // Each market is checked with its best-tested mode (MARKETS pick). Refreshed at most every 5 minutes.
  let scanAt = 0, scanBusy = false;
  function summarize(m, candles, mode) {
    const md = GS.modeOf(mode), now = Date.now(), last = candles.length - 1;
    if (m.closesWeekend && GS.isMarketClosed(now)) return { cls: 'muted', text: 'Market band' };
    const lc = candles[last].t + md.iv > now ? last - 1 : last;
    const ind = GS.computeAll(candles, md.iv);
    const bt = GS.backtest(candles, ind, lc, true, m.cost, mode, MARKETS.optsFor(m));
    const t = bt.trades[bt.trades.length - 1], price = candles[last].c;
    if (t && t.result === 'open') {
      const dir = t.side === 'BUY' ? 1 : -1, r = (price - t.entry) * dir / t.slDist;
      const fresh = !t.tp1Hit && r <= (t.index === lc ? 0.5 : 0.3) && r >= -0.5;
      return fresh ? { cls: t.side.toLowerCase() + ' new', text: `Abhi ${t.side} karein` }
        : { cls: 'open', text: `${t.side} chal rahi ${r >= 0 ? '+' : ''}${fmt(r, 1)}R` };
    }
    const tr = GS.trendAt(ind, candles, lc), htf = ind.htf[lc];
    if (tr === 'up' && htf === 'up') return { cls: 'plan', text: `BUY zone ${Number(ind.e21[lc]).toFixed(m.digits)}` };
    if (tr === 'down' && htf === 'down') return { cls: 'plan', text: `SELL zone ${Number(ind.e21[lc]).toFixed(m.digits)}` };
    return { cls: 'muted', text: 'Intezar (rukh saaf nahi)' };
  }

  async function scan(force) {
    if (scanBusy || (!force && Date.now() - scanAt < 5 * 60 * 1000)) return;
    scanBusy = true; scanAt = Date.now();
    const onBinance = PLATFORMS.byId(settings.platform).kind.startsWith('binance');
    const rows = [];
    for (const m of MARKETS.INSTRUMENTS.filter(x => x.pick)) {
      let s;
      try {
        const d = await loadFor(m, GS.modeOf(m.pick).tf);
        if (!d) s = { cls: 'muted', text: 'TwelveData key chahiye' };
        else s = summarize(m, d.offset != null && !onBinance ? GS.shiftCandles(d.candles, d.offset) : d.candles, m.pick);
      } catch { s = { cls: 'muted', text: 'Data load nahi hua' }; }
      rows.push(`<li data-m="${m.id}" data-mode="${m.pick}"><span><b>${esc(m.name)}</b> <small>${m.id} · ${GS.modeOf(m.pick).name} · ${MARKETS.GRADE_LABEL[MARKETS.grade(m, m.pick)]}</small></span><span class="res ${s.cls}">${esc(s.text)}</span></li>`);
    }
    $('scanList').innerHTML = rows.join('');
    $('scanTime').textContent = 'Update: ' + new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    scanBusy = false;
  }

  // ---------- render ----------
  function render(rawCandles, source, offset) {
    const now = Date.now();
    // MT5 / cTrader / other brokers quote spot gold: shift the PAXG feed onto spot. Binance users trade PAXG itself.
    const plat = PLATFORMS.byId(settings.platform);
    const onBinance = plat.kind.startsWith('binance');
    const fromBinance = source.startsWith('Binance');
    const calibrated = offset != null && fromBinance && !onBinance;
    const base = calibrated ? GS.shiftCandles(rawCandles, offset) : rawCandles;
    // The user's own broker adjustment (Settings → Price ko MT5 se milayein), so levels match their MT5 exactly.
    lastBasePrice = base[base.length - 1].c;
    const badj = onBinance ? 0 : brokerAdj();
    const candles = badj ? GS.shiftCandles(base, badj) : base;
    const last = candles.length - 1;
    const IV = MODE().iv;
    const lastClosed = candles[last].t + IV > now ? last - 1 : last;
    const ind = GS.computeAll(candles, IV);
    const btF = GS.backtest(candles, ind, lastClosed, true, inst.cost, settings.mode, MARKETS.optsFor(inst));
    const btN = GS.backtest(candles, ind, lastClosed, false, inst.cost, settings.mode, MARKETS.optsFor(inst));
    const bt = settings.filter ? btF : btN;
    const price = candles[last].c;
    lastView = { candles, ind, bt, lastClosed };

    // status + banner
    const closed = inst.closesWeekend && GS.isMarketClosed(now);
    const stale = !closed && now - (candles[last].t + IV) > 2 * H;
    mkt = { closed, stale };
    setStatus(closed ? 'closed' : stale ? 'err' : 'live', closed ? 'Market band' : stale ? 'Data purana' : 'Live');
    showBanner(closed ? 'Market abhi band hai (weekend). Naye signal market khulne par aayenge.'
      : stale ? 'Data ' + Math.round((now - candles[last].t) / H) + ' ghante purana hai. Internet ya data source check karein.' : '', stale);

    // hero
    $('price').textContent = fmtP(price);
    const ref = candles[Math.max(0, last - 24)].c;
    const ch = (price - ref) / ref * 100;
    $('change').innerHTML = `<span class="${ch >= 0 ? 'up' : 'down'}">${ch >= 0 ? '▲' : '▼'} ${fmt(Math.abs(ch))}%</span> 24h`;
    lastSource = source;
    // Price label follows the chosen platform. Binance is only the price feed; MT5 users see the market name, not "Binance".
    const time = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const proxy = fromBinance && !onBinance && !calibrated; // raw feed shown to a broker user
    $('source').textContent = (onBinance && fromBinance ? source : inst.id + (badj ? ' · aapke MT5 ke mutabiq' : calibrated ? ' spot' : ' live')) + ' · ' + time;
    $('priceNote').textContent = badj
      ? `Aapke MT5 ke hisaab se milayi gayi (${badj >= 0 ? '+' : ''}${fmtP(badj)}). Farq lage to Settings mein dobara milayein.`
      : calibrated
      ? `Asal gold (spot) price. Aapke MT5 se thora farq ho to Settings → "Price ko MT5 se milayein".`
      : proxy
        ? (inst.spot ? `Asal gold price abhi nahi mil saki. Ye PAXG price hai jo ${plat.short} se kuch dollar alag hoti hai. SL/TP ka faasla apni entry par lagayein.`
          : `${plat.short} ki price is se thori alag ho sakti hai. SL/TP ka faasla apni entry par lagayein.`)
        : '';
    $('priceNote').hidden = !(badj || calibrated || proxy);

    // market stats
    const trend = GS.trendAt(ind, candles, lastClosed);
    $('mTrend').textContent = { up: 'Up ↑', down: 'Down ↓', side: 'Sideways', unknown: '—' }[trend];
    $('mHtf').textContent = { up: 'Up ↑', down: 'Down ↓' }[ind.htf[lastClosed]] || '—';
    $('mRsi').textContent = fmt(ind.rsi[lastClosed], 1);
    $('mAtr').textContent = fmtP(ind.atr[lastClosed]);

    renderSignal(candles, ind, bt, lastClosed, price, trend);
    renderAnalysis(candles, ind, lastClosed, price, trend);
    renderScanner(candles, ind, lastClosed);
    renderSessions(); renderNews(); renderJournal(candles); renderMonths(bt); renderMyTrades(price); checkPriceAlerts(price); renderSkillLive();
    renderCalls(candles, ind, lastClosed);
    loadTech();
    drawChart();
    renderReport(candles, btF, btN, lastClosed);
    renderHome(price);
  }

  function renderSignal(candles, ind, bt, lastClosed, price, trend) {
    const card = $('signalCard');
    card.classList.remove('buy', 'sell', 'wait');
    const lastTrade = bt.trades[bt.trades.length - 1];
    const active = lastTrade && lastTrade.result === 'open' ? lastTrade : null;

    if (!active) {
      const tt = trendTrade(ind, lastClosed, price, trend) || pendingTrade(ind, lastClosed, price);
      if (tt) { showTrade(tt, lastClosed, price, true); return; }
      card.classList.add('wait');
      shown = null; $('shortTerm').hidden = true;
      $('signalText').textContent = 'TRADE NAHI';
      $('signalChip').textContent = 'Intezar';
      $('quality').textContent = '';
      $('tradeBox').hidden = true;
      $('mt5Card').hidden = true;
      const raw = GS.signalAt(ind, candles, lastClosed, settings.mode, MARKETS.optsFor(inst));
      const rejected = raw && settings.filter && !raw.passed;
      renderAction(marketPlan(ind, candles, lastClosed, price, trend, rejected ? raw : null));
      if (rejected) {
        $('signalNote').textContent = `${raw.side} signal bana lekin filter ne reject kar diya (fake ho sakta hai). Trade na lein.`;
        renderChecks(raw.checks);
      } else {
        $('signalNote').textContent = trend === 'side' ? 'Market sideways hai. Abhi trade na lein.'
          : trend === 'up' ? 'Uptrend hai. BUY setup ka intezar karein.'
          : trend === 'down' ? 'Downtrend hai. SELL setup ka intezar karein.' : 'Setup ka intezar karein.';
        $('checks').hidden = true;
      }
      return;
    }

    const dir = active.side === 'BUY' ? 1 : -1;
    const progR = (price - active.entry) * dir / active.slDist;
    const tt = trendTrade(ind, lastClosed, price, trend) || pendingTrade(ind, lastClosed, price);
    // A running signal that can no longer be entered gives way to the always-on trend trade.
    if (tt && lateReason(active, active.index === lastClosed, progR)) { showTrade(tt, lastClosed, price, true); maybeNotify(active); return; }
    showTrade(active, lastClosed, price, false);
  }

  // Strength meter (0-100%): how many of the 7 checks agree with the 4H trend. Tested buckets: 6-7 good,
  // 4-5 weak, 0-3 avoid (see GS.strengthAt).
  function strengthText(st) {
    const side = st.dir > 0 ? 'BUY' : 'SELL';
    return st.score === 7 ? `${side}: bahut mazboot (7/7). Laga do.`
      : st.score === 6 ? `${side}: mazboot (6/7). Laga sakte hain.`
      : st.score >= 4 ? `${side} ki taraf jhukao, lekin kamzor (${st.score}/7). Intezar karein ya pending order.`
      : `Rukh kamzor (${st.score}/7). Trade na karein.`;
  }
  function renderMeter(st) {
    lastStrength = st;
    const el = $('meter');
    if (!st || mkt.closed || mkt.stale || (shown && !shown.isTrend)) { el.hidden = true; return; }
    const side = st.dir > 0 ? 'BUY' : 'SELL', cls = st.score >= 6 ? (st.dir > 0 ? 'buy' : 'sell') : st.score >= 4 ? 'mid' : 'low';
    const word = st.score >= 6 ? 'LAGA DO' : st.score >= 4 ? 'INTEZAR' : 'TRADE NAHI';
    el.className = 'meter ' + cls;
    el.innerHTML = `<div class="meter-top"><span>${side} taqat</span><b>${st.pct}%</b><em>${word}</em></div>
      <div class="meter-bar"><i style="width:${st.pct}%"></i></div>
      <div class="meter-dots">${st.factors.map(f => `<span class="${f.ok ? 'ok' : ''}" title="${esc(f.label)}"></span>`).join('')}</div>`;
    el.hidden = false;
  }

  // Plain-language chart + market analysis shown under the trade card.
  function renderAnalysis(candles, ind, i, price, trend) {
    const htf = ind.htf[i], r = ind.rsi[i], a = ind.atr[i], tf = MODE().tf;
    const per = Math.round(24 * H / MODE().iv);                  // candles in 24h
    const win = candles.slice(Math.max(0, i - 39), i + 1), day = candles.slice(Math.max(0, i - per + 1), i + 1);
    const hi = Math.max(...win.map(c => c.h)), lo = Math.min(...win.map(c => c.l));
    const atrs = ind.atr.slice(Math.max(0, i - 30 * per), i + 1).filter(x => x != null);
    const atrAvg = atrs.reduce((s, x) => s + x, 0) / atrs.length;
    const w = t => ({ up: 'upar ↑', down: 'neeche ↓', side: 'sideways ↔', unknown: '—' }[t] || '—');
    const pos = (p, e, n) => `${p > e ? 'upar' : 'neeche'} (${n} ${fmtP(e)})`;
    const mom = r >= 70 ? 'bahut zyada khareedari (overbought), upar ki taraf thakan ho sakti hai'
      : r >= 55 ? 'khareedar mazboot hain' : r > 45 ? 'barabar, koi taraf mazboot nahi'
      : r > 30 ? 'bechne wale mazboot hain' : 'bahut zyada bikwali (oversold), neeche ki taraf thakan ho sakti hai';
    const vol = a / atrAvg;
    const dir = trend === 'up' && htf === 'up' ? 1 : trend === 'down' && htf === 'down' ? -1 : 0;
    const right = dir && (price - ind.e21[i]) * dir >= 0;
    const st = GS.strengthAt(ind, candles, i, price);
    renderMeter(st);
    const verdict = !st ? 'Data kam hai.' : strengthText(st);
    $('analysisChecks').innerHTML = st ? `<li class="ok">4H trend ${st.dir > 0 ? 'upar' : 'neeche'} (bunyaad)</li>` + st.factors.map(f => `<li class="${f.ok ? '' : 'bad'}">${esc(f.label)}</li>`).join('') : '';
    $('analysis').innerHTML = [
      `<li><span>Rukh (${tf})</span><b>${w(trend)}</b><small>EMA50 ${ind.e50[i] > ind.e200[i] ? '>' : '<'} EMA200, price EMA200 se ${price > ind.e200[i] ? 'upar' : 'neeche'}</small></li>`,
      `<li><span>Bara rukh (4H)</span><b>${w(htf)}</b><small>4H candles ka EMA50</small></li>`,
      `<li><span>Momentum (RSI ${fmt(r, 0)})</span><b>${r >= 50 ? 'Khareedar' : 'Bechne wale'}</b><small>${mom}</small></li>`,
      `<li><span>Raftaar (ATR ${fmtP(a)})</span><b>${vol > 1.3 ? 'Tez' : vol < 0.75 ? 'Dheemi' : 'Normal'}</b><small>Pichle 30 din ki average se ${fmt(Math.abs(vol - 1) * 100, 0)}% ${vol >= 1 ? 'zyada' : 'kam'}${vol > 1.3 ? ': SL door hoga, lot chhota rakhein' : ''}</small></li>`,
      `<li><span>Resistance / Support</span><b>${fmtP(hi)} / ${fmtP(lo)}</b><small>Pichli 40 candles ka high / low. 24h range: ${fmtP(Math.min(...day.map(c => c.l)))} – ${fmtP(Math.max(...day.map(c => c.h)))}</small></li>`,
      `<li><span>Moving averages</span><b>Price ${price > ind.e21[i] ? 'EMA21 se upar' : 'EMA21 se neeche'}</b><small>${pos(price, ind.e50[i], 'EMA50')}, ${pos(price, ind.e200[i], 'EMA200')}</small></li>`,
    ].join('');
    $('analysisVerdict').textContent = verdict;
    $('analysisVerdict').className = 'analysis-verdict ' + (!st || st.score < 6 ? 'muted' : st.dir > 0 ? 'buy' : 'sell');
  }

  // Shows a trade (a strategy signal, or the always-on trend trade) with levels, MT5 order and steps.
  function showTrade(active, lastClosed, price, isTrend) {
    const card = $('signalCard');
    shown = { t: active, isTrend, market: inst.id, mode: settings.mode };
    setTimeout(updateShortTerm, 0);
    const dir = active.side === 'BUY' ? 1 : -1;
    const isNew = active.index === lastClosed;
    const progR = (price - active.entry) * dir / active.slDist;
    card.classList.add(active.side.toLowerCase());
    $('signalText').textContent = active.pending ? active.side + ' STOP' : active.side;
    $('quality').textContent = active.pending ? '⭐ Pending order' : isTrend ? '⭐⭐ Trend trade'
      : settings.mode === 'safe' ? '⭐⭐⭐ Mazboot signal' : '⭐⭐⭐ Signal';
    $('signalChip').textContent = active.pending ? 'PENDING ORDER' : isTrend ? 'TREND TRADE' : isNew ? 'NAYA SIGNAL' : active.tp1Hit ? 'TP1 HIT' : 'TRADE CHAL RAHI';
    $('signalNote').textContent = active.pending ? `Pending order abhi ${PLAT()} mein lagayein. Price ${fmtP(active.entry)} tak aayi to ${active.side} khud khulega (${active.pendingHours} ghante valid).` : isTrend ? `Abhi market price par ${active.side} lagayein · ${MODE().tf} aur 4H trend dono ${dir > 0 ? 'upar ↑' : 'neeche ↓'}` : 'Signal: ' + fmtTime(active.time + MODE().iv) + ` (${MODE().tf} candle close)` + (active.kind === 'pullback' ? ' · Pullback entry' : active.kind === 'breakout' ? ' · Breakout entry' : '');

    const order = PLATFORMS.orderFor(settings.platform, inst, active, {
      balance: settings.balance, riskPct: settings.risk, usdPerPoint: usdPerPoint(price), price, symbol: PLATFORMS.symbolFor(settings.broker, inst),
    });
    // P/L uses the platform's size; if the market isn't on this platform, fall back to MT5 lots for the estimate.
    const sized = order.available ? order : PLATFORMS.orderFor('mt5', inst, active, { balance: settings.balance, riskPct: settings.risk, usdPerPoint: usdPerPoint(price), price, symbol: PLATFORMS.symbolFor(settings.broker, inst) });
    const riskUsd = sized.risk.usd;
    $('pnl').hidden = isTrend || !!active.pending;
    $('pnl').innerHTML = `Abhi: <b class="${progR >= 0 ? 'up' : 'down'}">${progR >= 0 ? '+' : ''}${fmt(progR, 2)}R</b> · ${money(progR * riskUsd)} (${esc(sized.sizeText)})`;

    // At a glance: the four numbers needed to place the trade, each with Copy.
    const cell = (cls, label, id, v, sub) => `<div class="${cls}"><span>${label}</span><b id="${id}">${v}</b>${sub ? `<small>${sub}</small>` : ''}<button class="copy" data-copy="${id}" type="button">Copy</button></div>`;
    $('quick').innerHTML =
      cell('', active.pending ? 'Stop price' : 'Entry', 'qE', fmtP(active.entry), active.pending ? `Abhi ${fmtP(price)}` : isTrend ? 'Market price' : `Signal ki entry · abhi ${fmtP(price)}`) +
      cell('', 'Lot', 'qL', esc(sized.sizeText).replace(' lot', ''), `Risk ${money(riskUsd)}`) +
      cell('sl', 'Stop Loss', 'qS', fmtP(active.sl), `${pips(active.slDist)} pips · -${money(riskUsd)}`) +
      cell('tp', 'Take Profit', 'qT', fmtP(active.tp2), `${pips(active.slDist * GS.CONFIG.TARGET_R)} pips · +${money(riskUsd * GS.CONFIG.TARGET_R)}`);
    if (shown) { shown.lotText = sized.sizeText; shown.riskUsd = riskUsd; }
    $('quickLine').innerHTML = `TP1 <b>${fmtP(active.tp1)}</b> par aadha band karein, phir SL entry par · Risk ${fmt(riskUsd / settings.balance * 100, 1)}% of balance`
      + (sized.risk.tooBig ? ` <span class="bad">· sab se chhota size (${esc(sized.sizeText)}) bhi aapke ${fmt(settings.risk, 1)}% risk se zyada hai</span>` : '')
      + (contractOdd() || (sized.size > 5 && (!sized.platform || sized.platform.kind === 'mt'))
        ? `<br><span class="bad">⚠ Lot ${esc(sized.sizeText)} bahut bara lag raha hai. Settings → Advanced → <b>Contract size</b> check karein (abhi ${settings.contract || inst.contract}, ${inst.name} ka aam ${inst.contract}). Shak ho to khali chhor dein.</span>` : '');
    // Honest odds (measured 2026-12: ~1000 gold trades, 2.5y PAXG + 2.4y GC, same SL/TP rules).
    $('quickLine').innerHTML += `<div class="truth">📊 <b>Sach:</b> pichle 2.5 saal mein ${inst.id === 'XAUUSD' ? '' : '(gold par napa) '}aisi 10 trades mein se
      sirf <b>2-3 bare TP</b> tak gayin, <b>~6 SL</b> par band huin, baqi 3 din baad. <b>5 TP1 tak</b> pohanchin: isi liye TP1 par aadha band + SL entry par zaroor karein.
      Rukh ka andaza ~50% sahi hota hai; faida sirf is liye ke jeet loss se 3 guna bari hai.</div>`;
    renderLotCalc(active, price, sized);
    $('tradeBox').hidden = false;
    renderChecks(isTrend || settings.filter ? active.checks : null);

    renderOrder(order);

    const late = isTrend ? '' : lateReason(active, isNew, progR);
    renderAction({ kind: late ? 'late' : 'enter', why: late, t: active, dir, order, riskUsd, trend: isTrend });
    if (!isTrend) maybeNotify(active);
  }

  // Plain-language instructions: can a newcomer still enter this signal right now? '' = yes.
  // Lot (volume) explained: how the lot was computed from balance x risk% and the SL distance,
  // plus the right lot for common balances, so the user never sizes a trade by guesswork.
  function renderLotCalc(t, price, sized) {
    const perLot = usdPerPoint(price);             // $ per 1.00 price move on 1.00 lot
    const per001 = perLot * 0.01 * t.slDist;        // $ lost at SL with 0.01 lot
    const budget = settings.balance * settings.risk / 100;
    const lotFor = (bal, pct) => Math.floor(bal * pct / 100 / (t.slDist * perLot) * 100 + 1e-9) / 100;
    const minBal = Math.ceil(per001 / (settings.risk / 100));
    const isMt = !sized.platform || ['mt', 'ctrader', 'other', 'tv', 'dx', 'match'].includes(sized.platform.kind);
    $('lotSum').textContent = isMt ? `Lot (volume) kitna rakhein? Aapke liye: ${sized.sizeText}` : `Size kitna rakhein? Aapke liye: ${sized.sizeText}`;
    const rows = [500, 1000, 2000, 5000, 10000, 25000].map(b => {
      const l = lotFor(b, settings.risk);
      return `<tr${b === settings.balance ? ' class="me"' : ''}><td>$${b.toLocaleString('en-US')}</td><td>${l > 0 ? l.toFixed(2) : '<span class="bad">Trade na lein</span>'}</td><td>${l > 0 ? money(l * t.slDist * perLot) : money(per001) + '+'}</td></tr>`;
    }).join('');
    $('lotCalc').innerHTML = `
      <p class="lot-why">Aapka balance <b>${money(settings.balance)}</b> × risk <b>${fmt(settings.risk, 1)}%</b> = har trade par zyada se zyada <b>${money(budget)}</b> ka nuqsan.
      Is trade ka SL <b>${fmtP(t.slDist)}</b> door hai, is liye <b>0.01 lot</b> par SL hit hone se <b>${money(per001)}</b> ka nuqsan hoga.</p>
      ${sized.risk.tooBig
        ? `<p class="lot-warn">⚠ Aapke balance ke liye ye trade <b>bari</b> hai: sab se chhota lot (0.01) bhi ${money(per001)} ka risk hai, jo aapke ${fmt(settings.risk, 1)}% (${money(budget)}) se zyada hai. Behtar hai ye trade chhor dein, ya kam se kam <b>${money(minBal)}</b> balance par lein. Volume <b>0.01 se zyada hargiz na</b> rakhein.</p>`
        : `<p class="lot-ok">✅ Is trade ke liye sahi volume: <b>${sized.sizeText}</b> (nuqsan ho to ~${money(sized.risk.usd)}, TP par munafa ~${money(sized.risk.usd * GS.CONFIG.TARGET_R)}). Is se zyada na rakhein.</p>`}
      <table class="bt lot-table"><thead><tr><th>Balance</th><th>Lot (${fmt(settings.risk, 1)}% risk)</th><th>SL par nuqsan</th></tr></thead><tbody>${rows}</tbody></table>
      <p class="fine">Formula: lot = (balance × risk%) ÷ (SL ka faasla × ${perLot.toLocaleString('en-US')}), neeche 0.01 tak round. Balance aur risk Settings mein badlein (abhi ${money(settings.balance)}, ${fmt(settings.risk, 1)}%). Naye trader ke liye 1% ya kam behtar hai.</p>`;
  }

  // ---------- technical summary (Investing.com style) + daily pivots ----------
  // Own data: 15m and 1H (one Binance page each); 4H and Daily are built from the 1H candles.
  function bucket(c, ms) {
    const out = [];
    for (const k of c) {
      const b = Math.floor(k.t / ms), l = out[out.length - 1];
      if (l && l.b === b) { l.h = Math.max(l.h, k.h); l.l = Math.min(l.l, k.l); l.c = k.c; l.n++; }
      else out.push({ b, t: b * ms, o: k.o, h: k.h, l: k.l, c: k.c, n: 1 });
    }
    return out;
  }
  function votes(c) {
    const cl = c.map(x => x.c), p = cl[cl.length - 1];
    let buy = 0, sell = 0;
    for (const n of [9, 21, 50, 100, 200]) {
      if (cl.length < n + 1) continue;
      const e = GS.ema(cl, n)[cl.length - 1];
      if (p > e) buy++; else sell++;
    }
    const r = GS.rsi(cl, 14)[cl.length - 1];
    if (r > 55) buy++; else if (r < 45) sell++;
    const e9 = GS.ema(cl, 9), e21 = GS.ema(cl, 21);
    if (e9[cl.length - 1] > e21[cl.length - 1]) buy++; else sell++;
    const net = buy - sell;
    const label = net >= 5 ? ['Strong Buy', 'Zor se khareedo', 'sbuy'] : net >= 2 ? ['Buy', 'Khareedo', 'buy'] : net <= -5 ? ['Strong Sell', 'Zor se becho', 'ssell'] : net <= -2 ? ['Sell', 'Becho', 'sell'] : ['Neutral', 'Barabar', 'neutral'];
    return { buy, sell, label, rsi: r };
  }
  async function loadTech(force) {
    if (!inst.binance || (inst.td && settings.key)) { $('techBody').innerHTML = '<tr><td colspan="4" class="muted">Is market ke liye summary abhi nahi (sirf Binance data wali markets).</td></tr>'; tech = null; return; }
    if (!force && techFor === inst.id && Date.now() - techAt < 5 * 60 * 1000) { renderTech(); return; }
    techAt = Date.now(); techFor = inst.id;
    try {
      const get = async iv => (await (await fetch(`https://data-api.binance.vision/api/v3/klines?symbol=${inst.binance}&interval=${iv}&limit=1000`, { cache: 'no-store' })).json())
        .map(r => ({ t: r[0], o: +r[1], h: +r[2], l: +r[3], c: +r[4] }));
      let [m15, h1] = await Promise.all([get('15m'), get('1h')]);
      if (inst.closesWeekend) { m15 = GS.marketCandles(m15); h1 = GS.marketCandles(h1); }
      tech = { m15, h1, h4: bucket(h1, 4 * H), d1: bucket(h1, 24 * H) };
    } catch { tech = null; }
    renderTech(); renderHome();
  }
  function priceAdj() { // spot gap + the user's broker gap, same as the main view
    const onBinance = PLATFORMS.byId(settings.platform).kind.startsWith('binance');
    return onBinance || !lastData ? 0 : (lastData.offset || 0) + brokerAdj();
  }
  // The 15m summary against the trade on screen: tell the user the market is bouncing against the trade.
  function updateShortTerm() {
    const el = $('shortTerm');
    if (!tech || !tech.rows || !shown || shown.market !== inst.id) { el.hidden = true; return; }
    const s15 = tech.rows[0].v.label[2], h1 = tech.rows[1].v.label[2], side = shown.t.side;
    const against = side === 'SELL' ? /buy/.test(s15) : /sell/.test(s15);
    if (!against) { el.hidden = true; return; }
    const w = side === 'SELL' ? 'upar' : 'neeche';
    el.textContent = `Abhi 15 minute par market ${w} ja rahi hai${(side === 'SELL' ? /buy/.test(h1) : /sell/.test(h1)) ? ' (1 ghante par bhi)' : ''}. Ye bare ${side === 'SELL' ? 'downtrend' : 'uptrend'} mein chhoti wapsi hai: ${shown.t.pending ? 'pending order tabhi chalega jab price wapas mude' : `entry ke liye 15 min ke wapas ${side === 'SELL' ? 'neeche' : 'upar'} mudne ka intezar behtar hai`}.`;
    el.hidden = false;
  }

  function renderTech() {
    if (!tech) return;
    const rows = [['15 min', tech.m15], ['1 ghanta', tech.h1], ['4 ghante', tech.h4], ['Daily', tech.d1]].map(([n, c]) => ({ n, v: votes(c) }));
    tech.rows = rows;
    $('techBody').innerHTML = rows.map(r => `<tr><td>${r.n}</td><td class="tv ${r.v.label[2]}"><b>${r.v.label[0]}</b><small>${r.v.label[1]}</small></td><td>${r.v.buy}</td><td>${r.v.sell}</td></tr>`).join('');
    $('techTime').textContent = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    updateShortTerm();
    // classic pivots from the last COMPLETED day
    // last COMPLETED full trading day (skips today and short stubs like Sunday's 2-hour open)
    const d = tech.d1, prev = d.slice(0, -1).reverse().find(x => x.n >= 12) || null;
    if (!prev) return;
    const adj = priceAdj(), Hd = prev.h + adj, Ld = prev.l + adj, Cd = prev.c + adj, P = (Hd + Ld + Cd) / 3;
    const lv = [['R3', Hd + 2 * (P - Ld)], ['R2', P + (Hd - Ld)], ['R1', 2 * P - Ld], ['Pivot', P], ['S1', 2 * P - Hd], ['S2', P - (Hd - Ld)], ['S3', Ld - 2 * (Hd - P)]];
    const now = parseFloat($('price').textContent) || (tech.h1[tech.h1.length - 1].c + adj);
    let near = 0; lv.forEach((x, k) => { if (Math.abs(x[1] - now) < Math.abs(lv[near][1] - now)) near = k; });
    tech.pivots = lv; tech.price = now;
    const all = lv.map((x, k) => ({ n: x[0], v: x[1], k })).concat([{ n: 'Abhi', v: now, k: -1 }]).sort((a, b) => b.v - a.v);
    $('pivots').innerHTML = all.map(x => x.k < 0
      ? `<li class="now"><span>Abhi</span><b>${fmtP(now)}</b><small>price</small></li>`
      : `<li class="${x.n[0] === 'R' ? 'r' : x.n[0] === 'S' ? 's' : 'p'}${x.k === near ? ' near' : ''}"><span>${x.n}</span><b>${fmtP(x.v)}</b><small>${x.v > now ? '+' : ''}${fmtP(x.v - now)}</small></li>`).join('');
  }

  // ---------- Home: one short status block ----------
  // Simple tab: only "Trade lo / Mat lo" and the four numbers.
  function renderSimple() {
    const t = shown && shown.market === inst.id ? shown.t : null;
    const late = t && !shown.isTrend && $('actionBox').classList.contains('late');
    const v = $('smVerdict'), g = $('smGrid');
    if (!t || late || mkt.closed) {
      v.textContent = '⛔ MAT LO'; v.className = 'simple-verdict no';
      $('smSub').textContent = mkt.closed ? 'Market band hai.' : 'Abhi koi trade nahi. App alarm se batayegi.';
      g.innerHTML = ''; return;
    }
    v.textContent = `✅ TRADE LO · ${t.pending ? t.side + ' STOP' : t.side}`;
    v.className = 'simple-verdict ' + (t.side === 'BUY' ? 'buy' : 'sell');
    $('smSub').textContent = t.pending ? PLAT() + ' mein pending order lagayein' : PLAT() + ' mein abhi market order lagayein' + ' · 10 mein se ~2-3 trades hi bare TP tak jaati hain, TP1 par aadha band karein';
    const c = (l, id, val, cls) => `<div class="${cls || ''}"><span>${l}</span><b id="${id}">${val}</b><button class="copy" data-copy="${id}" type="button">Copy</button></div>`;
    g.innerHTML = c('Entry', 'smE', fmtP(t.entry)) + c('Lot', 'smL', esc((shown.lotText || '0.01').replace(' lot', ''))) + c('Stop Loss', 'smS', fmtP(t.sl), 'sl') + c('Take Profit', 'smT', fmtP(t.tp2), 'tp');
  }

  function renderHome(price) {
    renderSimple();
    const items = [];
    // 1) the user's own open trade
    const open = [];
    for (const j of open) {
      const dir = j.side === 'BUY' ? 1 : -1, p = parseFloat($('price').textContent);
      const r = isFinite(p) ? (p - j.entry) * dir / j.slDist : null;
      items.push(`<li><span>Aapki trade</span><b class="${r == null ? '' : r >= 0 ? 'up' : 'down'}">${j.side} ${fmtP(j.entry)}${j.status === 'pending' ? ' (pending)' : r == null ? '' : ` · ${r >= 0 ? '+' : ''}${fmt(r, 1)}R (${r * j.riskUsd >= 0 ? '+' : ''}${money(r * j.riskUsd)})`}</b><small>SL ${fmtP(j.sl)} · TP ${fmtP(j.tp2)}</small></li>`);
    }
    // 2) next big news
    const now = Date.now(), nx = newsEvents.find(e => e.t > now - 30 * 60 * 1000);
    if (nx) {
      const m = Math.round((nx.t - now) / 60000);
      items.push(`<li><span>Agli bari khabar</span><b class="${m < 60 ? 'down' : ''}">${esc(nx.title)}</b><small>${pkt(nx.t)} · ${m < 0 ? 'abhi guzri' : m < 60 ? m + ' min baad' : m < 1440 ? Math.round(m / 60) + ' ghante baad' : Math.round(m / 1440) + ' din baad'}</small></li>`);
    }
    // 3) nearest support / resistance
    if (tech && tech.pivots) {
      const p = tech.price, above = tech.pivots.filter(x => x[1] > p).sort((a, b) => a[1] - b[1])[0], below = tech.pivots.filter(x => x[1] < p).sort((a, b) => b[1] - a[1])[0];
      if (above && below) items.push(`<li><span>Qareebi levels</span><b>Upar ${fmtP(above[1])} · Neeche ${fmtP(below[1])}</b><small>Upar ${above[0]} (rukawat) · neeche ${below[0]} (sahara)</small></li>`);
    }
    if (scanSummary) items.push(`<li><span>Chart scanner</span><b>${esc(scanSummary)}</b><small>Tafseel: Analysis tab</small></li>`);
    // 4) last 30 days of app signals
    const sum = $('recentSum').textContent;
    if (sum) items.push(`<li><span>App ka record</span><b>${esc(sum.replace('Pichle 30 din: ', ''))}</b><small>Pichle 30 din (loss samait)</small></li>`);
    $('homeInfo').innerHTML = items.join('');
    // outlook sentence
    const st = lastStrength, rows = tech && tech.rows;
    const big = rows ? `Bara rukh (4H: ${rows[2].v.label[0]}, Daily: ${rows[3].v.label[0]})` : '';
    $('outlook').innerHTML = mkt.closed ? 'Market band hai. Khulne par app khud update hogi.'
      : !st ? 'Analysis load ho raha hai…'
      : st.score < 4
        ? `<b>${inst.name}</b> ka rukh abhi saaf nahi: alag timeframes alag taraf ishara kar rahe hain. ${big ? big + '. ' : ''}App ka faisla: <b>Trade na karein, intezar.</b>`
        : `<b>${inst.name}</b> ${st.score >= 6 ? '' : 'halka sa '}${st.dir > 0 ? 'upar ↑' : 'neeche ↓'} ki taraf hai. ${big ? big + '. ' : ''}App ka faisla: <b>${strengthText(st)}</b>`;
  }

  // ---------- chart scanner: patterns on the last 3 closed candles + the trend view ----------
  let scanSummary = '';
  function renderScanner(candles, ind, lc) {
    $('scanTf').textContent = MODE().tf + ' candles';
    const found = [];
    for (let i = lc; i > lc - 3 && i > 0; i--) for (const key of GS.scanPatterns(ind, candles, i)) {
      if (found.some(f => f.key === key)) continue;
      found.push({ key, ago: lc - i, t: candles[i].t, ...GS.PATTERNS[key] });
    }
    $('patternList').innerHTML = found.length ? found.map(f => {
      const w = f.dir > 0 ? 'upar ↑' : f.dir < 0 ? 'neeche ↓' : 'koi taraf nahi';
      const trust = f.dir === 0 ? 'Is ka matlab: market be-faisla hai.' : f.hit >= 53.5 ? `Purane data mein ${fmt(f.hit, 0)}% dafa sahi (halka sa asar).` : `Purane data mein sirf ${fmt(f.hit, 0)}% dafa sahi: is par bharosa na karein.`;
      return `<li><span><b>${f.dir > 0 ? '🟢' : f.dir < 0 ? '🔴' : '⚪'} ${esc(f.name)}</b><small>${f.ago === 0 ? 'Abhi wali candle' : f.ago + ' candle pehle'} · ishara: ${w}. ${trust}</small></span><span class="res ${f.dir > 0 ? 'win' : f.dir < 0 ? 'loss' : 'muted'}">${f.dir === 0 ? '—' : fmt(f.hit, 0) + '%'}</span></li>`;
    }).join('') : '<li class="muted">Pichli 3 candles mein koi khaas pattern nahi.</li>';
    const st = GS.strengthAt(ind, candles, lc, candles[candles.length - 1].c);
    const bulls = found.filter(f => f.dir > 0).length, bears = found.filter(f => f.dir < 0).length;
    let verdict;
    if (!st) verdict = 'Data kam hai.';
    else if (st.score < 4) verdict = `<b>Andaza: koi saaf rukh nahi</b><small>Trend kamzor (${st.score}/7). Is waqt upar ya neeche ka andaza sikke jaisa hai.</small>`;
    else verdict = `<b class="${st.dir > 0 ? 'up' : 'down'}">Andaza (agle ~24 ghante): ${st.dir > 0 ? 'UPAR ↑' : 'NEECHE ↓'}</b><small>Trend ${st.score}/7 is taraf hai. Imaandari se: purane data mein aisa andaza ~52% dafa sahi nikla, lekin jab sahi nikla to chaal bari thi (avg ~0.6 ATR). Isi liye app SL ke saath, jeet 3 guna rakh kar trade deti hai.${bulls + bears ? ` Patterns: ${bulls} upar, ${bears} neeche.` : ''}</small>`;
    $('scanVerdict').innerHTML = verdict;
    scanSummary = !st ? '' : st.score < 4 ? 'koi saaf rukh nahi' : `${st.dir > 0 ? 'upar' : 'neeche'} ka andaza (kamzor yaqeen ~52%)${found.length ? ', ' + found.length + ' pattern' : ''}`;
  }

  // ================= SKILLS TAB (11 trader skills) =================
  const SK_SETUP = { breakout_20d: 'Breakout (20 din ka high)', bull_flag: 'Bull flag', reclaim_ma20: '20-din average ke upar wapas', oversold: 'Oversold (RSI < 30)', oversold_bounce: 'Oversold se uchhal', orb: 'Opening range breakout' };
  async function loadSkills() {
    const get = async f => { try { const r = await fetch('skills/out/' + f + '?t=' + Date.now(), { cache: 'no-store' }); return r.ok ? (f.endsWith('.json') ? r.json() : r.text()) : null; } catch { return null; } };
    const [sc, nw, pe, an, up] = await Promise.all([get('scanner.json'), get('news.json'), get('pelosi.json'), get('analyst.json'), get('updated.txt')]);
    if (up) $('skUpdated').textContent = 'Cloud update: ' + fmtTime(Date.parse(up.trim()));
    $('skIndex').innerHTML = ['scanner', 'news', 'entry', 'exit', 'budget', 'timemachine', 'risk', 'broker', 'alerts', 'analyst', 'pelosi']
      .map((n, k) => `<button class="sk-chip" data-sk="${n}" type="button">${k + 1}. ${n}</button>`).join('');
    // 1 scanner
    if (sc && sc.hits) {
      const gold = ['GC=F', 'GLD', 'IAU', 'NEM', 'GDX', 'RGLD', 'CDE'];
      $('skScanner').innerHTML = (sc.hits.length ? sc.hits.map(h => `<li><span><b>${esc(h.symbol)}</b>${gold.includes(h.symbol) ? ' <small class="gold-tag">gold</small>' : ''} <small>${h.setups.map(x => esc(SK_SETUP[x] || x)).join(', ')}</small></span><span class="res plan">${fmt(h.price, 2)}<small>RSI ${fmt(h.rsi, 0)}</small></span></li>`).join('')
        : '<li class="muted">Is scan mein koi setup nahi mila.</li>')
        + `<li class="muted">${sc.scanned} charts scan hue · ${esc(sc.as_of || '')}</li>`;
    } else $('skScanner').innerHTML = '<li class="muted">Scanner ka data abhi nahi aaya.</li>';
    // 2 news
    if (nw && nw.items) {
      $('skMoves').innerHTML = (nw.moves || []).map(m => `<span class="${m.pct >= 0 ? 'up' : 'down'}">${esc(m.ticker)} ${m.pct >= 0 ? '+' : ''}${fmt(m.pct, 2)}%</span>`).join('');
      const goldFirst = nw.items.slice().sort((x, y) => ((y.touches || []).some(t => /GC=F|GLD|IAU|GDX|NEM|RGLD|CDE/.test(t)) - (x.touches || []).some(t => /GC=F|GLD|IAU|GDX|NEM|RGLD|CDE/.test(t))) || (Date.parse(y.time) - Date.parse(x.time)));
      $('skNews').innerHTML = goldFirst.slice(0, 12).map(i => `<li><span><a href="${esc(i.link)}" target="_blank" rel="noopener"><b>${esc(i.title)}</b></a><small>${esc((i.touches || [i.ticker]).join(', '))} · ${fmtTime(Date.parse(i.time))} · ${esc(i.source || '')}</small></span></li>`).join('') || '<li class="muted">Koi khabar nahi.</li>';
    } else $('skNews').innerHTML = '<li class="muted">News ka data abhi nahi aaya.</li>';
    // 10 analyst
    $('skAnalyst').innerHTML = !an ? 'Data abhi nahi aaya.' : an.error ? `<span class="bad">Analyst nahi chal saka:</span> <small>${esc(String(an.error).slice(-200))}</small>` : an.needs_user_agent
      ? 'SEC (US government) har request ke saath naam aur email maangta hai. GitHub → repo Settings → Secrets and variables → Actions → New repository secret: Name <code>SEC_USER_AGENT</code>, Value: <code>Aapka Naam aapka@email.com</code>. Agle cloud run (2 ghante ke andar) ke baad yahan Newmont, Royal Gold, Coeur (gold companies) aur TSLA/NVDA/AAPL ke nateeje aayenge.'
      : Array.isArray(an) ? an.map(x => {
        const r = x.result && x.result.rows && x.result.rows[0];
        if (!r) return `<div class="an-row"><b>${esc(x.ticker)}</b> <small>data nahi mila</small></div>`;
        const B = n => n == null ? '—' : (Math.abs(n) >= 1e9 ? fmt(n / 1e9, 1) + 'B' : fmt(n / 1e6, 0) + 'M');
        const pc = n => n == null ? '' : `<span class="${n >= 0 ? 'up' : 'down'}">${n >= 0 ? '+' : ''}${fmt(n, 1)}%</span>`;
        return `<div class="an-row"><div><b>${esc(x.ticker)}</b> <small>${esc(x.result.entity || '')} · ${esc(r.fiscal || '')}</small></div>
          <div class="an-grid"><span>Revenue <b>$${B(r.revenue)}</b> ${pc(r.revenue_yoy)}</span><span>Net income <b>$${B(r.net_income)}</b> ${pc(r.net_income_yoy)}</span>
          <span>EPS <b>${r.eps_diluted == null ? '—' : fmt(r.eps_diluted, 2)}</b> ${pc(r.eps_yoy)}</span><span>Net margin <b>${r.net_margin == null ? '—' : fmt(r.net_margin, 1) + '%'}</b></span></div></div>`;
      }).join('') + '<p class="fine">Pichle saal isi quarter ke muqable mein. Source: SEC EDGAR (10-Q / 10-K).</p>'
      : '<p class="fine">Analyst ka data samajh nahi aaya.</p>';
    // 11 pelosi
    if (Array.isArray(pe)) {
      $('skPelosi').innerHTML = pe.slice(0, 15).map(f => `<li><span><b>${esc(f.name)}</b> <small>${esc(f.district || '')} · filed ${esc(f.filed)}</small></span><a class="res plan" href="${esc(f.url)}" target="_blank" rel="noopener">PDF</a></li>`).join('') || '<li class="muted">Koi nayi filing nahi.</li>';
    } else $('skPelosi').innerHTML = '<li class="muted">Pelosi ka data abhi nahi aaya.</li>';
  }
  // 3-5 entry / exit / budget follow the gold trade on the Home card
  function renderSkillLive() {
    const t = shown && shown.market === inst.id ? shown.t : null;
    $('skEntry').innerHTML = t ? `<b class="${t.side === 'BUY' ? 'up' : 'down'}">${t.pending ? t.side + ' STOP @ ' + fmtP(t.entry) : t.side + ' @ ' + fmtP(t.entry)}</b> <small>${t.pending ? 'pending order' : shown.isTrend ? 'trend trade' : 'signal'} · ${inst.id}</small>` : `<b>Abhi entry nahi</b> <small>${esc($('signalNote').textContent || '')}</small>`;
    $('skExit').innerHTML = t ? `SL <b class="down">${fmtP(t.sl)}</b> · TP1 <b>${fmtP(t.tp1)}</b> · TP2 <b class="up">${fmtP(t.tp2)}</b> <small>R = ${fmtP(t.slDist)} · target 3R</small>` : '<small>Trade aane par SL/TP yahan aayenge.</small>';
    $('skBudget').innerHTML = t && shown.lotText ? `Lot <b>${esc(shown.lotText)}</b> · risk <b>${money(shown.riskUsd || 0)}</b> <small>balance ${money(settings.balance)} × ${fmt(settings.risk, 1)}%</small>` : `<small>Balance ${money(settings.balance)}, risk ${fmt(settings.risk, 1)}% (Settings mein badlein).</small>`;
  }

  // ================= TOOLS TAB =================
  // ---------- price alerts (one-shot, stored on this phone) ----------
  const paGet = () => { try { return JSON.parse(store.get('nt_palerts', '[]')) || []; } catch { return []; } };
  const paSet = a => store.set('nt_palerts', JSON.stringify(a.slice(-50)));
  function renderPriceAlerts() {
    const a = paGet();
    $('paList').innerHTML = a.length ? a.slice().reverse().map((x, k) => {
      const m = MARKETS.byId(x.market);
      return `<li><span><b>${m.id}</b> ${x.dir === 'above' ? '≥' : '≤'} ${Number(x.price).toFixed(m.digits)} <small>${x.note ? esc(x.note) + ' · ' : ''}${x.hit ? 'Baj chuka: ' + fmtTime(x.hit) : 'Intezar mein'}</small></span><span class="res ${x.hit ? 'win' : 'open'}">${x.hit ? '✓' : '⏰'}</span><button class="jdel" data-i="${a.length - 1 - k}" type="button" aria-label="Delete">×</button></li>`;
    }).join('') : '<li class="muted">Koi alert nahi.</li>';
  }
  function addPriceAlert(dir, price, note) {
    if (!(price > 0)) { toast('Price likhein'); return; }
    const a = paGet(); a.push({ market: inst.id, dir, price, note: note || '', at: Date.now(), hit: 0 }); paSet(a);
    renderPriceAlerts(); toast(`Alert: ${inst.id} ${dir === 'above' ? '≥' : '≤'} ${fmtP(price)}`);
  }
  function checkPriceAlerts(price) {
    if (!isFinite(price)) return;
    const a = paGet(); let changed = false;
    for (const x of a) {
      if (x.hit || x.market !== inst.id) continue;
      if (x.dir === 'above' ? price >= x.price : price <= x.price) {
        x.hit = Date.now(); changed = true;
        const msg = `${x.market} ${x.dir === 'above' ? 'upar' : 'neeche'} ${fmtP(x.price)} tak pohanch gaya (abhi ${fmtP(price)})${x.note ? ' · ' + x.note : ''}`;
        toast('⏰ ' + msg); beep();
        if ('Notification' in window && Notification.permission === 'granted') showNotification('⏰ Price alert', msg);
      }
    }
    if (changed) { paSet(a); renderPriceAlerts(); }
  }

  // ---------- risk manager ----------
  const rkRules = () => ({
    maxLoss: parseFloat(store.get('nt_rk_maxloss', '2')), dayLoss: parseFloat(store.get('nt_rk_dayloss', '5')),
    maxTrades: parseInt(store.get('nt_rk_maxtrades', '3'), 10), minRR: parseFloat(store.get('nt_rk_minrr', '1.5')),
  });
  function fillRiskForm() {
    const t = shown && shown.market === inst.id ? shown.t : null, p = parseFloat($('price').textContent);
    document.querySelector(`input[name=rkSide][value=${t ? t.side : 'SELL'}]`).checked = true;
    $('rkEntry').value = (t ? t.entry : p).toFixed(inst.digits);
    $('rkSL').value = t ? Number(t.sl).toFixed(inst.digits) : '';
    $('rkTP').value = t ? Number(t.tp2).toFixed(inst.digits) : '';
    $('rkLot').value = shown && shown.lotText ? parseFloat(shown.lotText) || 0.01 : 0.01;
  }
  function runRiskCheck() {
    const R = { maxLoss: parseFloat($('rkMaxLoss').value), dayLoss: parseFloat($('rkDayLoss').value), maxTrades: parseInt($('rkMaxTrades').value, 10), minRR: parseFloat($('rkMinRR').value) };
    store.set('nt_rk_maxloss', R.maxLoss); store.set('nt_rk_dayloss', R.dayLoss); store.set('nt_rk_maxtrades', R.maxTrades); store.set('nt_rk_minrr', R.minRR);
    const side = document.querySelector('input[name=rkSide]:checked').value, dir = side === 'BUY' ? 1 : -1;
    const e = parseFloat($('rkEntry').value), sl = parseFloat($('rkSL').value), tp = parseFloat($('rkTP').value), lot = parseFloat($('rkLot').value);
    const bal = settings.balance, per = usdPerPoint(e || 1), checks = [];
    const add = (ok, txt) => checks.push({ ok, txt });
    add(sl > 0 && (sl - e) * dir < 0, sl > 0 ? `Stop Loss ${side === 'BUY' ? 'entry se neeche' : 'entry se upar'} hai` : 'Stop Loss zaroori hai');
    if (tp > 0) add((tp - e) * dir > 0, `Take Profit ${side === 'BUY' ? 'entry se upar' : 'entry se neeche'} hai`);
    if (!(e > 0) || !(lot > 0)) { $('rkOut').innerHTML = '<div class="rk-verdict block">Entry aur lot likhein</div>'; return; }
    const hasSL = sl > 0 && (sl - e) * dir < 0;
    const loss = hasSL ? Math.abs(e - sl) * lot * per : 0, lossPct = loss / bal * 100;
    add(hasSL && lossPct <= R.maxLoss + 1e-9, hasSL ? `SL par nuqsan ${money(loss)} = ${fmt(lossPct, 2)}% (had ${fmt(R.maxLoss, 1)}%)` : 'SL ke bina nuqsan ki koi had nahi');
    const rr = tp > 0 && sl > 0 ? Math.abs(tp - e) / Math.abs(e - sl) : 0;
    add(rr >= R.minRR - 1e-9, `Reward:risk 1:${fmt(rr, 2)} (kam se kam 1:${fmt(R.minRR, 1)})`);
    const day = new Date().toDateString(), j = jGet().filter(x => new Date(x.at).toDateString() === day);
    const lostToday = j.filter(x => x.r != null && x.r < 0).reduce((s, x) => s - x.r * x.riskUsd, 0);
    const openRisk = j.filter(x => x.status === 'open' || x.status === 'pending').reduce((s, x) => s + x.riskUsd, 0);
    const dayPct = (lostToday + openRisk + loss) / bal * 100;
    add(dayPct <= R.dayLoss + 1e-9, `Aaj ka kul risk ${fmt(dayPct, 1)}% (nuqsan ${money(lostToday)} + khuli trades ${money(openRisk)} + ye trade) · had ${fmt(R.dayLoss, 1)}%`);
    add(j.length < R.maxTrades, `Aaj ki trades: ${j.length} (had ${R.maxTrades})`);
    add(!mkt.closed, mkt.closed ? 'Market band hai' : 'Market khula hai');
    const now = Date.now(), hot = newsEvents.find(x => x.t > now - 30 * 60000 && x.t < now + 60 * 60000);
    add(!hot, hot ? `Bari khabar qareeb: ${hot.title} (${pkt(hot.t)})` : 'Agle 1 ghante mein koi bari khabar nahi');
    const st = lastStrength;
    if (st) add(st.dir === dir || st.score < 4, st.score < 4 ? `Trend kamzor (${st.score}/7): rukh saaf nahi, ehtiyat karein` : st.dir === dir ? `Trade trend ke saath hai (${st.score}/7)` : `Trade trend ke ULAT hai (trend ${st.dir > 0 ? 'upar' : 'neeche'}, ${st.score}/7)`);
    const pass = checks.every(c => c.ok);
    $('rkOut').innerHTML = `<div class="rk-verdict ${pass ? 'pass' : 'block'}">${pass ? '✅ PASS: trade aapke rules ke andar hai' : '⛔ BLOCK: ye trade aapke rules todti hai'}</div>`
      + `<ul class="checks">${checks.map(c => `<li class="${c.ok ? '' : 'bad'}">${esc(c.txt)}</li>`).join('')}</ul>`;
  }

  // ---------- time machine: replay the plan on every past hour ----------
  function runTimeMachine() {
    if (!lastView) { toast('Pehle data load hone dein'); return; }
    const side = document.querySelector('input[name=rkSide]:checked').value, dir = side === 'BUY' ? 1 : -1;
    let e = parseFloat($('rkEntry').value), sl = parseFloat($('rkSL').value), tp = parseFloat($('rkTP').value);
    if (!(e > 0 && sl > 0 && tp > 0) && shown && shown.market === inst.id) { fillRiskForm(); e = parseFloat($('rkEntry').value); sl = parseFloat($('rkSL').value); tp = parseFloat($('rkTP').value); }
    if (!(e > 0 && sl > 0 && tp > 0) || (sl - e) * dir >= 0 || (tp - e) * dir <= 0) { toast('Risk form mein sahi Entry / SL / TP bharein'); return; }
    const { candles, ind, lastClosed } = lastView, atrNow = ind.atr[lastClosed];
    const slA = Math.abs(e - sl) / atrNow, tpA = Math.abs(tp - e) / atrNow;   // distances in today's ATRs
    const hold = Math.round(72 * H / MODE().iv);
    const res = { tp: 0, sl: 0, none: 0, r: 0, n: 0, hrs: 0 }, trend = { tp: 0, sl: 0, n: 0 };
    for (let i = 250; i < lastClosed - 1; i++) {
      const a = ind.atr[i]; if (!a) continue;
      const en = candles[i].c, s = en - dir * slA * a, t = en + dir * tpA * a;
      let out = 'none', r = 0, k = 0;
      for (let j = i + 1; j <= Math.min(i + hold, lastClosed); j++) {
        const c = candles[j]; k = j - i;
        const hitSL = dir > 0 ? c.l <= s : c.h >= s, hitTP = dir > 0 ? c.h >= t : c.l <= t;
        if (hitSL) { out = 'sl'; r = -1; break; }           // both in one candle: SL first (conservative)
        if (hitTP) { out = 'tp'; r = tpA / slA; break; }
        if (j === Math.min(i + hold, lastClosed)) r = (c.c - en) * dir / (slA * a);
      }
      if (out === 'none' && i + hold > lastClosed) continue; // not finished yet
      res[out]++; res.r += r; res.n++; res.hrs += k;
      const stI = GS.strengthAt(ind, candles, i, en);
      if (stI && stI.dir === dir && stI.score >= 6) { trend.n++; if (out === 'tp') trend.tp++; if (out === 'sl') trend.sl++; }
    }
    if (!res.n) { toast('Data kam hai'); return; }
    const p = x => fmt(x / res.n * 100, 0) + '%', avgR = res.r / res.n;
    const verdict = avgR > 0.15 ? '🟢 Purane data mein ye plan munafe mein raha' : avgR < -0.05 ? '🔴 Purane data mein ye plan ghaate mein raha' : '🟡 Purane data mein ye plan barabar ke qareeb (sikka uchhalne jaisa)';
    $('tmOut').innerHTML = `<div class="tm-grid">
        <div><span>TP pehle</span><b class="up">${p(res.tp)}</b></div>
        <div><span>SL pehle</span><b class="down">${p(res.sl)}</b></div>
        <div><span>72h mein dono nahi</span><b>${p(res.none)}</b></div>
        <div><span>Average nateeja</span><b class="${avgR >= 0 ? 'up' : 'down'}">${avgR >= 0 ? '+' : ''}${fmt(avgR, 2)}R</b></div>
      </div>
      <p class="tm-verdict">${verdict}</p>
      <p class="fine">${res.n.toLocaleString('en-US')} purane ghante replay kiye (${side}, SL ${fmt(slA, 1)} ATR, TP ${fmt(tpA, 1)} ATR = 1:${fmt(tpA / slA, 1)}).${trend.n ? ` Sirf jab trend bhi ${side} ki taraf mazboot tha (${trend.n} dafa): TP pehle ${fmt(trend.tp / trend.n * 100, 0)}%, SL pehle ${fmt(trend.sl / trend.n * 100, 0)}%.` : ''} Average 1R = SL ka nuqsan. Purana nateeja aage ki guarantee nahi.</p>`;
  }

  // ---------- market sessions (Pakistan time) ----------
  function renderSessions() {
    const h = new Date().getUTCHours();
    const S = [['Asia', 0, 9, '5AM-2PM'], ['London', 7, 16, '12PM-9PM'], ['New York', 12, 21, '5PM-2AM']];
    const open = S.filter(s => h >= s[1] && h < s[2]).map(s => s[0]);
    $('sessions').innerHTML = S.map(s => `<span class="${open.includes(s[0]) ? 'on' : ''}">${s[0]} <small>${s[3]}</small></span>`).join('')
      + `<em>${mkt.closed ? 'Market band' : open.includes('London') && open.includes('New York') ? 'London + NY: sab se tez waqt' : open.length ? open.join(' + ') + ' khula' : 'Halka waqt'}</em>`;
  }

  // ---------- economic calendar (news.json written by the cloud job) ----------
  async function loadNews() {
    try { newsEvents = (await (await fetch('news.json?t=' + Date.now(), { cache: 'no-store' })).json()).events || []; } catch { newsEvents = []; }
    renderNews();
  }
  const pkt = t => new Date(t).toLocaleString([], { weekday: 'short', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
  function renderNews() {
    const now = Date.now();
    const up = newsEvents.filter(e => e.t > now - 60 * 60 * 1000).slice(0, 8);
    $('newsList').innerHTML = up.length ? up.map(e => {
      const mins = Math.round((e.t - now) / 60000);
      const when = mins < -1 ? 'abhi guzri' : mins < 60 ? `${Math.max(0, mins)} min baad` : mins < 24 * 60 ? `${Math.round(mins / 60)} ghante baad` : '';
      return `<li><span><b>${esc(e.title)}</b> <small>${pkt(e.t)}${e.forecast ? ' · forecast ' + esc(e.forecast) : ''}</small></span><span class="res ${mins < 60 && mins > -30 ? 'loss' : 'plan'}">${when || 'USD'}</span></li>`;
    }).join('') : '<li class="muted">Agle dino mein koi bari USD khabar nahi (ya data abhi nahi aaya).</li>';
    const hot = newsEvents.find(e => e.t > now - 30 * 60 * 1000 && e.t < now + 60 * 60 * 1000);
    const w = $('newsWarn');
    if (hot) {
      const mins = Math.round((hot.t - now) / 60000);
      w.textContent = `⚠ ${mins > 0 ? mins + ' minute baad' : 'Abhi abhi'}: ${hot.title} (USD bari khabar). Is waqt nayi trade na lagayein, market bahut tez aur ulta-pulta hilti hai.`;
      w.hidden = false;
    } else w.hidden = true;
  }

  // ---------- signal copy / share (Telegram-style text) ----------
  function signalText() {
    if (!shown) return '';
    const t = shown.t, m = MARKETS.byId(shown.market);
    const f = n => Number(n).toFixed(m.digits);
    return [
      `${m.id} ${t.pending ? t.side + ' STOP @ ' + f(t.entry) : t.side + ' @ ' + f(t.entry)}`,
      `SL: ${f(t.sl)}`, `TP1: ${f(t.tp1)}`, `TP2: ${f(t.tp2)}`,
      shown.lotText ? `Lot: ${shown.lotText}` : '',
      `(${t.pending ? 'Pending order' : shown.isTrend ? 'Trend trade' : 'Signal'} · Naseem Trader)`,
    ].filter(Boolean).join('\n');
  }

  // ---------- my trades journal (stored on this phone) ----------
  const jGet = () => { try { return JSON.parse(store.get('nt_journal', '[]')) || []; } catch { return []; } };
  const jSet = a => store.set('nt_journal', JSON.stringify(a.slice(-100)));
  function takeTrade() {
    if (!shown) return;
    const t = shown.t, a = jGet();
    const key = shown.market + t.side + Math.round(t.entry * 100);
    if (a.some(x => x.key === key && Date.now() - x.at < 6 * H)) { toast('Ye trade pehle se save hai'); return; }
    a.push({ key, at: Date.now(), market: shown.market, side: t.side, kind: t.pending ? 'pending' : shown.isTrend ? 'trend' : 'signal',
      entry: t.entry, sl: t.sl, tp1: t.tp1, tp2: t.tp2, slDist: t.slDist, lot: shown.lotText || '', riskUsd: shown.riskUsd || 0, iv: MODE().iv, status: 'open' });
    jSet(a); toast('Save ho gaya: Report → Meri trades'); renderJournal(lastView && lastView.candles);
  }
  // Resolve saved trades against the candles of the market on screen (closed results are stored for good).
  function renderJournal(candles) {
    const a = jGet();
    if (candles) for (const j of a) {
      if (j.status !== 'open' && j.status !== 'pending' || j.market !== inst.id || j.iv !== MODE().iv) continue;
      const k = candles.findIndex(c => c.t + j.iv > j.at);
      if (k < 0) continue;
      let start = k - 1;
      if (j.kind === 'pending') {
        const dir = j.side === 'BUY' ? 1 : -1;
        const f = candles.findIndex((c, i) => i >= k && (dir > 0 ? c.h >= j.entry : c.l <= j.entry));
        if (f < 0) { j.status = Date.now() - j.at > 12 * H ? 'expired' : 'pending'; continue; }
        start = f - 1;
      }
      const lc = candles[candles.length - 1].t + j.iv > Date.now() ? candles.length - 2 : candles.length - 1;
      const r = GS.resolve({ index: start, side: j.side, entry: j.entry, sl: j.sl, tp1: j.tp1, tp2: j.tp2, slDist: j.slDist, maxHold: j.kind === 'manual' ? 1e9 : undefined }, candles, lc);
      if (r.result === 'open') { j.status = 'open'; j.live = (candles[candles.length - 1].c - j.entry) * (j.side === 'BUY' ? 1 : -1) / j.slDist; j.tp1Hit = r.tp1Hit; }
      else {
        j.status = r.exit; j.tp1Hit = r.tp1Hit;
        // TP that the user chose: R = distance to it (the engine reports its own 3R target)
        j.r = r.exit === 'tp' && r.r === GS.CONFIG.TARGET_R ? (j.tp2 - j.entry) * (j.side === 'BUY' ? 1 : -1) / j.slDist : r.r;
        if (j.kind === 'manual') tradeClosedNotice(j);
      }
    }
    jSet(a);
    const closed = a.filter(j => j.r != null), usd = closed.reduce((s, j) => s + j.r * j.riskUsd, 0);
    $('jSum').textContent = closed.length ? `${closed.length} band · ${closed.filter(j => j.r > 0).length} jeet · ${usd >= 0 ? '+' : ''}${money(usd)}` : '';
    if (!a.length) return;
    $('journal').innerHTML = a.slice().reverse().map((j, idx) => {
      const m = MARKETS.byId(j.market), f = n => Number(n).toFixed(m.digits);
      const lab = j.status === 'open' ? `Chal rahi ${j.live != null ? (j.live >= 0 ? '+' : '') + fmt(j.live, 1) + 'R' : ''}`
        : j.status === 'pending' ? 'Order abhi khula nahi' : j.status === 'expired' ? 'Order expire (khula nahi)'
        : `${{ tp: 'TP', sl: j.tp1Hit ? 'SL (TP1 ke baad)' : 'SL', time: 'Time', closed: 'Khud band ki' }[j.status] || j.status} ${j.r >= 0 ? '+' : ''}${money(j.r * j.riskUsd)}`;
      const cls = j.status === 'open' || j.status === 'pending' ? 'open' : j.status === 'expired' ? 'muted' : j.r > 0 ? 'win' : 'loss';
      return `<li><span><span class="tag ${j.side.toLowerCase()}">${j.side}</span> ${m.id} ${f(j.entry)} <small>${fmtTime(j.at)} · ${j.lot || ''}</small></span><span class="res ${cls}">${lab}</span><button class="jdel" data-i="${a.length - 1 - idx}" type="button" aria-label="Delete">×</button></li>`;
    }).join('');
  }

  // ---------- my live trades: entered by the user, P/L updated with every price tick ----------
  function liveRows(price) {
    const all = jGet(), open = all.filter(j => j.status === 'open' || j.status === 'pending');
    return open.map(j => {
      const m = MARKETS.byId(j.market), dir = j.side === 'BUY' ? 1 : -1, here = j.market === inst.id;
      const p = here ? price : null;
      const usd = p == null ? null : j.lotNum ? (p - j.entry) * dir * j.lotNum * j.perLot : (p - j.entry) * dir / j.slDist * j.riskUsd;
      return { j, m, dir, p, usd };
    });
  }
  function renderMyTrades(price) {
    if (!isFinite(price)) price = parseFloat($('price').textContent);
    // live SL / TP hit on the user's own trades (no need to wait for the candle to close)
    if (isFinite(price)) {
      const all = jGet(); let changed = false;
      for (const j of all) {
        if (j.kind !== 'manual' || j.status !== 'open' || j.market !== inst.id) continue;
        const dir = j.side === 'BUY' ? 1 : -1;
        if ((price - j.sl) * dir <= 0) { j.status = 'sl'; j.r = -1; changed = true; tradeClosedNotice(j); }
        else if ((price - j.tp2) * dir >= 0) { j.status = 'tp'; j.r = (j.tp2 - j.entry) * dir / j.slDist; changed = true; tradeClosedNotice(j); }
      }
      if (changed) { jSet(all); renderJournal(null); }
    }
    const rows = liveRows(price);
    if (!rows.length) { $('myTrades').innerHTML = '<p class="muted small-txt">Koi khuli trade nahi. ' + PLAT() + ' mein trade lagane ke baad upar "+ Meri trade add karein" dabayein: app har 5 second batayegi ke trade profit mein hai ya loss mein, aur kitna.</p>'; return; }
    $('myTrades').innerHTML = rows.map(({ j, m, dir, p, usd }) => {
      const f = n => Number(n).toFixed(m.digits);
      const bal = j.balance || settings.balance;
      const riskSL = j.riskUsd, rewTP = j.lotNum ? Math.abs(j.tp2 - j.entry) * j.lotNum * j.perLot : Math.abs(j.tp2 - j.entry) / j.slDist * j.riskUsd;
      const up = usd != null && usd >= 0;
      const pos = p == null ? null : Math.max(0, Math.min(100, ((p - j.sl) / (j.tp2 - j.sl)) * 100));
      const entryPos = Math.max(0, Math.min(100, ((j.entry - j.sl) / (j.tp2 - j.sl)) * 100));
      const pipsNow = p == null ? null : Math.round((p - j.entry) * dir / m.pip);
      const head = p == null ? `<div class="pl muted">Live P/L ke liye ${m.id} kholein</div>`
        : j.status === 'pending' ? `<div class="pl muted">Pending order: price ${f(j.entry)} tak nahi aayi</div>`
        : `<div class="pl ${up ? 'up' : 'down'}">${up ? '+' : '-'}${money(Math.abs(usd)).replace('-', '')}<small>${up ? '+' : ''}${fmt(usd / bal * 100, 2)}% balance · ${pipsNow >= 0 ? '+' : ''}${pipsNow.toLocaleString('en-US')} pips</small></div>
           <div class="pl-state ${up ? 'up' : 'down'}">${up ? '▲ PROFIT mein chal rahi hai' : '▼ LOSS mein chal rahi hai'}</div>`;
      return `<div class="live-trade ${up ? 'win' : p == null ? '' : 'loss'}">
        <div class="lt-top"><span class="tag ${j.side.toLowerCase()}">${j.side}</span> <b>${m.id}</b> · ${j.lot || ''} · entry ${f(j.entry)}<small>${fmtTime(j.at)}</small></div>
        ${head}
        <div class="lt-bar"><i class="lt-entry" style="left:${entryPos}%"></i>${pos == null ? '' : `<i class="lt-now ${up ? 'up' : 'down'}" style="left:${pos}%"></i>`}</div>
        <div class="lt-ends"><span class="down">SL ${f(j.sl)} · -${money(riskSL)}</span><span class="up">TP ${f(j.tp2)} · +${money(rewTP)}</span></div>
        <div class="btn-row"><button class="ghost lt-close" data-key="${j.key}" type="button"${p == null || j.status === 'pending' ? ' disabled' : ''}>Trade band kar di</button><button class="ghost lt-del" data-key="${j.key}" type="button">Delete</button></div>
      </div>`;
    }).join('');
  }
  function tradeClosedNotice(j) {
    if (j.noticed) return;
    j.noticed = true;
    const won = j.r > 0, usd = j.r * j.riskUsd;
    const msg = `${j.market} ${j.side} trade ${j.status === 'tp' ? 'Take Profit' : j.status === 'sl' ? 'Stop Loss' : ''} par band: ${usd >= 0 ? '+' : ''}${money(usd)}`;
    toast(msg); beep();
    if ('Notification' in window && Notification.permission === 'granted') showNotification(won ? 'Trade munafe mein band ✅' : 'Trade SL par band', msg);
  }
  function openTradeForm() {
    const f = $('tradeForm'), t = shown && shown.market === inst.id ? shown.t : null;
    $('tfMarket').textContent = `Market: ${inst.id} (${inst.name}). Dusri market ke liye pehle Settings mein market badlein.`;
    const p = parseFloat($('price').textContent);
    document.querySelector(`input[name=tfSide][value=${t ? t.side : 'SELL'}]`).checked = true;
    $('tfEntry').value = isFinite(p) ? p.toFixed(inst.digits) : '';
    $('tfSL').value = t ? Number(t.sl).toFixed(inst.digits) : '';
    $('tfTP').value = t ? Number(t.tp2).toFixed(inst.digits) : '';
    $('tfLot').value = shown && shown.lotText ? parseFloat(shown.lotText) || 0.01 : 0.01;
    $('tfBal').value = settings.balance;
    f.hidden = false; $('btnAddTrade').hidden = true;
    tradePreview();
  }
  function tradeVals() {
    const side = document.querySelector('input[name=tfSide]:checked').value;
    return { side, e: parseFloat($('tfEntry').value), sl: parseFloat($('tfSL').value), tp: parseFloat($('tfTP').value), lot: parseFloat($('tfLot').value), bal: parseFloat($('tfBal').value) };
  }
  function tradePreview() {
    const v = tradeVals(), dir = v.side === 'BUY' ? 1 : -1, per = usdPerPoint(v.e || 1);
    if (![v.e, v.sl, v.tp, v.lot, v.bal].every(x => x > 0)) { $('tfPreview').textContent = ''; return; }
    const bad = (v.sl - v.e) * dir >= 0 ? `${v.side} mein Stop Loss entry se ${dir > 0 ? 'neeche' : 'upar'} hona chahiye.` : (v.tp - v.e) * dir <= 0 ? `${v.side} mein Take Profit entry se ${dir > 0 ? 'upar' : 'neeche'} hona chahiye.` : '';
    const risk = Math.abs(v.e - v.sl) * v.lot * per, rew = Math.abs(v.tp - v.e) * v.lot * per;
    $('tfPreview').innerHTML = bad ? `<span class="bad">${bad}</span>` : `SL par nuqsan: <b class="down">-${money(risk)}</b> (${fmt(risk / v.bal * 100, 1)}% balance) · TP par munafa: <b class="up">+${money(rew)}</b> (${fmt(rew / v.bal * 100, 1)}%)`;
    return !bad;
  }
  function saveTrade(ev) {
    ev.preventDefault();
    const v = tradeVals();
    if (![v.e, v.sl, v.tp, v.lot, v.bal].every(x => x > 0) || !tradePreview()) { toast('Values check karein'); return; }
    const dir = v.side === 'BUY' ? 1 : -1, slDist = Math.abs(v.e - v.sl), per = usdPerPoint(v.e);
    const a = jGet();
    a.push({ key: 'm' + Date.now(), at: Date.now(), market: inst.id, side: v.side, kind: 'manual', entry: v.e, sl: v.sl,
      tp1: v.e + (v.tp - v.e) / 2, tp2: v.tp, slDist, lot: v.lot.toFixed(2) + ' lot', lotNum: v.lot, perLot: per,
      riskUsd: slDist * v.lot * per, balance: v.bal, iv: MODE().iv, status: 'open' });
    jSet(a);
    $('tradeForm').hidden = true; $('btnAddTrade').hidden = false;
    toast('Trade save: ab live profit/loss dikhega');
    renderMyTrades(); renderJournal(lastView && lastView.candles);
  }
  function closeTrade(key) {
    const a = jGet(), j = a.find(x => x.key === key), p = parseFloat($('price').textContent);
    if (!j || !isFinite(p)) return;
    j.status = 'closed'; j.exit = p; j.r = (p - j.entry) * (j.side === 'BUY' ? 1 : -1) / j.slDist; j.noticed = true; j.closedAt = Date.now();
    jSet(a); toast(`Band: ${j.r * j.riskUsd >= 0 ? '+' : ''}${money(j.r * j.riskUsd)}`);
    renderMyTrades(); renderJournal(lastView && lastView.candles);
  }

  // ---------- live forward record (signals-log.json written by the cloud job) ----------
  async function loadLiveRecord() {
    let log = [];
    try { log = await (await fetch('signals-log.json?t=' + Date.now(), { cache: 'no-store' })).json(); } catch { /* none yet */ }
    if (!Array.isArray(log) || !log.length) {
      $('lrSince').textContent = ''; $('lrSum').textContent = 'Abhi tak koi alert record nahi hua. Pehla alert jaate hi yahan likha jayega.';
      $('lrList').innerHTML = ''; return;
    }
    $('lrSince').textContent = 'Shuru: ' + fmtTime(log[0].t);
    const opens = log.filter(x => x.type === 'open'), closes = log.filter(x => x.type === 'close');
    const res = id => closes.find(c => c.id === id);
    const done = opens.map(o => ({ o, c: res(o.id) })).filter(x => x.c);
    const wins = done.filter(x => x.c.r > 0).length, sumR = done.reduce((s, x) => s + x.c.r, 0);
    const setups = log.filter(x => x.type === 'trend' || x.type === 'pending').length;
    $('lrSum').innerHTML = `<b>${opens.length}</b> signal alerts · <b class="up">${wins} jeete</b> · <b class="down">${done.length - wins} haare</b> · ${opens.length - done.length} chal rahe`
      + (done.length ? ` · kul <b class="${sumR >= 0 ? 'up' : 'down'}">${sumR >= 0 ? '+' : ''}${fmt(sumR, 1)}R</b>` : '') + `<small> · ${setups} trend/pending alerts</small>`;
    $('lrList').innerHTML = log.slice(-25).reverse().map(x => {
      const m = MARKETS.byId(x.market), f = n => n == null ? '' : Number(n).toFixed(m.digits);
      const r = x.type === 'close' ? `<span class="res ${x.r > 0 ? 'win' : 'loss'}">${{ tp: 'TP', sl: 'SL', time: 'Time' }[x.exit] || x.exit} ${x.r >= 0 ? '+' : ''}${fmt(x.r, 2)}R</span>`
        : x.type === 'tp1' ? '<span class="res open">TP1</span>'
        : `<span class="res plan">${x.type === 'open' ? 'Signal' : x.type === 'trend' ? 'Trend' : 'Pending'}</span>`;
      const what = x.side ? `<span class="tag ${x.side.toLowerCase()}">${x.side}</span> ${x.market} ${f(x.entry)}` : esc(x.title);
      return `<li><span>${what} <small>${fmtTime(x.t)}${x.sl != null ? ` · SL ${f(x.sl)} · TP ${f(x.tp2 != null ? x.tp2 : x.tp)}` : ''}</small></span>${r}</li>`;
    }).join('');
  }

  // ---------- scorecard: every call the Home card would have shown, and what happened ----------
  function renderCalls(candles, ind, lc) {
    if (inst.id !== 'XAUUSD' || MODE().tf !== '1H') {
      $('callsSum').textContent = 'Ye record Gold (Active/Safe, 1H) ke liye hai.'; $('callsList').innerHTML = ''; return;
    }
    // One trade at a time, like a person following the card: a new call is taken only after the previous
    // trade has closed (or its pending order expired).
    const from = candles[lc].t - 30 * 24 * H, out = [];
    let prev = '', busy = -1;
    for (let i = 300; i <= lc; i++) {
      const p = candles[i].c, td = GS.trendTradeDir(ind, candles, i, p), pd = td ? 0 : GS.pendingStopDir(ind, candles, i, p);
      const key = td ? 'T' + td : pd ? 'P' + pd : '';
      if (candles[i].t >= from && key && key !== prev && i > busy) {
        const d = td || pd, sd = ind.atr[i] * GS.CONFIG.SL_ATR, side = d > 0 ? 'BUY' : 'SELL';
        let e = p, start = i, res = null;
        if (pd) {
          e = ind.e21[i];
          let f = -1;
          for (let j = i + 1; j <= Math.min(i + GS.PENDING_HOURS, lc); j++) if (d > 0 ? candles[j].h >= e : candles[j].l <= e) { f = j; break; }
          if (f < 0) { res = { label: i + GS.PENDING_HOURS <= lc ? 'Khula hi nahi' : 'Pending', cls: 'muted' }; busy = i + GS.PENDING_HOURS; }
          else start = f - 1;
        }
        if (!res) {
          const r = GS.resolve({ index: start, side, entry: e, slDist: sd, sl: e - d * sd, tp1: e + d * sd, tp2: e + d * sd * GS.CONFIG.TARGET_R }, candles, lc);
          const rr = r.r == null ? null : r.r - inst.cost / sd;
          busy = r.exitIndex == null ? Infinity : r.exitIndex;
          res = r.result === 'open' ? { label: 'Chal rahi', cls: 'open' } : { label: `${{ tp: 'TP', sl: 'SL', time: 'Time' }[r.exit]} ${rr >= 0 ? '+' : ''}${fmt(rr, 1)}R`, cls: rr > 0 ? 'win' : 'loss', r: rr };
        }
        out.push({ t: candles[i].t, kind: td ? 'Trend trade' : 'Pending', side, e, res });
      }
      prev = key;
    }
    const closed = out.filter(o => o.res.r != null), wins = closed.filter(o => o.res.r > 0).length, sumR = closed.reduce((s, o) => s + o.res.r, 0);
    $('callsSum').innerHTML = closed.length
      ? `<b>${out.length}</b> calls · <b class="up">${wins} jeetin</b> · <b class="down">${closed.length - wins} haarin</b> · kul <b class="${sumR >= 0 ? 'up' : 'down'}">${sumR >= 0 ? '+' : ''}${fmt(sumR, 1)}R</b> <small>(${fmt(settings.risk, 1)}% risk par ${sumR >= 0 ? '+' : ''}${fmt(sumR * settings.risk, 1)}%)</small>`
      : 'Pichle 30 din mein koi band call nahi.';
    $('callsList').innerHTML = out.slice().reverse().map(o =>
      `<li><span><span class="tag ${o.side.toLowerCase()}">${o.side}</span> ${fmtP(o.e)} <small>${fmtTime(o.t + H)} · ${o.kind}</small></span><span class="res ${o.res.cls}">${o.res.label}</span></li>`).join('') || '<li class="muted">—</li>';
  }

  // ---------- monthly performance of the app's own signals ----------
  function renderMonths(bt) {
    const by = {};
    for (const t of bt.trades) if (t.result !== 'open') {
      const k = new Date(t.time).toISOString().slice(0, 7);
      const b = by[k] = by[k] || { n: 0, w: 0, r: 0, p: 0 };
      b.n++; if (t.r > 0) b.w++; b.r += t.r; b.p += t.r * t.slDist / inst.pip;
    }
    const keys = Object.keys(by).sort().reverse();
    $('monthBody').innerHTML = keys.length ? keys.map(k => {
      const b = by[k], pct = b.r * settings.risk;
      return `<tr><td>${new Date(k + '-01T00:00:00Z').toLocaleDateString([], { month: 'short', year: '2-digit' })}</td><td>${b.n}</td><td>${Math.round(b.w / b.n * 100)}%</td><td class="${b.p >= 0 ? 'up' : 'down'}">${b.p >= 0 ? '+' : ''}${Math.round(b.p).toLocaleString('en-US')}</td><td class="${b.r >= 0 ? 'up' : 'down'}">${b.r >= 0 ? '+' : ''}${fmt(b.r, 1)}R (${pct >= 0 ? '+' : ''}${fmt(pct, 1)}%)</td></tr>`;
    }).join('') : '<tr><td colspan="5" class="muted">—</td></tr>';
    $('monthNote').textContent = `${inst.id} · ${GS.MODES[settings.mode].name} mode ke signals, spread ka kharcha shamil, har trade par ${fmt(settings.risk, 1)}% risk maan kar. Loss wali trades bhi gini gayi hain. Ye app ke rules ka hisaab hai, kisi ki asal trades ka nahi.`;
  }

  function lateReason(active, isNew, progR) {
    if (mkt.closed) return 'Market abhi band hai. Market khulne par app dobara dekhein.';
    else if (mkt.stale) return 'Price ka data purana hai, is liye abhi trade na lagayein. Internet check kar ke Refresh dabayein.';
    else if (active.tp1Hit) return `Ye trade TP1 tak pohanch chuki hai aur abhi ${progR >= 0 ? '+' : ''}${fmt(progR, 1)}R ${progR >= 0 ? 'munafe' : 'nuqsan'} mein hai. Nayi entry ka waqt guzar gaya; agla signal is ke band hone ke baad aayega.`;
    else if (progR > (isNew ? 0.5 : 0.3)) return `Price entry se ${fmt(progR, 1)}R aage nikal chuki hai. Ab entry lena faidemand nahi; agla signal is trade ke band hone ke baad aayega.`;
    else if (progR < -0.5) return 'Price Stop Loss ke qareeb ja rahi hai. Is waqt nayi entry na lein.';
    return '';
  }

  // Always-on "trade now" for gold on the 1H modes: when the 1H and 4H trends agree and price is on the trend
  // side of EMA21, entering at ANY hour in the trend direction (SL 2.5 ATR, TP 3R) was profitable on
  // 2.5y PAXG / 2.4y GC: win ~38%, PF 1.48 / 1.38, both halves > 1.25, available ~57% of the time.
  // Entries with price on the wrong side of EMA21 were not (first half PF < 1), so those are skipped.
  // No market trade but the trends agree and price pulled back to the wrong side of EMA21:
  // give a pending STOP order at EMA21 (see GS.pendingStopDir for the test results).
  function pendingTrade(ind, i, price) {
    if (mkt.closed || mkt.stale || inst.id !== 'XAUUSD' || MODE().tf !== '1H') return null;
    const dir = GS.pendingStopDir(ind, lastView.candles, i, price);
    if (!dir) return null;
    const lvl = ind.e21[i], d = ind.atr[i] * GS.CONFIG.SL_ATR, side = dir > 0 ? 'BUY' : 'SELL', w = dir > 0 ? 'upar' : 'neeche';
    return {
      side, kind: 'pending', pending: true, pendingHours: GS.PENDING_HOURS, entry: lvl, slDist: d, index: i, time: Date.now(), tp1Hit: false,
      sl: lvl - dir * d, tp1: lvl + dir * d * GS.CONFIG.TP1_R, tp2: lvl + dir * d * GS.CONFIG.TARGET_R, now: price,
      checks: [
        { label: `${MODE().tf} trend ${w} hai`, ok: true },
        { label: `4H trend bhi ${w} hai`, ok: true },
        { label: `Price abhi thori ${dir > 0 ? 'neeche' : 'upar'} chali gayi hai (pullback): seedha trade nahi, stop order`, ok: true },
      ],
    };
  }

  function trendTrade(ind, i, price, trend) {
    if (mkt.closed || mkt.stale || inst.id !== 'XAUUSD' || MODE().tf !== '1H') return null;
    const dir = GS.trendTradeDir(ind, lastView.candles, i, price);
    if (!dir) return null;
    const d = ind.atr[i] * GS.CONFIG.SL_ATR, side = dir > 0 ? 'BUY' : 'SELL', w = dir > 0 ? 'upar' : 'neeche';
    return {
      side, kind: 'trend', entry: price, slDist: d, index: i, time: Date.now(), tp1Hit: false,
      sl: price - dir * d, tp1: price + dir * d * GS.CONFIG.TP1_R, tp2: price + dir * d * GS.CONFIG.TARGET_R,
      checks: [{ label: `4H trend ${w} (bunyaad)`, ok: true }].concat(GS.strengthAt(ind, lastView.candles, i, price).factors),
    };
  }

  // "Aapko kya karna hai": numbered steps in simple words so someone with no experience can place the trade.
  // No trade to take right now: say which way the market is going and where the next entry would come,
  // so the user can set a price alert in MT5 instead of staring at "WAIT".
  function marketPlan(ind, candles, i, price, trend, rejected) {
    if (mkt.closed) return { kind: 'wait', why: 'Market abhi band hai (weekend). Peer subah (Pakistan time) khulegi.' };
    if (mkt.stale) return { kind: 'wait', why: 'Price ka data purana hai. Internet check kar ke Refresh dabayein.' };
    const htf = ind.htf[i], zone = ind.e21[i], a = ind.atr[i];
    const dir = trend === 'up' && htf === 'up' ? 1 : trend === 'down' && htf === 'down' ? -1 : 0;
    const rej = rejected ? `${rejected.side} ka signal bana tha lekin kamzor tha (fake ho sakta tha), is liye nahi diya. ` : '';
    if (!dir) {
      const why = trend === 'side' ? 'Market sideways hai, koi saaf rukh nahi.'
        : trend === 'unknown' ? 'Data kam hai.'
        : `${MODE().tf} trend ${trend === 'up' ? 'upar' : 'neeche'} hai lekin 4H trend ${htf === 'up' ? 'upar' : 'neeche'}. Jab tak dono ek taraf na hon, trade na karein.`;
      return { kind: 'wait', why: rej + why };
    }
    if ((price - ind.e50[i]) * dir < 0) {
      return { kind: 'wait', why: rej + `Bara rukh ${dir > 0 ? 'upar' : 'neeche'} hai, lekin abhi market ${dir > 0 ? 'neeche' : 'upar'} ja rahi hai (price EMA50 ${fmtP(ind.e50[i])} se ${dir > 0 ? 'neeche' : 'upar'}). Is waqt na ${dir > 0 ? 'BUY' : 'SELL'} karein na ulti trade: intezar karein jab tak rukh saaf na ho.` };
    }
    const side = dir > 0 ? 'BUY' : 'SELL';
    const gap = (price - zone) * dir; // >0: price is still away from the zone on the trend side
    const where = gap > 0.15 * a
      ? `Price abhi zone se ${fmtP(gap)} ${dir > 0 ? 'upar' : 'neeche'} hai.`
      : `Price abhi zone ke qareeb hai. Agli ${MODE().tf} candle par signal ban sakta hai.`;
    // Gold Active also enters on a breakout: next candle closing beyond the last 40 candles' low/high.
    let bo = null;
    if (GS.modeOf(settings.mode).breakout && MARKETS.optsFor(inst).breakout && i >= GS.CONFIG.BREAKOUT_BARS) {
      const win = candles.slice(i - GS.CONFIG.BREAKOUT_BARS + 1, i + 1);
      bo = dir > 0 ? Math.max(...win.map(c => c.h)) : Math.min(...win.map(c => c.l));
    }
    return { kind: 'plan', dir, side, zone, rej, where, bo,
      why: `${inst.name} ${dir > 0 ? 'upar' : 'neeche'} ja raha hai (${MODE().tf} aur 4H dono trend ${dir > 0 ? 'upar' : 'neeche'}). Ab ${side} ka mauqa dhoonda ja raha hai.` };
  }

  function renderAction(a) {
    const box = $('actionBox');
    box.className = 'action ' + a.kind + (a.dir ? (a.dir > 0 ? ' buy' : ' sell') : '');
    box.hidden = false;
    if (a.kind === 'plan') {
      const back = a.dir > 0 ? 'neeche aaye' : 'upar aaye', close = a.dir > 0 ? 'upar' : 'neeche';
      box.innerHTML = `<div class="act-head">Market plan: ${a.side} ka intezar</div>
        <p class="act-why">${esc(a.rej + a.why)}</p>
        <ol class="act-steps">
          <li><span>${a.side} zone (EMA21)</span><b class="act-val" id="acZone">${fmtP(a.zone)}</b><button class="copy" data-copy="acZone" type="button">Copy</button><small>${esc(a.where)}</small></li>
          ${a.bo != null ? `<li><span>Ya breakout level</span><b class="act-val" id="acBo">${fmtP(a.bo)}</b><button class="copy" data-copy="acBo" type="button">Copy</button><small>Tez trend mein price zone tak wapas nahi aati. Agar ${MODE().tf} candle ${a.dir > 0 ? 'is se upar' : 'is se neeche'} mazboot band ho to bhi ${a.side} signal banega.</small></li>` : ''}
          <li><span>${PLAT()} mein in prices par alert lagayein</span><small>Chart par right click → Alert / Trade → Alert, ya mobile mein Quotes → symbol → Alert. Zone ki price har ghante thori badalti hai.</small></li>
          <li><span>Jab price zone tak ${back} aur ${MODE().tf} candle ${close} band ho</span><small>Yahan "Abhi ${a.side} karein" aa jayega, SL aur TP ke saath, aur phone par alarm bhi bajega. Us se pehle khud entry na lein.</small></li>
        </ol>
        ${settings.mode === 'safe' ? '<p class="act-small">Safe mode mein signal sirf EMA cross par aata hai (bahut kam). Zyada mauqon ke liye Settings → Signal mode → Active.</p>' : ''}`;
      return;
    }
    if (a.kind === 'wait') {
      box.innerHTML = `<div class="act-head">Abhi koi trade na lagayein</div>
        <p class="act-why">${esc(a.why)}</p>
        <p class="act-small">Jab ${MODE().tf} aur 4H trend ek taraf honge to yahan agla mauqa aur us ki price dikhegi. Signal banne par phone par alarm bhi aayega.</p>`;
      return;
    }
    const t = a.t, side = t.side, plat = PLATFORMS.byId(settings.platform).short;
    const up = a.dir > 0 ? 'upar' : 'neeche', down = a.dir > 0 ? 'neeche' : 'upar';
    const slLoss = money(a.riskUsd), tpWin = money(a.riskUsd * GS.CONFIG.TARGET_R), halfWin = money(a.riskUsd * GS.CONFIG.TP1_R / 2);
    const val = (id, v) => `<b class="act-val" id="${id}">${v}</b><button class="copy" data-copy="${id}" type="button">Copy</button>`;
    const steps = [
      `<li><span>Stop Loss lagayein</span>${val('acSL', fmtP(t.sl))}<small>Price yahan aayi to trade khud band ho jayegi. Nuqsan takreeban ${slLoss}.</small></li>`,
      `<li><span>Take Profit lagayein</span>${val('acTP', fmtP(t.tp2))}<small>Price yahan aayi to trade khud band ho jayegi. Munafa takreeban ${tpWin}.</small></li>`,
      `<li><span>Jab price ${fmtP(t.tp1)} par aaye</span><small>Aadha lot band kar dein (takreeban ${halfWin} munafa) aur Stop Loss ko entry ${fmtP(t.entry)} par le aayein. Is ke baad baqi trade mein nuqsan nahi hoga.</small></li>`,
    ];
    if (a.kind === 'enter') {
      if (!a.order.available) {
        box.innerHTML = `<div class="act-head">Is platform par ye trade nahi lag sakti</div><p class="act-why">${esc(a.order.reason)}</p>`;
        return;
      }
      const btn = side === 'BUY' ? 'Buy' : 'Sell', other = side === 'BUY' ? 'Sell' : 'Buy';
      box.innerHTML = `<details class="act-more"><summary>Step by step kaise lagayein (${esc(plat)})</summary>
        ${t.pending ? `<p class="act-why">${inst.name} abhi ${fmtP(t.now)} par hai. Rukh ${a.dir > 0 ? 'upar ↑' : 'neeche ↓'} hai lekin price thori ${a.dir > 0 ? 'neeche' : 'upar'} chali gayi hai. Seedha ${side} ki bajaye ${PLAT()} mein ye pending order abhi laga dein: price ${fmtP(t.entry)} tak wapas aayi to ${side} khud khul jayega.</p>` : a.trend ? `<p class="act-why">${inst.name} ki abhi ki price ${fmtP(t.entry)} hai aur rukh ${a.dir > 0 ? 'upar ↑' : 'neeche ↓'} hai. Is price par ${side} lagayein:</p>` : ''}
        <ol class="act-steps">
          ${t.pending ? `<li><span>${esc(plat)} mein <b>Pending Order → ${btn} Stop</b></span>${val('acPx', fmtP(t.entry))}<small>Ye order ki price hai. Size: ${esc(a.order.sizeText)}. ${t.pendingHours} ghante mein na chale to delete kar dein.</small></li>` : `<li><span>${esc(plat)} mein ${inst.id} ka <b>${side}</b> order kholein</span>${val('acSize', esc(a.order.sizeText))}<small>${btn} ka button dabana hai, ${other} ka nahi.</small></li>`}
          ${steps.join('')}
        </ol>
        <p class="act-small">Aapke broker ki price ${fmtP(t.entry)} se alag ho to: Stop Loss apni entry se ${fmtP(t.slDist)} ${down}, aur Take Profit ${fmtP(t.slDist * GS.CONFIG.TARGET_R)} ${up} rakhein.</p>
        ${t.pending ? '<p class="act-small"><b>Imaandari se:</b> 2.5 saal mein aise pending orders mein se ~36% jeete; jeet 3 guna hone ki wajah se har $1 nuqsan par ~$1.27 munafa. Signal aur trend trade se kamzor, is liye risk 0.5-1% rakhein.</p>' : ''}
        ${a.trend && !t.pending ? '<p class="act-small"><b>Imaandari se:</b> ye khaas signal nahi, trend ke saath trade hai. 2.5 saal mein aisi trades mein se ~38% jeetin, lekin jeet (3R) haar (1R) se teen guna hone ki wajah se har $1 nuqsan par ~$1.4 munafa hua. "NAYA SIGNAL" wali trade is se behtar hoti hai. Har trade par risk 1% ya kam.</p>' : ''}
        ${!a.trend && !t.pending ? '<p class="act-small">Ye strategy ka asal signal hai (sab se mazboot qisam). Phir bhi har trade nahi jeetti: SL zaroor lagayein aur risk 1% ya kam rakhein.</p>' : ''}</details>`;
      return;
    }
    // late: no new entry, but tell people already in the trade what to do
    const held = t.tp1Hit
      ? `<li><span>Stop Loss ko entry par le aayein</span>${val('acSL', fmtP(t.entry))}<small>TP1 ho chuka hai. Aadha lot band kar dein (agar nahi kiya) aur SL entry par rakhein.</small></li>
         <li><span>Take Profit rehne dein</span>${val('acTP', fmtP(t.tp2))}</li>`
      : steps.join('');
    box.innerHTML = `<div class="act-head">Nayi trade na lagayein</div>
      <p class="act-why">${esc(a.why)}</p>
      <p class="act-sub">Agar aap ne ye ${side} trade pehle se li hui hai:</p>
      <ol class="act-steps">${held}</ol>`;
  }

  function renderOrder(order) {
    $('mt5Card').hidden = false;
    $('orderTitle').textContent = order.title;
    $('mt5Symbol').textContent = inst.id;
    $('orderNA').hidden = order.available;
    $('orderGrid').hidden = $('mtRisk').hidden = $('orderHow').hidden = !order.available;
    if (!order.available) { $('orderNA').textContent = order.reason; return; }
    $('orderGrid').innerHTML = order.fields.map((f, i) =>
      `<div><span>${esc(f.label)}</span><b id="of${i}">${esc(f.value)}</b>${f.copy ? `<button class="copy" data-copy="of${i}" type="button">Copy</button>` : ''}</div>`).join('');
    const r = order.risk;
    const extra = order.extra.filter(x => !(x.startsWith('Gold = PAXGUSDT') && !lastSource.startsWith('Binance')));
    $('mtRisk').innerHTML = `Risk: <span class="${r.tooBig ? 'bad' : ''}">${money(r.usd)} (${fmt(r.pct, 1)}%)</span>`
      + extra.map(x => ' · ' + esc(x)).join('')
      + (r.tooBig ? `<br><span class="bad">Balance ke hisaab se sab se chhota order bhi ${fmt(settings.risk, 1)}% se zyada risk hai.</span>` : '');
    $('orderHowTitle').textContent = order.platform.short + ' mein kaise lagayein';
    $('orderSteps').innerHTML = order.steps.map(x => `<li>${x}</li>`).join(''); // steps are built by platforms.js from numbers only
  }

  function renderChecks(checks) {
    const el = $('checks');
    if (!checks) { el.hidden = true; $('whyWrap').hidden = true; return; }
    el.innerHTML = checks.map(c => `<li class="${c.ok ? '' : 'bad'}">${esc(c.label)}</li>`).join('');
    el.hidden = false; $('whyWrap').hidden = false;
  }

  function renderReport(candles, btF, btN, lastClosed) {
    const v = MARKETS.grade(inst, settings.mode);
    const md = GS.MODES[settings.mode];
    $('verdictCard').className = 'card verdict ' + v;
    $('verdictText').textContent = MARKETS.GRADE_LABEL[v] + ' · ' + inst.id + ' · ' + md.name;
    const pfTxt = btF.profitFactor == null ? '—' : btF.profitFactor === Infinity ? '∞' : fmt(btF.profitFactor);
    const modeNote = settings.mode === 'safe' || inst.id !== 'XAUUSD' ? ''
      : settings.mode === 'active' ? ' Active mode: 2.5 saal mein har mahine ~6 signal, profit factor ~1.5, lekin Safe se zyada loss wali trades.'
      : ' Scalp 15m: 2 saal mein har mahine ~19 signal, lekin win sirf ~31% (10 mein se ~7 SL) aur lagatar 12 loss tak aaye. Risk 0.5% ya kam rakhein.';
    $('verdictNote').textContent = MARKETS.TEST_NOTE[v] + modeNote + ` Pichle ${Math.round((candles[lastClosed].t - candles[0].t) / (24 * H))} din: profit factor ${pfTxt}.`;

    $('bPeriod').textContent = Math.round((candles[lastClosed].t - candles[0].t) / (24 * H)) + ' din';
    const days = (candles[lastClosed].t - candles[0].t) / (24 * H);
    const pct = b => b.winRate == null ? '—' : Math.round(b.winRate * 100) + '%';
    const r = b => (b.totalR >= 0 ? '+' : '') + fmt(b.totalR, 1) + 'R';
    const pf = b => b.profitFactor == null ? '—' : b.profitFactor === Infinity ? '∞' : fmt(b.profitFactor);
    const rows = [
      ['Trades', b => b.count], ['Har mahine', b => fmt(b.count / days * 30, 1)], ['Win rate', pct], ['Total', r],
      ['Profit factor', pf], ['Max girawat', b => '-' + fmt(b.maxDD, 1) + 'R'], ['Lagatar loss', b => b.maxLossStreak],
    ];
    $('btBody').innerHTML = rows.map(([n, f]) => `<tr><td>${n}</td><td>${f(btF)}</td><td>${f(btN)}</td></tr>`).join('');

    const bt = settings.filter ? btF : btN;
    $('history').innerHTML = historyHtml(bt.trades, 12, candles[candles.length - 1].c);
    $('recent').innerHTML = historyHtml(bt.trades, 4, candles[candles.length - 1].c);
    const last30 = bt.trades.filter(t => t.result !== 'open' && t.time >= candles[lastClosed].t - 30 * 24 * H);
    const r30 = last30.reduce((s, t) => s + t.r, 0);
    $('recentSum').textContent = last30.length ? `Pichle 30 din: ${last30.length} trade, ${last30.filter(t => t.r > 0).length} munafe mein, kul ${r30 >= 0 ? '+' : ''}${fmt(r30, 1)}R` : 'Pichle 30 din mein koi trade band nahi hui.';
  }

  function historyHtml(trades, n, price) {
    const hist = trades.slice(-n).reverse();
    return hist.length ? hist.map(t => {
      const liveR = (price - t.entry) * (t.side === 'BUY' ? 1 : -1) / t.slDist;
      const label = t.result === 'open' ? (t.tp1Hit ? 'TP1 ho gaya, chal rahi ' : 'Chal rahi ') + (liveR >= 0 ? '+' : '') + fmt(liveR, 1) + 'R'
        : { tp: 'TP2', sl: t.tp1Hit ? 'SL (TP1 ke baad)' : 'SL', time: 'Time' }[t.exit] + ' ' + (t.r > 0 ? '+' : '') + fmt(t.r, 1) + 'R';
      const cls = t.result === 'open' ? 'open' : t.r > 0 ? 'win' : 'loss';
      return `<li><span><span class="tag ${t.side.toLowerCase()}">${t.side}</span> ${fmtP(t.entry)} · ${fmtTime(t.time + MODE().iv)}</span><span class="res ${cls}">${label}</span></li>`;
    }).join('') : '<li class="muted">Is data mein koi signal nahi bana.</li>';
  }

  // ---------- chart ----------
  // Visual chart scan: overlays (swings, patterns, pivots, trendline) revealed by a sweeping scan line.
  let scanProg = 1, scanning = false, showMarks = true;
  const PT_SHORT = { bullEngulf: 'Engulf ▲', bearEngulf: 'Engulf ▼', hammer: 'Hammer', shootingStar: 'Star', doji: 'Doji',
    bosUp: 'Break ▲', bosDown: 'Break ▼', bullDiv: 'Div ▲', bearDiv: 'Div ▼', doubleBottom: 'W bottom', doubleTop: 'M top' };
  function chartMarks(candles, ind, s, lc) {
    const sw = [];
    for (let j = Math.max(2, s - 30); j <= lc - 2; j++) {
      const c = candles[j];
      if (c.h > candles[j - 1].h && c.h > candles[j - 2].h && c.h >= candles[j + 1].h && c.h >= candles[j + 2].h) sw.push({ j, t: 'H', v: c.h });
      if (c.l < candles[j - 1].l && c.l < candles[j - 2].l && c.l <= candles[j + 1].l && c.l <= candles[j + 2].l) sw.push({ j, t: 'L', v: c.l });
    }
    let pH = null, pL = null;
    for (const p of sw) {
      if (p.t === 'H') { p.lab = pH ? (p.v > pH.v ? 'HH' : 'LH') : 'H'; pH = p; } else { p.lab = pL ? (p.v > pL.v ? 'HL' : 'LL') : 'L'; pL = p; }
    }
    const pts = [];
    for (let i = Math.max(s + 36, 62); i <= lc; i++) for (const k of GS.scanPatterns(ind, candles, i)) if (PT_SHORT[k] && k !== 'doji') pts.push({ i, k, dir: GS.PATTERNS[k].dir });
    return { swings: sw.filter(p => p.j >= s), pts };
  }
  function runChartScan() {
    if (!lastView || scanning) return;
    showTab('analysis'); scanning = true; showMarks = true; $('chkMarks').checked = true;
    $('btnScan').disabled = true; $('btnScan').textContent = '🔍 Scanning…';
    const t0 = performance.now(), dur = 2600;
    const step = now => {
      scanProg = Math.min(1, (now - t0) / dur);
      drawChart();
      if (scanProg < 1) requestAnimationFrame(step);
      else { scanning = false; drawChart(); $('btnScan').disabled = false; $('btnScan').textContent = '🔍 Dobara scan'; renderScanSummary(); }
    };
    $('scanSummary').textContent = 'Chart scan ho raha hai: swing points, patterns, support/resistance…';
    requestAnimationFrame(step);
  }
  function renderScanSummary() {
    if (!lastView) return;
    const { candles, ind, lastClosed } = lastView, N = Math.min(72, candles.length), s = candles.length - N;
    const m = chartMarks(candles, ind, s, lastClosed);
    const lastH = m.swings.filter(p => p.t === 'H').slice(-2), lastL = m.swings.filter(p => p.t === 'L').slice(-2);
    const struct = lastH.length === 2 && lastL.length === 2 ? (lastH[1].v > lastH[0].v && lastL[1].v > lastL[0].v ? 'upar ka (HH + HL)' : lastH[1].v < lastH[0].v && lastL[1].v < lastL[0].v ? 'neeche ka (LH + LL)' : 'mila-jula (range)') : 'abhi saaf nahi';
    const up = m.pts.filter(p => p.dir > 0).length, dn = m.pts.filter(p => p.dir < 0).length;
    const st = lastStrength;
    $('scanSummary').innerHTML = `<b>Scan mukammal:</b> ${m.swings.length} swing points · ${m.pts.length} patterns (${up} ▲, ${dn} ▼) · structure ${struct}.`
      + (st ? ` <b>Andaza:</b> ${st.score < 4 ? 'koi saaf rukh nahi' : (st.dir > 0 ? 'UPAR ↑' : 'NEECHE ↓') + ` (trend ${st.score}/7)`}.` : '')
      + ' <small>Patterns ka purana nateeja ~50-54% raha (Chart scanner card dekhein); faisla Home card ke signal par karein.</small>';
  }

  function drawChart() {
    if (!lastView) return;
    const cv = $('chart'), ctx = cv.getContext('2d');
    const dpr = window.devicePixelRatio || 1, W = cv.clientWidth, Hh = cv.clientHeight;
    if (!W) return; // tab hidden
    cv.width = W * dpr; cv.height = Hh * dpr; ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, Hh);
    const { candles, ind, bt } = lastView;
    const N = Math.min(72, candles.length), s = candles.length - N;
    const vis = candles.slice(s);
    const active = bt.trades.length && bt.trades[bt.trades.length - 1].result === 'open' ? bt.trades[bt.trades.length - 1] : null;
    let lo = Math.min(...vis.map(c => c.l)), hi = Math.max(...vis.map(c => c.h));
    if (active) { lo = Math.min(lo, active.sl, active.tp2); hi = Math.max(hi, active.sl, active.tp2); }
    const pad = (hi - lo) * 0.06; lo -= pad; hi += pad;
    const right = 54, plotW = W - right, cw = plotW / N;
    const y = p => (hi - p) / (hi - lo) * Hh;
    const css = getComputedStyle(document.documentElement);
    const col = n => css.getPropertyValue(n).trim();

    // label positions of trade levels, used to keep the right-hand labels from overlapping
    const levelYs = active ? [active.tp2, active.tp1, active.entry, active.sl].map(p => y(p)) : [];
    const lastY = y(candles[candles.length - 1].c);
    const busy = yy => levelYs.concat([lastY]).some(v => Math.abs(v - yy) < 13);

    // grid + price labels
    ctx.font = '10px system-ui, sans-serif'; ctx.fillStyle = col('--muted'); ctx.strokeStyle = col('--line'); ctx.lineWidth = 1;
    for (let k = 0; k <= 4; k++) {
      const p = lo + (hi - lo) * k / 4, yy = Math.round(y(p)) + 0.5;
      ctx.beginPath(); ctx.moveTo(0, yy); ctx.lineTo(plotW, yy); ctx.stroke();
      if (!busy(yy)) ctx.fillText(fmtP(p), plotW + 4, Math.min(Hh - 2, Math.max(10, yy + 3)));
    }
    // candles
    vis.forEach((c, k) => {
      const x = k * cw + cw / 2, upC = c.c >= c.o;
      ctx.strokeStyle = ctx.fillStyle = upC ? col('--buy') : col('--sell');
      ctx.beginPath(); ctx.moveTo(x, y(c.h)); ctx.lineTo(x, y(c.l)); ctx.stroke();
      const bh = Math.max(1, Math.abs(y(c.o) - y(c.c)));
      ctx.fillRect(x - Math.max(1, cw * 0.32), Math.min(y(c.o), y(c.c)), Math.max(2, cw * 0.64), bh);
    });
    // EMAs
    const line = (arr, color) => {
      ctx.strokeStyle = color; ctx.lineWidth = 1.5; ctx.beginPath(); let started = false;
      for (let k = 0; k < N; k++) { const v = arr[s + k]; if (v == null) continue; const x = k * cw + cw / 2;
        if (!started) { ctx.moveTo(x, y(v)); started = true; } else ctx.lineTo(x, y(v)); }
      ctx.stroke(); ctx.lineWidth = 1;
    };
    line(ind.e21, '#5aa9ff'); line(ind.e50, '#c084fc');
    // ---- scan overlays (revealed up to the scan line) ----
    const progX = scanProg * plotW, lc = lastView.lastClosed;
    if (showMarks) {
      const m = chartMarks(candles, ind, s, lc), xOf = i => (i - s) * cw + cw / 2;
      // pivots (from the technical summary), thin dashed lines with a left label
      if (tech && tech.pivots && inst.binance) {
        ctx.font = '9px system-ui, sans-serif';
        for (const [n, p] of tech.pivots) {
          if (p < lo || p > hi) continue;
          const yy = Math.round(y(p)) + 0.5, c = n[0] === 'R' ? col('--sell') : n[0] === 'S' ? col('--buy') : col('--gold');
          ctx.globalAlpha = 0.45; ctx.strokeStyle = c; ctx.setLineDash([2, 4]);
          ctx.beginPath(); ctx.moveTo(0, yy); ctx.lineTo(Math.min(progX, plotW), yy); ctx.stroke(); ctx.setLineDash([]); ctx.globalAlpha = 1;
          if (progX > 30) { ctx.fillStyle = c; ctx.fillText(n === 'Pivot' ? 'P' : n, 3, yy - 2); }
        }
      }
      // trendline through the last two swing lows (uptrend) or highs (downtrend)
      const H2 = m.swings.filter(p => p.t === 'H').slice(-2), L2 = m.swings.filter(p => p.t === 'L').slice(-2);
      const tl = lastStrength && lastStrength.dir > 0 ? L2 : lastStrength && lastStrength.dir < 0 ? H2 : null;
      if (tl && tl.length === 2 && (tl[1].v - tl[0].v) * lastStrength.dir > 0 && xOf(tl[1].j) <= progX) {
        const [a1, a2] = tl, slope = (a2.v - a1.v) / (a2.j - a1.j), endJ = s + N - 1;
        ctx.strokeStyle = lastStrength.dir > 0 ? col('--buy') : col('--sell'); ctx.globalAlpha = 0.8; ctx.lineWidth = 1.5;
        ctx.beginPath(); ctx.moveTo(xOf(a1.j), y(a1.v)); ctx.lineTo(Math.min(progX, xOf(endJ)), y(a1.v + slope * (Math.min((progX - cw / 2) / cw + s, endJ) - a1.j))); ctx.stroke();
        ctx.globalAlpha = 1; ctx.lineWidth = 1;
      }
      // swing labels (skip any label that would sit on top of one already drawn)
      const used = [], free = (x, yy, w) => { if (used.some(u => Math.abs(u[0] - x) < (u[2] + w) / 2 && Math.abs(u[1] - yy) < 10)) return false; used.push([x, yy, w]); return true; };
      ctx.font = 'bold 9px system-ui, sans-serif'; ctx.textAlign = 'center';
      for (const p of m.swings) {
        const x = xOf(p.j); if (x > progX) continue;
        const good = p.lab === 'HH' || p.lab === 'HL';
        ctx.fillStyle = p.lab.length < 2 ? col('--muted') : good ? col('--buy') : col('--sell');
        const ly = p.t === 'H' ? y(p.v) - 4 : y(p.v) + 11; if (free(x, ly, 14)) ctx.fillText(p.lab, x, ly);
      }
      // pattern markers
      ctx.font = '8px system-ui, sans-serif';
      for (const p of m.pts) {
        const x = xOf(p.i); if (x > progX) continue;
        const c = candles[p.i], top = p.dir < 0 || (p.dir === 0 && c.c >= c.o);
        const yy = top ? y(c.h) - 16 : y(c.l) + 18, ty = top ? yy - 5 : yy + 10;
        if (!free(x, ty, 34)) continue;
        ctx.fillStyle = p.dir > 0 ? col('--buy') : p.dir < 0 ? col('--sell') : col('--wait');
        ctx.beginPath(); ctx.arc(x, yy, 3, 0, Math.PI * 2); ctx.fill();
        ctx.fillText(PT_SHORT[p.k], x, ty);
      }
      ctx.textAlign = 'start';
    }
    // ---- the scan line itself ----
    if (scanning) {
      const g = ctx.createLinearGradient(progX - 40, 0, progX, 0);
      g.addColorStop(0, 'rgba(90,169,255,0)'); g.addColorStop(1, 'rgba(90,169,255,0.28)');
      ctx.fillStyle = g; ctx.fillRect(Math.max(0, progX - 40), 0, 40, Hh);
      ctx.strokeStyle = '#5aa9ff'; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(progX, 0); ctx.lineTo(progX, Hh); ctx.stroke(); ctx.lineWidth = 1;
      ctx.fillStyle = '#5aa9ff'; ctx.font = 'bold 10px system-ui, sans-serif';
      ctx.fillText('SCANNING ' + Math.round(scanProg * 100) + '%', Math.min(progX + 6, plotW - 90), 14);
    }
    // trade markers
    for (const t of bt.trades) {
      if (t.index < s) continue;
      const x = (t.index - s) * cw + cw / 2, c = candles[t.index], buy = t.side === 'BUY';
      ctx.fillStyle = buy ? col('--buy') : col('--sell');
      const yy = buy ? y(c.l) + 10 : y(c.h) - 10;
      ctx.beginPath();
      if (buy) { ctx.moveTo(x, yy - 6); ctx.lineTo(x - 5, yy + 3); ctx.lineTo(x + 5, yy + 3); }
      else { ctx.moveTo(x, yy + 6); ctx.lineTo(x - 5, yy - 3); ctx.lineTo(x + 5, yy - 3); }
      ctx.fill();
    }
    // active levels
    if (active) {
      const lvl = (p, color, text) => {
        const yy = Math.round(y(p)) + 0.5;
        ctx.setLineDash([4, 3]); ctx.strokeStyle = color; ctx.beginPath(); ctx.moveTo(0, yy); ctx.lineTo(plotW, yy); ctx.stroke(); ctx.setLineDash([]);
        ctx.fillStyle = color; ctx.fillRect(plotW, yy - 7, right, 14);
        ctx.fillStyle = '#0b0d12'; ctx.font = 'bold 9px system-ui, sans-serif'; ctx.fillText(text, plotW + 3, yy + 3);
      };
      lvl(active.tp2, col('--buy'), 'TP2'); lvl(active.tp1, col('--buy'), 'TP1');
      lvl(active.entry, col('--gold'), 'ENTRY'); lvl(active.sl, col('--sell'), 'SL');
    }
    // last price: line across the plot, label nudged off any level label it would cover
    const lp = candles[candles.length - 1].c;
    let ly = Math.round(lastY) + 0.5;
    ctx.strokeStyle = col('--text'); ctx.globalAlpha = 0.35; ctx.beginPath(); ctx.moveTo(0, ly); ctx.lineTo(plotW, ly); ctx.stroke(); ctx.globalAlpha = 1;
    for (let tries = 0; tries < 4; tries++) {
      const hit = levelYs.find(v => Math.abs(v - ly) < 14);
      if (hit == null) break;
      ly = hit + (ly >= hit ? 14 : -14);
    }
    ly = Math.min(Hh - 7, Math.max(7, ly));
    ctx.fillStyle = col('--text'); ctx.fillRect(plotW, ly - 7, right, 14);
    ctx.fillStyle = '#0b0d12'; ctx.font = 'bold 9px system-ui, sans-serif'; ctx.fillText(fmtP(lp), plotW + 3, ly + 3);
  }

  // ---------- notifications (in-app; cloud ntfy handles the app-closed case) ----------
  async function showNotification(title, body) {
    try {
      const reg = 'serviceWorker' in navigator ? await navigator.serviceWorker.getRegistration() : null;
      if (reg) { await reg.showNotification(title, { body, icon: 'icons/icon-192.png', badge: 'icons/icon-192.png', tag: 'nt-signal', renotify: true, vibrate: [200, 100, 200] }); return true; }
      new Notification(title, { body, icon: 'icons/icon-192.png' });
      return true;
    } catch { return false; }
  }

  async function maybeNotify(sig) {
    const key = 'nt_alert_' + inst.id + (settings.mode === 'safe' ? '' : '_' + settings.mode), id = sig.time + sig.side;
    const prev = store.get(key, null);
    if (prev === String(id)) return;
    store.set(key, id);
    if (prev === null) return; // first time this market is opened: don't alert for an old running trade
    beep();
    if (!('Notification' in window) || Notification.permission !== 'granted') return;
    showNotification(`${inst.id} ${sig.side} signal`,
      `Entry ${fmtP(sig.entry)} | SL ${fmtP(sig.sl)} | TP1 ${fmtP(sig.tp1)} | TP2 ${fmtP(sig.tp2)}`);
  }

  function beep() {
    try {
      const ac = new (window.AudioContext || window.webkitAudioContext)();
      [0, 0.25].forEach(d => { const o = ac.createOscillator(), g = ac.createGain(); o.connect(g); g.connect(ac.destination);
        o.frequency.value = 880; g.gain.value = 0.12; o.start(ac.currentTime + d); o.stop(ac.currentTime + d + 0.18); });
    } catch { /* blocked */ }
  }

  function showNotifyState() {
    const el = $('notifyState');
    if (!('Notification' in window)) { el.textContent = 'Is browser mein notifications nahi hain. Mobile alerts ke liye ntfy use karein.'; return; }
    el.textContent = {
      granted: 'ON hain. App khuli ya background mein ho to naye signal par alert aayega.',
      denied: 'Block hain. Phone settings → Apps → Chrome/Naseem Trader → Notifications allow karein.',
      default: 'Abhi OFF hain.',
    }[Notification.permission];
  }

  // Wipe everything that belongs to the previous market so no stale numbers are ever shown.
  function clearView(note) {
    lastView = null;
    ['price', 'change', 'source', 'signalText', 'signalChip', 'mTrend', 'mHtf', 'mRsi', 'mAtr', 'bPeriod', 'verdictText']
      .forEach(id => ($(id).textContent = '—'));
    $('signalNote').textContent = note || '';
    $('verdictNote').textContent = '';
    $('signalCard').classList.remove('buy', 'sell', 'wait');
    ['tradeBox', 'mt5Card', 'checks', 'actionBox', 'priceNote', 'whyWrap', 'meter', 'shortTerm', 'newsWarn'].forEach(id => ($(id).hidden = true));
    // nothing from the previous market may stay on screen
    shown = null; lastStrength = null; tech = null; techFor = '';
    $('quality').textContent = '';
    $('outlook').textContent = note || '—';
    $('homeInfo').innerHTML = '';
    $('analysisVerdict').textContent = '—'; $('analysisChecks').innerHTML = ''; $('analysis').innerHTML = '';
    $('techBody').innerHTML = '<tr><td colspan="4" class="muted">—</td></tr>';
    $('pivots').innerHTML = '<li class="muted">—</li>';
    $('recent').innerHTML = '<li class="muted">—</li>'; $('recentSum').textContent = '';
    $('callsSum').textContent = '—'; $('callsList').innerHTML = '';
    $('monthBody').innerHTML = '<tr><td colspan="5" class="muted">—</td></tr>';
    $('btBody').innerHTML = '<tr><td colspan="3" class="muted">—</td></tr>';
    $('history').innerHTML = '<li class="muted">—</li>';
    const cv = $('chart'); cv.getContext('2d').clearRect(0, 0, cv.width, cv.height);
  }

  // ---------- UI helpers ----------
  function setStatus(kind, text) { $('statusDot').className = 'dot ' + kind; $('statusText').textContent = text; }
  function showBanner(text, isErr) { const b = $('banner'); b.textContent = text; b.hidden = !text; b.classList.toggle('err', !!isErr); }
  let toastT;
  function toast(text) { const t = $('toast'); t.textContent = text; t.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => (t.hidden = true), 1800); }

  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); }
    catch {
      const ta = document.createElement('textarea'); ta.value = text; document.body.appendChild(ta); ta.select();
      try { document.execCommand('copy'); } catch { /* ignore */ } ta.remove();
    }
    toast('Copy ho gaya: ' + text);
  }

  function showTab(name) {
    document.querySelectorAll('.tab').forEach(t => (t.hidden = t.id !== 'tab-' + name));
    document.querySelectorAll('.tab-btn').forEach(b => b.classList.toggle('active', b.dataset.tab === name));
    store.set('nt_tab', name);
    window.scrollTo(0, 0);
    if (name === 'analysis') requestAnimationFrame(drawChart);
  }

  function marketHintText(m, mode) {
    const g = MARKETS.grade(m, mode);
    const best = m.pick ? ` Is market ke liye behtareen mode: ${GS.modeOf(m.pick).name}.` : ' Is market par koi mode achha nahi nikla. Trade na karein ya bahut kam risk lein.';
    return `${GS.modeOf(mode).name} mode: ${MARKETS.GRADE_LABEL[g]}. ${MARKETS.TEST_NOTE[g]}${best}` + (m.td && !m.binance ? ' Is market ke liye TwelveData key zaroori hai.' : '');
  }

  // ---------- broker price calibration ----------
  function brokerAdj() {
    try { const v = JSON.parse(store.get('nt_badj_' + inst.id, 'null')); return v && isFinite(v.adj) ? v.adj : 0; } catch { return 0; }
  }
  function showCalibInfo() {
    $('calibSym').textContent = inst.id;
    let v = null; try { v = JSON.parse(store.get('nt_badj_' + inst.id, 'null')); } catch { /* ignore */ }
    if (v && isFinite(v.adj)) $('calibInfo').textContent = `Milaya hua: ${inst.id} ${v.adj >= 0 ? '+' : ''}${fmtP(v.adj)} (${fmtTime(v.t)}). App ki prices, Entry, SL aur TP ab aapke MT5 ke hisaab se hain. Kuch dino baad ya broker badalne par dobara milayein.`;
  }

  function applyMarketUI() {
    $('marketPill').textContent = inst.id + ' · ' + GS.MODES[settings.mode].name + ' · ' + PLATFORMS.byId(settings.platform).short;
    if ($('platTabs')) renderPlatTabs();
    $('chartTf').textContent = MODE().tf;
    showCalibInfo();
    $('trendTf').textContent = MODE().tf;
    const topic = MARKETS.topicFor(inst.id, settings.mode);
    $('topic').textContent = topic;
    $('ntfyLink').href = 'https://ntfy.sh/' + topic;
    $('setContract').placeholder = 'Default: ' + inst.contract;
    const needKey = inst.td && !inst.binance;
    $('marketHint').textContent = marketHintText(inst, settings.mode);
    $('topicAll').textContent = MARKETS.ALL_TOPIC;
  }

  // ---------- loop ----------
  let pending = false;
  async function refresh() {
    if (loading) { pending = true; return; } // run again once the current load finishes
    loading = true; pending = false;
    const seq = ++loadSeq, forInst = inst.id;
    $('btnRefresh').classList.add('spin');
    try {
      const { candles, source, offset } = await loadCandles();
      if (seq !== loadSeq || forInst !== inst.id) return; // market changed meanwhile
      lastData = { candles, source, offset };
      render(candles, source, offset);
      scan(); // other markets, at most every 5 minutes
    } catch (e) {
      setStatus('err', 'Error');
      showBanner((e.needKey ? '' : 'Data load nahi hua: ') + e.message, true);
      if (e.needKey) clearView('Settings mein TwelveData key daalein.');
    } finally {
      loading = false;
      $('btnRefresh').classList.remove('spin');
      if (pending) refresh();
    }
  }

  // Live price tick every 5s for Binance-fed markets (hero price only), so it moves with MT5.
  let tickTimer = null;
  function startTicker() {
    clearInterval(tickTimer);
    if (!inst.binance || (inst.td && settings.key)) return;
    tickTimer = setInterval(async () => {
      if (document.hidden || !lastData || loading) return;
      try {
        const r = await fetch(`https://data-api.binance.vision/api/v3/ticker/price?symbol=${inst.binance}`, { cache: 'no-store' });
        let p = +(await r.json()).price;
        if (!(p > 0)) return;
        const onBinance = PLATFORMS.byId(settings.platform).kind.startsWith('binance');
        if (!onBinance) { if (lastData.offset != null) p += lastData.offset; p += brokerAdj(); }
        $('price').textContent = fmtP(p);
        renderMyTrades(p); // live P/L of the user's own trades every 5s
        checkPriceAlerts(p);
      } catch { /* next tick */ }
    }, 5000);
  }

  function schedule() {
    startTicker();
    clearInterval(timer);
    const usingTD = inst.td && settings.key;
    timer = setInterval(refresh, usingTD ? 5 * 60 * 1000 : 60 * 1000); // TwelveData free: 800 calls/day
  }

  // ---------- init ----------
  $('setMarket').innerHTML = MARKETS.INSTRUMENTS.map(m =>
    `<option value="${m.id}">${m.name} (${m.id})${m.pick ? ' · ' + MARKETS.GRADE_LABEL[MARKETS.grade(m, m.pick)] + ' (' + GS.modeOf(m.pick).name + ')' : ' · ✗ Kamzor/Ghaata'}</option>`).join('');
  $('setMarket').value = inst.id;
  $('setMode').value = settings.mode;
  const modeHint = () => {
    const m = GS.MODES[$('setMode').value];
    const v = $('setMode').value;
    $('modeHint').textContent = v === 'active'
      ? `1H chart. Har mahine takreeban ${m.perMonth} signal (Gold). Trend mein pullback par bhi entry deta hai. Loss wali trades bhi aati hain (win ~${m.win}%), is liye risk 1% ya kam rakhein.`
      : v === 'scalp'
        ? `15 minute chart. Har mahine takreeban ${m.perMonth} signal (Gold), lekin 10 mein se ~7 trade SL par band hoti hain (win ~${m.win}%) aur lagatar 10-12 loss bhi aa sakte hain. Munafa kam aur TP wali bari trades se aata hai. Risk 0.5% ya kam. Signal 15-20 minute mein purana ho jata hai. Is ka mobile alert topic alag hai (neeche).`
        : `1H chart. Har mahine takreeban ${m.perMonth} signal (Gold), win ~${m.win}%. Kai hafte signal na aana normal hai. Is ka mobile alert topic alag hai (neeche).`;
  };
  modeHint();
  $('setMode').addEventListener('change', () => { modeHint(); $('marketHint').textContent = marketHintText(MARKETS.byId($('setMarket').value), $('setMode').value); });
  $('setPlatform').innerHTML = PLATFORMS.PLATFORMS.map(p => `<option value="${p.id}">${p.name}</option>`).join('');
  $('setPlatform').value = PLATFORMS.byId(settings.platform).id;
  $('setBroker').innerHTML = PLATFORMS.BROKERS.map(b => `<option value="${b.id}">${esc(b.name)}</option>`).join('');
  $('setBroker').value = PLATFORMS.brokerById(settings.broker).id;
  const platformHint = () => {
    const p = PLATFORMS.byId($('setPlatform').value);
    const m = MARKETS.byId($('setMarket').value);
    const br = PLATFORMS.brokerById($('setBroker').value);
    const na = p.kind.startsWith('binance') && !PLATFORMS.BINANCE[m.id];
    const brNa = br.platforms.length && !br.platforms.includes(p.id) && !p.kind.startsWith('binance') && p.id !== 'other';
    $('platformHint').innerHTML = esc(p.hint) + (na ? `<br><span class="bad">${esc(m.name)} Binance par nahi milta. Is market ke liye MT5 chunein.</span>` : '')
      + (br.id !== 'none' ? `<br>${esc(br.name)}: ${br.platforms.map(id => PLATFORMS.byId(id).short).join(', ')} · Gold ka naam <b>${br.gold.map(esc).join(' / ')}</b>${br.note ? ' · ' + esc(br.note) : ''} <small>(apne Market Watch mein confirm karein)</small>` : '')
      + (brNa ? `<br><span class="bad">${esc(br.name)} par ${esc(p.short)} aam taur par nahi hota.</span>` : '');
  };
  $('setBroker').addEventListener('change', platformHint);
  platformHint();
  $('setPlatform').addEventListener('change', platformHint);
  $('setBalance').value = settings.balance;
  $('setRisk').value = settings.risk;
  $('setContract').value = settings.contract;
  $('setKey').value = settings.key;
  $('setFilter').checked = settings.filter;
  applyMarketUI();

  $('setMarket').addEventListener('change', () => {
    const m = MARKETS.byId($('setMarket').value);
    $('marketHint').textContent = marketHintText(m, $('setMode').value);
    platformHint();
  });

  $('btnSave').addEventListener('click', () => {
    const b = parseFloat($('setBalance').value), r = parseFloat($('setRisk').value), c = $('setContract').value.trim();
    const changedMarket = settings.market !== $('setMarket').value;
    settings.market = $('setMarket').value;
    settings.platform = $('setPlatform').value;
    settings.broker = $('setBroker').value; store.set('nt_broker', settings.broker);
    const changedMode = settings.mode !== $('setMode').value;
    const changedTf = GS.modeOf(settings.mode).tf !== GS.modeOf($('setMode').value).tf;
    settings.mode = ['safe', 'scalp'].includes($('setMode').value) ? $('setMode').value : 'active';
    settings.balance = b > 0 ? b : 1000;
    settings.risk = r > 0 && r <= 5 ? r : 1;
    settings.contract = parseFloat(c) > 0 ? c : '';
    fixContract(false);
    settings.key = $('setKey').value.trim();
    settings.filter = $('setFilter').checked;
    store.set('nt_market', settings.market); store.set('nt_balance', settings.balance); store.set('nt_risk', settings.risk);
    store.set('nt_contract', settings.contract); store.set('nt_key', settings.key); store.set('nt_filter', settings.filter ? '1' : '0'); store.set('nt_platform', settings.platform); store.set('nt_mode', settings.mode);
    $('setBalance').value = settings.balance; $('setRisk').value = settings.risk; $('setContract').value = settings.contract;
    inst = MARKETS.byId(settings.market);
    if (changedMarket || changedTf) { clearView('Loading…'); lastData = null; } // different candles needed
    else if (lastData) render(lastData.candles, lastData.source, lastData.offset); // platform/risk change shows instantly
    applyMarketUI();
    toast('Save ho gaya' + (changedMarket ? ': ab ' + inst.id + ' ke signal' : changedMode ? ': ' + GS.MODES[settings.mode].name + ' mode' : ''));
    schedule();
    refresh();
    if (changedMarket) showTab('signal');
  });

  $('actionBox').addEventListener('click', e => {
    const btn = e.target.closest('.copy[data-copy]');
    if (btn) copyText($(btn.dataset.copy).textContent);
  });
  $('orderGrid').addEventListener('click', e => {
    const btn = e.target.closest('.copy[data-copy]');
    if (btn) copyText($(btn.dataset.copy).textContent);
  });
  $('copyTopic').addEventListener('click', () => copyText($('topic').textContent));
  $('copyTopicAll').addEventListener('click', () => copyText($('topicAll').textContent));
  $('btnCalib').addEventListener('click', () => {
    const mt = parseFloat($('setMt5Px').value);
    if (!(mt > 0)) { toast('MT5 ki price likhein'); return; }
    if (lastBasePrice == null || !lastData) { toast('Pehle data load hone dein'); return; }
    const adj = mt - lastBasePrice;
    if (Math.abs(adj) > lastBasePrice * 0.02) { toast('Farq 2% se zyada hai: symbol ya price check karein'); return; }
    store.set('nt_badj_' + inst.id, JSON.stringify({ adj, t: Date.now() }));
    $('setMt5Px').value = '';
    showCalibInfo();
    render(lastData.candles, lastData.source, lastData.offset);
    toast(`Mil gaya: ${adj >= 0 ? '+' : ''}${fmtP(adj)}`);
  });
  $('btnCalibReset').addEventListener('click', () => {
    store.set('nt_badj_' + inst.id, 'null');
    $('calibInfo').textContent = 'Reset ho gaya. App ab asal spot price dikhayegi.';
    if (lastData) render(lastData.candles, lastData.source, lastData.offset);
  });
  $('btnTook').addEventListener('click', takeTrade);
  $('smGrid').addEventListener('click', e => { const b = e.target.closest('.copy[data-copy]'); if (b) copyText($(b.dataset.copy).textContent); });
  $('btnScan').addEventListener('click', runChartScan);
  $('platTabs').addEventListener('click', e => { const b = e.target.closest('[data-plat]'); if (b && b.dataset.plat !== settings.platform) setPlatform(b.dataset.plat); });
  $('chkMarks').addEventListener('change', () => { showMarks = $('chkMarks').checked; drawChart(); });
  // Tools tab
  { const R = rkRules(); $('rkMaxLoss').value = R.maxLoss; $('rkDayLoss').value = R.dayLoss; $('rkMaxTrades').value = R.maxTrades; $('rkMinRR').value = R.minRR; }
  renderPriceAlerts();
  $('btnPaAdd').addEventListener('click', () => addPriceAlert($('paDir').value, parseFloat($('paPrice').value)));
  $('btnPaTrade').addEventListener('click', () => {
    const open = jGet().filter(j => (j.status === 'open') && j.market === inst.id).pop();
    if (!open) { toast('Pehle Home par "Meri trade" add karein'); return; }
    const buy = open.side === 'BUY';
    addPriceAlert(buy ? 'below' : 'above', open.sl, `${open.side} ka Stop Loss`);
    addPriceAlert(buy ? 'above' : 'below', open.tp2, `${open.side} ka Take Profit`);
  });
  $('paList').addEventListener('click', e => { const b = e.target.closest('.jdel'); if (!b) return; const a = paGet(); a.splice(+b.dataset.i, 1); paSet(a); renderPriceAlerts(); });
  $('btnRkFill').addEventListener('click', fillRiskForm);
  loadSkills(); setInterval(loadSkills, 30 * 60 * 1000);
  $('skIndex').addEventListener('click', e => { const b = e.target.closest('[data-sk]'); if (b) $('sk-' + b.dataset.sk).scrollIntoView({ behavior: 'smooth', block: 'start' }); });
  document.querySelectorAll('.sk-go').forEach(b => b.addEventListener('click', () => showTab(b.dataset.go)));
  $('btnRkCheck').addEventListener('click', runRiskCheck);
  $('btnTmFill').addEventListener('click', fillRiskForm);
  $('btnTmRun').addEventListener('click', runTimeMachine);
  $('btnAddTrade').addEventListener('click', openTradeForm);
  $('btnCancelTrade').addEventListener('click', () => { $('tradeForm').hidden = true; $('btnAddTrade').hidden = false; });
  $('tradeForm').addEventListener('submit', saveTrade);
  $('tradeForm').addEventListener('input', tradePreview);
  $('myTrades').addEventListener('click', e => {
    const c = e.target.closest('.lt-close'), d = e.target.closest('.lt-del');
    if (c) closeTrade(c.dataset.key);
    if (d && confirm('Ye trade list se hata dein?')) { jSet(jGet().filter(x => x.key !== d.dataset.key)); renderMyTrades(); renderJournal(lastView && lastView.candles); }
  });
  $('btnShare').addEventListener('click', async () => {
    const txt = signalText();
    if (!txt) return;
    if (navigator.share) { try { await navigator.share({ text: txt }); return; } catch { /* fall back to copy */ } }
    copyText(txt);
  });
  $('journal').addEventListener('click', e => {
    const b = e.target.closest('.jdel');
    if (!b) return;
    const a = jGet(); a.splice(+b.dataset.i, 1); jSet(a);
    if (!a.length) $('journal').innerHTML = '<li class="muted">Abhi koi trade save nahi.</li>';
    renderJournal(lastView && lastView.candles);
  });
  loadNews(); setInterval(loadNews, 30 * 60 * 1000);
  loadLiveRecord(); setInterval(loadLiveRecord, 10 * 60 * 1000);
  $('quick').addEventListener('click', e => {
    const btn = e.target.closest('.copy[data-copy]');
    if (btn) copyText($(btn.dataset.copy).textContent);
  });
  $('scanList').addEventListener('click', e => {
    const li = e.target.closest('li[data-m]');
    if (!li) return;
    $('setMarket').value = li.dataset.m; $('setMode').value = li.dataset.mode;
    $('btnSave').click(); // same path as saving Settings: switches market + mode and reloads
  });

  $('btnNotify').addEventListener('click', async () => {
    if (!('Notification' in window)) return showNotifyState();
    await Notification.requestPermission();
    showNotifyState();
  });
  $('btnTestNotify').addEventListener('click', async () => {
    if (!('Notification' in window) || Notification.permission !== 'granted') { toast('Pehle Notifications ON karein'); return; }
    beep();
    const ok = await showNotification('Naseem Trader test', inst.id + ' alerts theek kaam kar rahe hain.');
    toast(ok ? 'Test alert bhej diya' : 'Notification nahi ja saka');
  });

  document.querySelectorAll('.tab-btn').forEach(b => b.addEventListener('click', () => showTab(b.dataset.tab)));
  $('marketPill').addEventListener('click', () => showTab('settings'));
  $('btnRefresh').addEventListener('click', refresh);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
  window.addEventListener('resize', () => requestAnimationFrame(drawChart));

  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});

  // Auto-update: an installed PWA can keep running an old release for days. Check version.json
  // (never cached) on start and whenever the app comes to the front; if newer, reload once.
  const APP_VERSION = 40;
  async function checkUpdate() {
    try {
      const v = (await (await fetch('version.json?t=' + Date.now(), { cache: 'no-store' })).json()).version;
      if (v > APP_VERSION && sessionStorage.getItem('nt_reloaded') !== String(v)) {
        sessionStorage.setItem('nt_reloaded', String(v));
        const reg = 'serviceWorker' in navigator ? await navigator.serviceWorker.getRegistration() : null;
        if (reg) await reg.update().catch(() => {});
        location.reload();
      }
    } catch { /* offline: try again later */ }
  }
  checkUpdate();
  document.addEventListener('visibilitychange', () => { if (!document.hidden) checkUpdate(); });
  setInterval(checkUpdate, 15 * 60 * 1000);

  showTab(store.get('nt_tab', 'signal'));
  showNotifyState();
  schedule();
  refresh();
  if (migratedToActive) setTimeout(() => toast('Active mode ON: ab zyada signal milenge'), 800);
  fixContract(true);
  if (fromAlert) setTimeout(() => toast('Alert wali trade: ' + fromAlert), 900);
})();
