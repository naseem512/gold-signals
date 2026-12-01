# Naseem Trader EA: MT5 mein auto-trading

Ye robot (EA) Naseem Trader ke signal khud MT5 mein lagata hai: lot, SL, TP aur TP1 par aadha band.

> **Zaroori:** EA MetaTrader 5 ke compiler par bina kisi error ke compile hua hai (0 errors, 0 warnings), lekin abhi asal trading mein test nahi hua.
> Pehle **kam se kam 2-3 hafte DEMO account** par chalayein. Hifazat ke liye EA khud **real account par trade nahi karta**
> jab tak aap `AllowRealAccount = true` na karein.

## 1. File MT5 mein daalein
1. Tayyar (compiled) file download karein: https://naseem512.github.io/gold-signals/mt5/NaseemTraderEA.ex5
   (source code: https://naseem512.github.io/gold-signals/mt5/NaseemTraderEA.mq5)
2. MT5 kholein, phir **File → Open Data Folder** → `MQL5` → `Experts` folder mein `.ex5` file paste karein.
3. MT5 mein **Navigator** (Ctrl+N) → **Expert Advisors** → right click → **Refresh**. "NaseemTraderEA" nazar aa jayega.

## 2. Internet ki ijazat dein (zaroori)
**Tools → Options → Expert Advisors**:
- ✅ **Allow algorithmic trading**
- ✅ **Allow WebRequest for listed URL** → **Add** karein: `https://naseem512.github.io`
- OK dabayein.

## 3. Chart par lagayein
1. **XAUUSD** ka chart kholein. Kisi bhi timeframe ka chalega. Aapke broker par naam alag ho sakta hai, jaise `XAUUSDm`.
2. Navigator se **NaseemTraderEA** ko chart par drag karein.
3. **Common** tab: ✅ Allow Algo Trading.
4. **Inputs** tab, ye settings check karein:

| Setting | Matlab | Mashwara |
|---|---|---|
| SignalMarket | App ki market | `XAUUSD` |
| SignalMode | Kaun se signal | `active` (ya `safe`) |
| TradeTrendSetups | ⭐⭐ trend trade bhi? | `false` (kamzor hain) |
| RiskPercent | Har trade par equity ka % | `1` ya kam |
| FixedLot | Seedha lot (0 = risk % se) | `0` |
| MaxLot | Hifazat ke liye sab se bara lot | `0.10` |
| MaxSignalAgeMin | Purana signal na lagaye | `60` |
| UseTP1Partial | +1R par aadha band + SL entry par | `true` |
| AllowRealAccount | Real account par trade | **`false`** (pehle demo) |

5. OK dabayein. Upar MT5 ka **Algo Trading** button hara ho.
6. Chart ke kone mein likha aayega "Naseem Trader EA …", jo status batata hai. Saari activity **Toolbox → Experts** tab mein bhi milti hai.

## 4. Ye kaise kaam karta hai
- Har 60 second EA `live-signal.csv` padhta hai. Is file ko cloud har 5 minute update karta hai.
- Naya signal aaye (60 minute se purana na ho) to EA **aapke broker ki price** par trade kholta hai. SL aur TP signal jitne **faasle** par lagte hain, is liye app aur broker ki price ka thora farq masla nahi.
- **Lot** = equity × risk% ÷ SL par nuqsan. Agar sab se chhota lot (0.01) bhi aapke risk% se zyada nuqsan de, to EA **trade nahi leta** aur wajah likh deta hai.
- +1R par aadha lot band hota hai aur SL entry par aa jata hai.
- Ek waqt mein ek hi trade. 72 ghante baad trade khud band ho jati hai.

## 5. Zaroori baatein
- **MT5 ka on rehna zaroori hai.** Computer ya MT5 band ho to EA kaam nahi karega. 24 ghante ke liye **VPS** lein (MT5 ke andar "Virtual Hosting", ya broker ka free VPS).
- **Signal aur trade mein 1-10 minute ki der** ho sakti hai (cloud har 5 minute, EA har 1 minute check karta hai).
- **Har trade nahi jeetegi.** Asal signals ka record: pichle mahine 8 mein se 5 jeete. Risk 1% ya kam rakhein.
- EA band karna ho to chart se hata dein, ya Algo Trading button laal kar dein.
