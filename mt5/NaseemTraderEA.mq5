//+------------------------------------------------------------------+
//| NaseemTraderEA.mq5                                                |
//| Auto-trades the Naseem Trader signals in MetaTrader 5.            |
//|                                                                    |
//| How it works                                                       |
//|  - Every PollSeconds it downloads live-signal.csv published by the |
//|    Naseem Trader cloud job (GitHub Pages).                         |
//|  - A new signal for SignalMarket/SignalMode (younger than          |
//|    MaxSignalAgeMin) is opened at the BROKER's price. SL and TP are |
//|    placed at the same DISTANCE as in the signal, so a small price   |
//|    difference between the app and the broker does not matter.      |
//|  - Lot = equity x RiskPercent / loss at SL (or FixedLot), rounded   |
//|    DOWN to the lot step and capped by MaxLot. If even the minimum  |
//|    lot is more risk than RiskPercent, the trade is SKIPPED.        |
//|  - At +1R it closes half and moves SL to entry (breakeven).        |
//|  - One position at a time per symbol/magic. Closes after           |
//|    MaxHoldHours like the app's strategy.                           |
//|                                                                    |
//| Safety: by default it only trades DEMO accounts                    |
//| (AllowRealAccount = false). Test on demo for a few weeks first.    |
//|                                                                    |
//| Setup: Tools > Options > Expert Advisors > tick "Allow WebRequest  |
//| for listed URL" and add  https://naseem512.github.io               |
//+------------------------------------------------------------------+
#property copyright "Naseem Trader"
#property link      "https://naseem512.github.io/gold-signals/"
#property version   "1.00"
#property description "Naseem Trader signals ko MT5 mein khud lagata hai (pehle demo par chalayein)."

#include <Trade/Trade.mqh>

input string SignalURL        = "https://naseem512.github.io/gold-signals/live-signal.csv"; // Signal file
input string SignalMarket     = "XAUUSD";   // App ki market (XAUUSD / BTCUSD / ETHUSD)
input string SignalMode       = "active";   // active / safe
input bool   TradeTrendSetups = false;      // Trend trade (2 star) bhi lagaye? (kamzor, default band)
input double RiskPercent      = 1.0;        // Har trade par equity ka kitna % risk
input double FixedLot         = 0.0;        // >0 ho to yahi lot (risk % ki jagah)
input double MaxLot           = 0.10;       // Hifazat: is se bara lot kabhi nahi
input int    MaxSignalAgeMin  = 60;         // Is se purana signal na lagaye (minute)
input int    MaxSpreadPoints  = 100;        // Spread is se zyada ho to intezar
input bool   UseTP1Partial    = true;       // +1R par aadha band + SL entry par
input int    MaxHoldHours     = 72;         // Itne ghante baad trade band (0 = kabhi nahi)
input int    PollSeconds      = 60;         // Kitni der baad signal check kare
input long   MagicNumber      = 512512;     // EA ki pehchaan
input bool   AllowRealAccount = false;      // Real account par trade? (pehle demo!)

CTrade trade;
string lastStatus = "";

//+------------------------------------------------------------------+
int OnInit()
  {
   trade.SetExpertMagicNumber((ulong)MagicNumber);
   trade.SetTypeFillingBySymbol(_Symbol);
   trade.SetDeviationInPoints(50);
   EventSetTimer(MathMax(15, PollSeconds));
   Status("Shuru: " + SignalMarket + " / " + SignalMode + " signals, symbol " + _Symbol);
   if(!AllowRealAccount && AccountInfoInteger(ACCOUNT_TRADE_MODE) == ACCOUNT_TRADE_MODE_REAL)
      Status("REAL account hai aur AllowRealAccount = false: EA trade NAHI lagayega (pehle demo par test karein).");
   CheckSignals();
   return(INIT_SUCCEEDED);
  }

void OnDeinit(const int reason) { EventKillTimer(); Comment(""); }
void OnTick()  { ManagePositions(); }
void OnTimer() { ManagePositions(); CheckSignals(); }

//+------------------------------------------------------------------+
void Status(const string s)
  {
   if(s != lastStatus) Print("NaseemTraderEA: ", s);
   lastStatus = s;
   Comment("Naseem Trader EA\n", s, "\nAkhri check: ", TimeToString(TimeCurrent(), TIME_DATE | TIME_SECONDS));
  }

//+------------------------------------------------------------------+
bool Fetch(string &text)
  {
   char data[], result[];
   string headers;
   string url = SignalURL + "?t=" + IntegerToString((long)TimeLocal());
   ResetLastError();
   int code = WebRequest("GET", url, "", 10000, data, result, headers);
   if(code == -1)
     {
      int e = GetLastError();
      if(e == 4014)
         Status("WebRequest allowed nahi. Tools > Options > Expert Advisors > 'Allow WebRequest for listed URL' mein https://naseem512.github.io add karein.");
      else
         Status("Internet/WebRequest error " + IntegerToString(e));
      return(false);
     }
   if(code != 200) { Status("Signal file HTTP " + IntegerToString(code)); return(false); }
   text = CharArrayToString(result, 0, WHOLE_ARRAY, CP_UTF8);
   return(true);
  }

//+------------------------------------------------------------------+
bool HasOpenPosition()
  {
   for(int i = PositionsTotal() - 1; i >= 0; i--)
     {
      ulong tk = PositionGetTicket(i);
      if(tk == 0) continue;
      if(PositionGetInteger(POSITION_MAGIC) == MagicNumber && PositionGetString(POSITION_SYMBOL) == _Symbol)
         return(true);
     }
   return(false);
  }

//+------------------------------------------------------------------+
void CheckSignals()
  {
   string text;
   if(!Fetch(text)) return;
   if(!AllowRealAccount && AccountInfoInteger(ACCOUNT_TRADE_MODE) == ACCOUNT_TRADE_MODE_REAL)
     { Status("REAL account: trade band (AllowRealAccount = false)."); return; }

   string lines[];
   int n = StringSplit(text, '\n', lines);
   bool any = false;
   for(int k = 0; k < n; k++)
     {
      string line = lines[k];
      StringTrimLeft(line);
      StringTrimRight(line);
      if(StringLen(line) == 0 || StringGetCharacter(line, 0) == '#') continue;
      string f[];
      if(StringSplit(line, ';', f) < 10) continue;
      // id;market;mode;kind;side;timeSec;entry;sl;tp;slDist
      string id = f[0], market = f[1], mode = f[2], kind = f[3], side = f[4];
      if(market != SignalMarket) continue;
      bool wanted = (kind == "signal" && mode == SignalMode) || (kind == "trend" && TradeTrendSetups);
      if(!wanted) continue;
      any = true;
      string gv = "NT_" + StringSubstr(id, 0, 55);
      if(GlobalVariableCheck(gv)) { Status("Signal " + side + " pehle hi le liya gaya. Naye signal ka intezar."); continue; }

      long ageSec = (long)TimeGMT() - StringToInteger(f[5]);
      if(ageSec > MaxSignalAgeMin * 60) { Status(side + " signal " + IntegerToString(ageSec / 60) + " min purana hai: skip."); GlobalVariableSet(gv, (double)TimeCurrent()); continue; }
      if(HasOpenPosition()) { Status("Pehle wali trade khuli hai: naya signal skip."); continue; }

      long spread = SymbolInfoInteger(_Symbol, SYMBOL_SPREAD);
      if(spread > MaxSpreadPoints) { Status("Spread zyada (" + IntegerToString(spread) + " points): intezar."); continue; }

      double entry = StringToDouble(f[6]), tp = StringToDouble(f[8]), slDist = StringToDouble(f[9]);
      double tpDist = MathAbs(tp - entry);
      if(slDist <= 0 || tpDist <= 0) continue;
      Open(id, gv, side == "BUY", slDist, tpDist);
     }
   if(!any) Status("Koi naya " + SignalMarket + " " + SignalMode + " signal nahi. Intezar...");
  }

//+------------------------------------------------------------------+
void Open(const string id, const string gv, const bool buy, const double slDist, const double tpDist)
  {
   double tickSize  = SymbolInfoDouble(_Symbol, SYMBOL_TRADE_TICK_SIZE);
   double tickValue = SymbolInfoDouble(_Symbol, SYMBOL_TRADE_TICK_VALUE);
   double step      = SymbolInfoDouble(_Symbol, SYMBOL_VOLUME_STEP);
   double minV      = SymbolInfoDouble(_Symbol, SYMBOL_VOLUME_MIN);
   double maxV      = SymbolInfoDouble(_Symbol, SYMBOL_VOLUME_MAX);
   if(tickSize <= 0 || tickValue <= 0 || step <= 0) { Status("Symbol info nahi mili."); return; }

   double lossPerLot = slDist / tickSize * tickValue;            // $ lost at SL with 1.00 lot
   double riskMoney  = AccountInfoDouble(ACCOUNT_EQUITY) * RiskPercent / 100.0;
   double lots = FixedLot > 0 ? FixedLot : riskMoney / lossPerLot;
   lots = MathFloor(lots / step + 1e-9) * step;
   if(MaxLot > 0) lots = MathMin(lots, MaxLot);
   lots = MathMin(lots, maxV);
   if(lots < minV - 1e-9)
     {
      Status(StringFormat("Trade skip: sab se chhota lot (%.2f) bhi $%.2f risk hai, jo %.1f%% ($%.2f) se zyada hai.", minV, minV * lossPerLot, RiskPercent, riskMoney));
      GlobalVariableSet(gv, (double)TimeCurrent());
      return;
     }
   lots = NormalizeDouble(lots, 2);

   int dg = (int)SymbolInfoInteger(_Symbol, SYMBOL_DIGITS);
   double price = buy ? SymbolInfoDouble(_Symbol, SYMBOL_ASK) : SymbolInfoDouble(_Symbol, SYMBOL_BID);
   double sl = NormalizeDouble(buy ? price - slDist : price + slDist, dg);
   double tp = NormalizeDouble(buy ? price + tpDist : price - tpDist, dg);
   string cmt = "NT " + StringSubstr(id, 0, 27);

   bool ok = buy ? trade.Buy(lots, _Symbol, 0.0, sl, tp, cmt) : trade.Sell(lots, _Symbol, 0.0, sl, tp, cmt);
   uint rc = trade.ResultRetcode();
   if(ok && (rc == TRADE_RETCODE_DONE || rc == TRADE_RETCODE_PLACED || rc == TRADE_RETCODE_DONE_PARTIAL))
     {
      GlobalVariableSet(gv, (double)TimeCurrent());
      Status(StringFormat("%s %.2f lot khola @ %s · SL %s · TP %s (risk ~$%.2f)", buy ? "BUY" : "SELL", lots,
                          DoubleToString(trade.ResultPrice(), dg), DoubleToString(sl, dg), DoubleToString(tp, dg), lots * lossPerLot));
     }
   else
      Status("Order fail: " + IntegerToString((int)rc) + " " + trade.ResultRetcodeDescription());
  }

//+------------------------------------------------------------------+
void ManagePositions()
  {
   for(int i = PositionsTotal() - 1; i >= 0; i--)
     {
      ulong tk = PositionGetTicket(i);
      if(tk == 0) continue;
      if(PositionGetInteger(POSITION_MAGIC) != MagicNumber) continue;
      string sym  = PositionGetString(POSITION_SYMBOL);
      double open = PositionGetDouble(POSITION_PRICE_OPEN);
      double sl   = PositionGetDouble(POSITION_SL);
      double tp   = PositionGetDouble(POSITION_TP);
      double vol  = PositionGetDouble(POSITION_VOLUME);
      bool   buy  = PositionGetInteger(POSITION_TYPE) == POSITION_TYPE_BUY;

      // remember the initial risk distance the first time we see the position
      string rk = "NTR_" + IntegerToString((long)tk);
      if(!GlobalVariableCheck(rk) && sl > 0) GlobalVariableSet(rk, MathAbs(open - sl));
      double risk = GlobalVariableCheck(rk) ? GlobalVariableGet(rk) : 0;

      // time exit (same 72h rule as the app's strategy)
      datetime t0 = (datetime)PositionGetInteger(POSITION_TIME);
      if(MaxHoldHours > 0 && TimeCurrent() - t0 > (long)MaxHoldHours * 3600)
        {
         if(trade.PositionClose(tk)) Status("72 ghante poore: trade band.");
         continue;
        }

      // +1R: close half, SL to entry
      string pk = "NTP_" + IntegerToString((long)tk);
      double cur  = buy ? SymbolInfoDouble(sym, SYMBOL_BID) : SymbolInfoDouble(sym, SYMBOL_ASK);
      double prog = buy ? cur - open : open - cur;
      if(UseTP1Partial && risk > 0 && prog >= risk && !GlobalVariableCheck(pk))
        {
         double step = SymbolInfoDouble(sym, SYMBOL_VOLUME_STEP);
         double minV = SymbolInfoDouble(sym, SYMBOL_VOLUME_MIN);
         double half = MathFloor(vol / 2.0 / step + 1e-9) * step;
         if(half >= minV && vol - half >= minV - 1e-9)
            trade.PositionClosePartial(tk, NormalizeDouble(half, 2));
         int dg = (int)SymbolInfoInteger(sym, SYMBOL_DIGITS);
         trade.PositionModify(tk, NormalizeDouble(open, dg), tp);
         GlobalVariableSet(pk, 1);
         Status("TP1 (+1R): aadha band, SL entry par.");
        }
     }
  }
//+------------------------------------------------------------------+
