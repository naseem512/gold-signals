// Trading platforms: turns a signal into the exact order to place on the platform the user trades on.
// Shared by the web app (window.PLATFORMS) and the tests (Node).
(function (root) {
  'use strict';

  // Binance symbols per market (USDT pairs). Gold = PAXG (1 PAXG = 1 troy ounce of gold).
  // stepFut / stepSpot: smallest quantity step on Binance (rounded down to this).
  const BINANCE = {
    XAUUSD: { symbol: 'PAXGUSDT', coin: 'PAXG', stepFut: 0.001, stepSpot: 0.0001 },
    BTCUSD: { symbol: 'BTCUSDT', coin: 'BTC', stepFut: 0.001, stepSpot: 0.00001 },
    ETHUSD: { symbol: 'ETHUSDT', coin: 'ETH', stepFut: 0.001, stepSpot: 0.0001 },
  };

  const PLATFORMS = [
    { id: 'mt5', name: 'MetaTrader 5 (MT5)', kind: 'mt', short: 'MT5',
      hint: 'Exness, XM, IC Markets jaise brokers. Lot, SL aur TP seedha MT5 order mein daalein.' },
    { id: 'mt4', name: 'MetaTrader 4 (MT4)', kind: 'mt', short: 'MT4',
      hint: 'MT5 jaisa hi. Lot, SL aur TP seedha MT4 order mein daalein.' },
    { id: 'ctrader', name: 'cTrader', kind: 'ctrader', short: 'cTrader',
      hint: 'Pepperstone, IC Markets, FxPro waghera. Lot aur SL/TP ki price daalein.' },
    { id: 'tradingview', name: 'TradingView (broker connect)', kind: 'tv', short: 'TradingView',
      hint: 'TradingView chart se broker connect kar ke (Pepperstone, FP Markets, Vantage, OANDA waghera). Units ya lot dono ho sakte hain.' },
    { id: 'dxtrade', name: 'DXtrade', kind: 'dx', short: 'DXtrade',
      hint: 'Prop firms (FTMO, FundingPips waghera) aur kuch brokers. Lot, SL aur TP price par.' },
    { id: 'matchtrader', name: 'Match-Trader', kind: 'match', short: 'Match-Trader',
      hint: 'Prop firms (The5ers, FundedNext waghera) aur kuch brokers. Lot, SL aur TP price par.' },
    { id: 'ninjatrader', name: 'NinjaTrader / Tradovate (Futures)', kind: 'futures', short: 'Futures',
      hint: 'Futures: Gold = MGC (Micro, 10 oz) ya GC (100 oz). Size contracts mein. Futures ki price spot se thori upar hoti hai.' },
    { id: 'binance-futures', name: 'Binance Futures (USDⓈ-M)', kind: 'binance-futures', short: 'Binance Futures',
      hint: 'Sirf Gold (PAXGUSDT), BTC aur ETH. BUY aur SELL dono ho sakte hain. Quantity coin mein hoti hai.' },
    { id: 'binance-spot', name: 'Binance Spot', kind: 'binance-spot', short: 'Binance Spot',
      hint: 'Sirf Gold (PAXG), BTC aur ETH, aur sirf BUY. Spot par SELL (short) nahi hota.' },
    { id: 'other', name: 'Koi aur broker / app', kind: 'other', short: 'Broker',
      hint: 'Kisi bhi app ke liye: direction, entry, SL, TP aur standard lot.' },
  ];

  // Big brokers: the gold symbol name differs per broker and account type (check Market Watch).
  // platforms: ids from PLATFORMS this broker offers. gold: symbol name(s), first = most common account.
  const BROKERS = [
    { id: 'none', name: 'Pata nahi / koi aur', platforms: [], gold: ['XAUUSD'] },
    { id: 'exness', name: 'Exness', platforms: ['mt5', 'mt4'], gold: ['XAUUSDm', 'XAUUSD'], note: 'Standard account: XAUUSDm. Pro/Raw/Zero: XAUUSD.' },
    { id: 'xm', name: 'XM', platforms: ['mt5', 'mt4'], gold: ['GOLD', 'GOLDm#'], note: 'Standard: GOLD. Micro account mein naam alag ho sakta hai.' },
    { id: 'icmarkets', name: 'IC Markets', platforms: ['mt5', 'mt4', 'ctrader', 'tradingview'], gold: ['XAUUSD'] },
    { id: 'pepperstone', name: 'Pepperstone', platforms: ['mt5', 'mt4', 'ctrader', 'tradingview'], gold: ['XAUUSD'] },
    { id: 'fpmarkets', name: 'FP Markets', platforms: ['mt5', 'mt4', 'ctrader', 'tradingview'], gold: ['XAUUSD'] },
    { id: 'vantage', name: 'Vantage', platforms: ['mt5', 'mt4', 'tradingview'], gold: ['XAUUSD', 'XAUUSD+'], note: 'Kuch accounts mein XAUUSD+.' },
    { id: 'hfm', name: 'HFM (HotForex)', platforms: ['mt5', 'mt4'], gold: ['XAUUSD', 'XAUUSD.'], note: 'Kuch accounts mein naam ke aakhir mein nukta (.) hota hai.' },
    { id: 'fbs', name: 'FBS', platforms: ['mt5', 'mt4'], gold: ['XAUUSD'] },
    { id: 'octa', name: 'Octa (OctaFX)', platforms: ['mt5', 'mt4'], gold: ['XAUUSD'] },
    { id: 'fxtm', name: 'FXTM', platforms: ['mt5', 'mt4'], gold: ['XAUUSD'] },
    { id: 'fxpro', name: 'FxPro', platforms: ['mt5', 'mt4', 'ctrader'], gold: ['GOLD', 'XAUUSD'] },
    { id: 'avatrade', name: 'AvaTrade', platforms: ['mt5', 'mt4'], gold: ['GOLD'] },
    { id: 'oanda', name: 'OANDA', platforms: ['mt5', 'mt4', 'tradingview'], gold: ['XAUUSD', 'XAU/USD'] },
    { id: 'the5ers', name: 'The5ers (prop firm)', platforms: ['mt5', 'matchtrader'], gold: ['XAUUSD'] },
    { id: 'ftmo', name: 'FTMO (prop firm)', platforms: ['mt5', 'mt4', 'ctrader', 'dxtrade'], gold: ['XAUUSD'] },
    { id: 'fundednext', name: 'FundedNext (prop firm)', platforms: ['mt5', 'mt4', 'ctrader', 'matchtrader'], gold: ['XAUUSD'] },
    { id: 'fundingpips', name: 'FundingPips (prop firm)', platforms: ['mt5', 'matchtrader', 'dxtrade'], gold: ['XAUUSD'] },
  ];
  const brokerById = id => BROKERS.find(b => b.id === id) || BROKERS[0];
  // Symbol to look for on the user's broker (gold only differs; other markets keep their id).
  const symbolFor = (brokerId, inst) => inst.id === 'XAUUSD' ? brokerById(brokerId).gold[0] : inst.id;

  const byId = id => PLATFORMS.find(p => p.id === id) || PLATFORMS[0];
  const floorTo = (x, step) => Math.floor(x / step + 1e-9) * step;
  const decimals = step => Math.max(0, Math.round(-Math.log10(step)));

  /**
   * Build the order for one platform.
   * @param platformId  id from PLATFORMS
   * @param inst        instrument from instruments.js
   * @param sig         open trade { side, entry, sl, tp1, tp2, slDist }
   * @param o           { balance, riskPct, usdPerPoint, price }
   * Returns { available, reason?, title, fields:[{label, value, copy}], risk:{usd, pct, tooBig}, sizeLabel, sizeValue, extra:[], steps:[] }
   */
  function orderFor(platformId, inst, sig, o) {
    const p = byId(platformId);
    const dir = sig.side === 'BUY' ? 1 : -1;
    const d = inst.digits;
    const px = n => Number(n).toFixed(d);
    const budget = o.balance * o.riskPct / 100;
    const base = { platform: p, available: true, title: p.short + ' order', extra: [] };
    const sym = o.symbol || inst.id;

    // ---------- Futures (NinjaTrader / Tradovate): gold only, size in contracts ----------
    if (p.kind === 'futures') {
      if (inst.id !== 'XAUUSD') return Object.assign(base, { available: false, reason: `${inst.name} ka futures yahan set nahi. Futures par sirf Gold (MGC / GC). Is market ke liye MT5 chunein.` });
      const per = 10; // MGC: 10 oz, $10 per 1.00 move
      const n = Math.floor(budget / (sig.slDist * per) + 1e-9), use = n > 0 ? n : 1, usd = use * sig.slDist * per;
      const btn = dir > 0 ? 'Buy' : 'Sell';
      const fields = [
        { label: 'Symbol', value: 'MGC (Micro Gold)' },
        { label: 'Type', value: btn + (sig.pending ? ' Stop' : ' Market') },
        ...(sig.pending ? [{ label: 'Price (stop)', value: px(sig.entry), copy: true }] : []),
        { label: 'Contracts', value: String(use), copy: true },
        { label: 'Stop Loss (faasla)', value: px(sig.slDist), copy: true },
        { label: 'Take Profit (faasla)', value: px(sig.tp2 - sig.entry).replace('-', ''), copy: true },
      ];
      const steps = [
        `NinjaTrader / Tradovate mein <b>MGC</b> (Micro Gold) ka front month kholein. Bare account ke liye GC (1 GC = 10 MGC).`,
        `Futures ki price spot se alag (aksar $10-40 upar) hoti hai, is liye <b>price nahi, faasla</b> lagayein: SL <b>${px(sig.slDist)}</b> aur TP <b>${px(Math.abs(sig.tp2 - sig.entry))}</b> door.`,
        `Bracket / ATM strategy banayein: Stop ${Math.round(sig.slDist * 10)} ticks, Target ${Math.round(Math.abs(sig.tp2 - sig.entry) * 10)} ticks (1 tick = 0.10).`,
        sig.pending ? `<b>${btn} Stop</b> order, ${use} contract. ${sig.pendingHours || 12} ghante mein na chale to cancel.` : `<b>${btn} Market</b>, ${use} contract.`,
        'TP1 (1R) par aadhe contracts band karein aur SL entry par le aayein (1 contract ho to poora rakhein ya band karein).',
      ];
      return Object.assign(base, { fields, steps, risk: { usd, pct: usd / o.balance * 100, tooBig: n === 0 }, size: use, sizeText: use + ' MGC', extra: ['1 MGC = 10 oz, $1 move = $10'] });
    }

    if (['mt', 'ctrader', 'other', 'tv', 'dx', 'match'].includes(p.kind)) {
      const perLot = o.usdPerPoint;
      const lots = Math.floor((budget / (sig.slDist * perLot)) * 100 + 1e-9) / 100;
      const use = lots > 0 ? lots : 0.01;
      const usd = use * sig.slDist * perLot;
      const points = Math.round(sig.slDist / Math.pow(10, -d));
      const typeTxt = (dir > 0 ? 'Buy' : 'Sell') + (sig.pending ? ' Stop (pending)' : ' (Market)');
      const fields = [
        { label: 'Type', value: typeTxt },
        ...(sig.pending ? [{ label: 'Price (stop)', value: px(sig.entry), copy: true }] : []),
        { label: p.kind === 'ctrader' || p.kind === 'tv' ? 'Quantity (lots)' : 'Volume (lot)', value: use.toFixed(2), copy: true },
        { label: 'Stop Loss', value: px(sig.sl), copy: true },
        { label: 'Take Profit', value: px(sig.tp2), copy: true },
      ];
      const btn = dir > 0 ? 'Buy' : 'Sell';
      const hrs = sig.pendingHours || 12;
      const steps = sig.pending ? {
        mt: [
          `${p.short} kholein → Quotes mein <b>${sym}</b> par tap karein → <b>Trade</b> / <b>New Order</b>.`,
          `Type: <b>Pending Order</b> → <b>${btn} Stop</b>. Price mein <b>${px(sig.entry)}</b> daalein.`,
          '<b>Volume</b>, <b>Stop Loss</b> aur <b>Take Profit</b> upar se copy kar ke daalein.',
          `Expiration mein ${hrs} ghante baad ka waqt rakhein (ya ${hrs} ghante baad khud delete kar dein). <b>Place</b> dabayein.`,
          `Price ${px(sig.entry)} tak aayegi to order khud chal jayega. TP1 par aadha band karein aur SL entry par le aayein.`,
        ],
        ctrader: [
          `cTrader → <b>${sym}</b> → <b>New Order</b> → <b>Stop</b>.`,
          `${btn}, price <b>${px(sig.entry)}</b>, quantity <b>${use.toFixed(2)} lots</b>.`,
          'Stop Loss aur Take Profit price par set kar ke upar wali values daalein.',
          `Expiry ${hrs} ghante. <b>Place order</b> dabayein.`,
        ],
        other: [
          `Apni app mein <b>${sym}</b> ka <b>${btn} Stop</b> pending order banayein, price <b>${px(sig.entry)}</b>.`,
          `Size <b>${use.toFixed(2)} lot</b>, Stop Loss aur Take Profit upar wali price par.`,
          `${hrs} ghante mein na chale to order cancel kar dein.`,
        ],
        tv: [
          `TradingView → <b>${sym}</b> chart (apne broker wala) → neeche <b>Trading Panel</b> mein broker connect.`,
          `Order: <b>Stop</b>, ${btn}, price <b>${px(sig.entry)}</b>, quantity <b>${use.toFixed(2)} lots</b> (ya ${Math.round(use * inst.contract).toLocaleString('en-US')} units).`,
          '<b>Take Profit</b> aur <b>Stop Loss</b> tick kar ke upar wali price daalein.',
          `${hrs} ghante mein na chale to cancel. <b>Place</b> dabayein.`,
        ],
        dx: [
          `DXtrade → <b>${sym}</b> → <b>New Order</b> → Type <b>Stop</b>.`,
          `${btn}, price <b>${px(sig.entry)}</b>, quantity <b>${use.toFixed(2)} lots</b>.`,
          'Stop Loss aur Take Profit "price" par set kar ke upar wali values daalein.',
          `Expiry ${hrs} ghante, phir <b>Place</b>.`,
        ],
        match: [
          `Match-Trader → <b>${sym}</b> → <b>Pending</b> order → <b>${btn} Stop</b>.`,
          `Price <b>${px(sig.entry)}</b>, volume <b>${use.toFixed(2)} lots</b>.`,
          'SL aur TP price par upar wali values daalein.',
          `${hrs} ghante mein na chale to delete kar dein.`,
        ],
      }[p.kind] : {
        mt: [
          `${p.short} kholein → Quotes mein <b>${sym}</b> par tap karein → <b>Trade</b> / <b>New Order</b>.`,
          'Type: <b>Market Execution</b>. <b>Volume</b>, <b>Stop Loss</b> aur <b>Take Profit</b> upar se copy kar ke daalein.',
          `<b>${btn} by Market</b> dabayein.`,
          'Broker ki price app se alag ho to SL/TP ka <b>faasla</b> (upar card mein) apni entry par lagayein.',
          'TP1 par aadha lot band karein aur baqi ka SL entry par le aayein (breakeven).',
        ],
        ctrader: [
          `cTrader kholein → <b>${sym}</b> → <b>New Order</b> → <b>Market</b>.`,
          `Quantity mein <b>${use.toFixed(2)} lots</b> daalein (agar units dikhein to ${Math.round(use * inst.contract).toLocaleString('en-US')} units).`,
          '<b>Stop Loss</b> aur <b>Take Profit</b> ko "price" par set kar ke upar wali values daalein.',
          `<b>${btn}</b> dabayein. Broker ki price alag ho to faasla apni entry par lagayein.`,
          'TP1 par aadha band karein aur SL entry par le aayein.',
        ],
        tv: [
          `TradingView → <b>${sym}</b> chart (apne broker wala) → neeche <b>Trading Panel</b> mein broker connect karein.`,
          `<b>${btn}</b> → Order type <b>Market</b>, quantity <b>${use.toFixed(2)} lots</b> (agar units maange to ${Math.round(use * inst.contract).toLocaleString('en-US')} units).`,
          '<b>Take Profit</b> aur <b>Stop Loss</b> tick kar ke upar wali price daalein, phir order bhejein.',
          'Ya chart par position ki line ko drag kar ke SL/TP set karein.',
          'TP1 par aadha band karein aur SL entry par le aayein.',
        ],
        dx: [
          `DXtrade kholein → <b>${sym}</b> → <b>New Order</b> → Type <b>Market</b>.`,
          `Quantity <b>${use.toFixed(2)} lots</b>.`,
          '<b>Stop Loss</b> aur <b>Take Profit</b> "price" par set kar ke upar wali values daalein.',
          `<b>${btn}</b> dabayein.`,
          'TP1 par aadha band karein aur SL entry par le aayein.',
        ],
        match: [
          `Match-Trader kholein → <b>${sym}</b> par tap → <b>${btn}</b>.`,
          `Volume <b>${use.toFixed(2)} lots</b>, <b>SL</b> aur <b>TP</b> mein upar wali price daalein.`,
          '<b>Place order</b> dabayein.',
          'Broker ki price alag ho to SL/TP ka faasla apni entry par lagayein.',
          'TP1 par aadha band karein aur SL entry par le aayein.',
        ],
        other: [
          `Apni app mein <b>${sym}</b> kholein aur <b>${btn}</b> market order banayein.`,
          `Size: <b>${use.toFixed(2)} lot</b> (1 lot = ${inst.contract.toLocaleString('en-US')} ${inst.id === 'XAUUSD' ? 'ounce' : 'units'}). Aapke broker ka lot alag ho to Settings → Advanced mein contract size badlein.`,
          'Stop Loss aur Take Profit upar wali price par lagayein, ya faasla apni entry par.',
          'TP1 par aadha band karein aur SL entry par le aayein.',
        ],
      }[p.kind];
      return Object.assign(base, {
        fields, steps,
        risk: { usd, pct: usd / o.balance * 100, tooBig: lots === 0 },
        size: use, sizeText: use.toFixed(2) + ' lot',
        extra: [`SL ${points.toLocaleString('en-US')} points`],
      });
    }

    // ---------- Binance ----------
    const b = BINANCE[inst.id];
    if (!b) return Object.assign(base, { available: false, reason: `${inst.name} (${inst.id}) Binance par nahi milta. Settings mein MT5 ya koi aur broker chunein.` });
    if (sig.pending) return Object.assign(base, { available: false,
      reason: `Ye pending ${dir > 0 ? 'BUY' : 'SELL'} STOP order hai (trigger ${px(sig.entry)}). Binance Futures mein "Stop Market" order se trigger ${px(sig.entry)}, TP ${px(sig.tp2)} aur SL ${px(sig.sl)} laga sakte hain; Spot par ye nahi hota.` });
    const spot = p.kind === 'binance-spot';
    if (spot && dir < 0) {
      return Object.assign(base, { available: false,
        reason: `Binance Spot par SELL (short) nahi ho sakta. Agar aapke paas pehle se ${b.coin} hai to bech sakte hain, warna Settings mein Binance Futures chunein.` });
    }
    const step = spot ? b.stepSpot : b.stepFut;
    const dq = decimals(step);
    let qty = floorTo(budget / sig.slDist, step);           // 1 coin moves 1 USDT per 1.00 price move
    let capped = false;
    if (spot && qty * o.price > o.balance) { qty = floorTo(o.balance / o.price, step); capped = true; }
    const usd = qty * sig.slDist;
    const notional = qty * o.price;
    const fields = [
      { label: 'Symbol', value: b.symbol },
      { label: 'Side', value: spot ? 'Buy (Market)' : dir > 0 ? 'Buy / Long' : 'Sell / Short' },
      { label: `Quantity (${b.coin})`, value: qty.toFixed(dq), copy: true },
      { label: spot ? 'Kitne USDT lagenge' : 'Position value', value: notional.toFixed(2) + ' USDT' },
      { label: spot ? 'OCO: Take Profit' : 'Take Profit', value: px(sig.tp2), copy: true },
      { label: spot ? 'OCO: Stop price' : 'Stop Loss', value: px(sig.sl), copy: true },
    ];
    const extra = [];
    let steps;
    if (spot) {
      const lim = px(sig.sl - sig.slDist * 0.05);
      extra.push(capped ? `Balance kam hai, is liye poora risk nahi lag raha. Asal risk ${usd.toFixed(2)} USDT.` : '');
      steps = [
        `Binance → <b>Trade → Spot</b> → <b>${b.symbol}</b>.`,
        `<b>Market → Buy</b>, Amount mein <b>${qty.toFixed(dq)} ${b.coin}</b> daal kar Buy karein.`,
        `Phir <b>OCO → Sell</b>: Amount wahi ${qty.toFixed(dq)}, <b>Take Profit / Limit</b> = ${px(sig.tp2)}, <b>Stop</b> = ${px(sig.sl)}, Stop-limit = ${lim}.`,
        'Is tarah TP ya SL jo pehle aaye wo khud band kar dega.',
        'TP1 par aadha bech dein aur baqi ka OCO dobara lagayein jis ka Stop entry par ho.',
      ];
    } else {
      const lev = Math.min(20, Math.max(1, Math.ceil(notional / o.balance)));
      fields.splice(4, 0, { label: 'Leverage (kam se kam)', value: lev + 'x Isolated' });
      steps = [
        `Binance → <b>Futures → USDⓈ-M</b> → <b>${b.symbol} Perpetual</b>.`,
        `Margin mode <b>Isolated</b>, leverage <b>${lev}x</b> (zyada na rakhein, warna liquidation SL se pehle aa sakti hai).`,
        `<b>Market</b> order, Size mein <b>${qty.toFixed(dq)} ${b.coin}</b>.`,
        `<b>TP/SL</b> box tick karein: Take Profit ${px(sig.tp2)}, Stop Loss ${px(sig.sl)} (trigger: Mark price).`,
        `<b>${dir > 0 ? 'Buy / Long' : 'Sell / Short'}</b> dabayein. TP1 par aadha band karein aur SL entry par le aayein.`,
      ];
    }
    if (inst.id === 'XAUUSD') extra.push('Gold = PAXGUSDT. App ki price bhi PAXG se aati hai, is liye levels Binance se seedha milte hain.');
    return Object.assign(base, {
      fields, steps, extra: extra.filter(Boolean),
      risk: { usd, pct: usd / o.balance * 100, tooBig: qty <= 0 },
      size: qty, sizeText: qty.toFixed(dq) + ' ' + b.coin,
    });
  }

  const api = { PLATFORMS, BINANCE, BROKERS, byId, brokerById, symbolFor, orderFor };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.PLATFORMS = api;
})(this);
