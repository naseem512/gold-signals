// Markets the app supports. Shared by the web app (window.MARKETS) and the cloud alert job (Node).
(function (root) {
  // usdPerPoint(price): dollars gained/lost per 1.00 price move on 1.00 lot.
  const INSTRUMENTS = [
    { id: 'XAUUSD', name: 'Gold', digits: 2, cost: 0.5, contract: 100, usdPerPoint: () => 100,
      binance: 'PAXGUSDT', spot: 'XAU', td: 'XAU/USD', closesWeekend: true, tested: 'strong',
      modes: { safe: 'strong', active: 'ok', scalp: 'weak' }, pick: 'active', breakout: true },
    { id: 'XAGUSD', name: 'Silver', digits: 3, cost: 0.03, contract: 5000, usdPerPoint: () => 5000,
      td: 'XAG/USD', closesWeekend: true, tested: 'weak', modes: { safe: 'weak', active: 'ok' }, pick: 'active' },
    { id: 'EURUSD', name: 'Euro / Dollar', digits: 5, cost: 0.00012, contract: 100000, usdPerPoint: () => 100000,
      td: 'EUR/USD', closesWeekend: true, tested: 'weak', modes: { safe: 'weak', active: 'loss' } },
    { id: 'GBPUSD', name: 'Pound / Dollar', digits: 5, cost: 0.00015, contract: 100000, usdPerPoint: () => 100000,
      td: 'GBP/USD', closesWeekend: true, tested: 'weak', modes: { safe: 'ok', active: 'weak' }, pick: 'safe' },
    { id: 'USDJPY', name: 'Dollar / Yen', digits: 3, cost: 0.015, contract: 100000, usdPerPoint: p => 100000 / p,
      td: 'USD/JPY', closesWeekend: true, tested: 'loss', modes: { safe: 'loss', active: 'loss' } },
    { id: 'BTCUSD', name: 'Bitcoin', digits: 2, cost: 15, contract: 1, usdPerPoint: () => 1,
      binance: 'BTCUSDT', closesWeekend: false, tested: 'weak', modes: { safe: 'weak', active: 'ok' }, pick: 'active' },
    { id: 'ETHUSD', name: 'Ethereum', digits: 2, cost: 1.2, contract: 1, usdPerPoint: () => 1,
      binance: 'ETHUSDT', closesWeekend: false, tested: 'weak', modes: { safe: 'ok', active: 'weak' }, pick: 'safe' },
  ];

  // Grades per market AND mode, from 2+ years of hourly data (Binance / Yahoo, Nov 2026), filter ON, costs included:
  //   strong = PF >= 1.8, both halves clearly profitable   ok = PF >= 1.15, both halves >= 1.0
  //   weak   = barely profitable or one half losing         loss = PF < 1
  //   (Gold safe 2.27/2.47, active 1.61/1.38 | BTC active 1.16 | ETH safe 1.28 | XAG active 1.19 | GBPUSD safe 1.40)
  // pick = the mode used for this market in the all-markets scanner and the combined alert topic.
  const TEST_NOTE = {
    strong: 'Purane 2 saal ke data par dono hisson mein munafe mein rahi.',
    ok: 'Purane 2 saal ke data par dono hisson mein thore munafe mein rahi. Gold jitni mazboot nahi, risk kam rakhein.',
    untested: 'Is market par ye mode test nahi hua.',
    weak: 'Purane data par kamzor ya musalsal nahi. Kam risk lein.',
    loss: 'Purane data par ghaate mein rahi. Is market par is strategy se trade na karein.',
  };

  const APP_URL = 'https://naseem512.github.io/gold-signals/';
  // ntfy topic per market: <NTFY_BASE>-<id lowercase>. The random part keeps strangers from guessing it.
  const NTFY_BASE = 'naseem-trader-8cb48b4cb5';
  // Active (the default mode) uses the main topic people already subscribed to; Safe has its own.
  // Active breakout entries are used only where they tested better (gold). Pass to GS.backtest/signalAt.
  const optsFor = inst => ({ breakout: !!inst.breakout });
  const grade = (inst, mode) => (inst.modes && inst.modes[mode]) || 'untested';
  const GRADE_LABEL = { strong: 'Mazboot ✓', ok: 'Theek ✓', weak: 'Kamzor ⚠', loss: 'Ghaata ✗', untested: 'Test nahi hua' };
  // One topic with the signals of every market's picked mode (only markets graded ok/strong get a pick).
  const ALL_TOPIC = NTFY_BASE + '-all';
  const topicFor = (id, mode = 'active') => NTFY_BASE + '-' + id.toLowerCase() + (mode === 'active' ? '' : '-' + mode);
  // Pip size as traders count it (gold 0.1, most forex 0.0001, JPY pairs 0.01, BTC $1, ETH $0.1).
  const PIP = { XAUUSD: 0.1, XAGUSD: 0.01, EURUSD: 0.0001, GBPUSD: 0.0001, USDJPY: 0.01, BTCUSD: 1, ETHUSD: 0.1 };
  INSTRUMENTS.forEach(m => { m.pip = PIP[m.id] || Math.pow(10, -m.digits) * 10; });
  const byId = id => INSTRUMENTS.find(m => m.id === id) || INSTRUMENTS[0];

  // PAXG (Binance) trades a few dollars away from spot gold, which is what MT5 brokers quote.
  // A free spot quote (no key) gives the current gap; candles are shifted by it so levels match MT5.
  const SPOT_URL = sym => 'https://api.gold-api.com/price/' + sym;
  const SPOT_MAX_AGE = 20 * 60 * 1000;
  /** Gap (spot - feed) from a gold-api.com reply, or null if the reply is stale or implausible. */
  function spotOffset(reply, feedPrice, now) {
    const price = reply && +reply.price, t = reply && Date.parse(reply.updatedAt);
    if (!(price > 0) || !(feedPrice > 0) || !isFinite(t)) return null;
    if (now - t > SPOT_MAX_AGE || t - now > SPOT_MAX_AGE) return null; // weekend / frozen quote
    if (Math.abs(price / feedPrice - 1) > 0.03) return null;            // more than 3% apart: bad data
    return price - feedPrice;
  }

  const api = { INSTRUMENTS, TEST_NOTE, APP_URL, NTFY_BASE, topicFor, byId, optsFor, grade, GRADE_LABEL, ALL_TOPIC, SPOT_URL, spotOffset };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.MARKETS = api;
})(this);
