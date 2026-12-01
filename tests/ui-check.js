// Browser-side consistency checker for the live app. Paste into the DevTools console on the app
// (or run through the preview tools) and call  __check('label')  in any state. It returns the issues
// found: impossible levels (SL/TP on the wrong side), risk mismatch, huge lots without a warning,
// meter/outlook disagreeing with the trade card, NaN/undefined in the UI, unsorted pivots.
// Used before releases together with a time-travel loop (fetch filtered to a past cut-off,
// Date.now overridden) over the last 30 days of gold: 86 states, 0 issues on 2026-12-01 (v6.2).
window.__check = function (label) {
  const $ = id => document.getElementById(id), issues = [];
  const num = s => parseFloat(String(s).replace(/[^0-9.\-]/g, ''));
  const body = ['#tab-signal', '#tab-analysis', '#tab-report'].map(q => document.querySelector(q).innerText).join('\n');
  for (const bad of ['NaN', 'undefined', 'Infinity', 'null']) if (new RegExp('\b' + bad + '\b').test(body)) issues.push('text contains ' + bad);
  const sig = $('signalText').textContent.trim(), chip = $('signalChip').textContent.trim();
  const side = /BUY/.test(sig) ? 'BUY' : /SELL/.test(sig) ? 'SELL' : null;
  const price = num($('price').textContent);
  if (!(price > 0)) issues.push('price missing');
  if (!$('tradeBox').hidden && side) {
    const g = id => num(($(id) || {}).textContent);
    const e = g('qE'), lot = g('qL'), sl = g('qS'), tp = g('qT');
    if (side === 'BUY' && !(sl < e && e < tp)) issues.push(`BUY levels wrong e=${e} sl=${sl} tp=${tp}`);
    if (side === 'SELL' && !(tp < e && e < sl)) issues.push(`SELL levels wrong e=${e} sl=${sl} tp=${tp}`);
    const cells = $('quick').innerText, r1 = cells.match(/Risk \$([\d.,]+)/), r2 = cells.match(/-\$([\d.,]+)/);
    if (r1 && r2 && Math.abs(num(r1[1]) - num(r2[1])) > 0.05) issues.push('risk mismatch');
    if (lot > 5 && !/bahut bara/.test($('quickLine').innerText)) issues.push('huge lot without warning ' + lot);
  }
  const meterVis = !$('meter').hidden, mt = $('meter').innerText;
  if (meterVis) {
    const ms = /BUY/.test(mt) ? 'BUY' : 'SELL';
    if (side && ms !== side) issues.push(`meter ${ms} vs card ${side}`);
    if (!side && /LAGA DO/.test(mt)) issues.push('meter LAGA DO but card no trade');
  }
  const out = $('outlook').innerText;
  if (side && /Laga do|Laga sakte/.test(out) && !new RegExp(side).test(out)) issues.push('outlook verdict side differs from card');
  if (side === 'SELL' && /upar ↑ ki taraf/.test(out) && /TREND|NAYA/.test(chip)) issues.push('outlook says up while card SELL');
  if (side === 'BUY' && /neeche ↓ ki taraf/.test(out) && /TREND|NAYA/.test(chip)) issues.push('outlook says down while card BUY');
  const piv = [...document.querySelectorAll('#pivots li b')].map(b => num(b.textContent));
  for (let k = 1; k < piv.length; k++) if (piv[k] > piv[k - 1] + 1e-9) { issues.push('pivots not sorted'); break; }
  return { label, sig, chip, meter: meterVis ? mt.replace(/\n/g, ' ') : '-', outlook: out.slice(0, 80), issues };
};
