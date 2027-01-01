//+------------------------------------------------------------------+
//|                                              NexoraBridge.mq5    |
//|                 NEXORA · Intelligence. Automated.                 |
//|                                                                  |
//|  Bridge between the NEXORA command center and MetaTrader 5.      |
//|  - Polls NEXORA every second for approved orders                 |
//|  - Executes them ONLY on a DEMO account                          |
//|  - Reports account, positions, quotes, symbol specs, closed deals|
//|                                                                  |
//|  Setup: Tools > Options > Expert Advisors >                      |
//|         "Allow WebRequest for listed URL" > http://127.0.0.1:7777|
//+------------------------------------------------------------------+
#property copyright "NEXORA"
#property version   "1.10"
#property description "NEXORA bridge: executes risk-approved orders from NEXORA on a demo account."
#property strict

#include <Trade\Trade.mqh>

input string NexoraUrl        = "http://127.0.0.1:7777"; // NEXORA address (add it to the WebRequest list)
input string Token            = "";                      // Bridge token from NEXORA > MT5 Bridge
input long   Magic            = 7770777;                 // Magic number of NEXORA orders
input int    PollMs           = 1000;                    // Poll interval, ms
input double MaxLots          = 5.0;                     // Hard cap per order (second safety layer)
input double MaxDeviationPct  = 0.25;                    // Reject if price moved more than this % since the signal
input int    SlippagePoints   = 30;                      // Max slippage, points
input string SymbolSuffix     = "";                      // Broker suffix, e.g. ".r" or "m"
input string SymbolMap        = "";                      // Overrides, e.g. US30=DJ30;NAS100=USTEC

#define EA_VERSION "1.1.0"
#define MAX_SYMBOLS 64

CTrade   trade;
string   g_nx[MAX_SYMBOLS];      // NEXORA names
string   g_broker[MAX_SYMBOLS];  // resolved broker names ("" = not found)
int      g_count = 0;
datetime g_lastDealTime = 0;
int      g_failStreak = 0;
bool     g_warnedUrl = false;

//+------------------------------------------------------------------+
bool IsDemo()
  {
   return (ENUM_ACCOUNT_TRADE_MODE)AccountInfoInteger(ACCOUNT_TRADE_MODE) == ACCOUNT_TRADE_MODE_DEMO;
  }

string TradeModeName()
  {
   ENUM_ACCOUNT_TRADE_MODE m = (ENUM_ACCOUNT_TRADE_MODE)AccountInfoInteger(ACCOUNT_TRADE_MODE);
   if(m == ACCOUNT_TRADE_MODE_DEMO)    return "demo";
   if(m == ACCOUNT_TRADE_MODE_CONTEST) return "contest";
   return "real";
  }

bool TradingAllowed()
  {
   return TerminalInfoInteger(TERMINAL_TRADE_ALLOWED) && MQLInfoInteger(MQL_TRADE_ALLOWED);
  }

//--- JSON helpers -------------------------------------------------
string J(string s)
  {
   StringReplace(s, "\\", "\\\\");
   StringReplace(s, "\"", "\\\"");
   StringReplace(s, "\n", " ");
   StringReplace(s, "\r", " ");
   return "\"" + s + "\"";
  }

string N(double v, int digits = 5)
  {
   if(!MathIsValidNumber(v)) return "0";
   return DoubleToString(v, digits);
  }

//--- symbol resolution --------------------------------------------
string MapOverride(string nx)
  {
   if(SymbolMap == "") return "";
   string pairs[];
   int n = StringSplit(SymbolMap, ';', pairs);
   for(int i = 0; i < n; i++)
     {
      string kv[];
      if(StringSplit(pairs[i], '=', kv) == 2)
        {
         string k = kv[0], v = kv[1];
         StringTrimLeft(k); StringTrimRight(k); StringTrimLeft(v); StringTrimRight(v);
         if(k == nx) return v;
        }
     }
   return "";
  }

bool TrySymbol(string s)
  {
   if(s == "") return false;
   bool custom = false;
   if(!SymbolExist(s, custom)) return false;
   return SymbolSelect(s, true);
  }

string Aliases(string nx)
  {
   if(nx == "US30")   return "US30,DJ30,WS30,DJI30,US30Cash,DOW30";
   if(nx == "NAS100") return "NAS100,USTEC,US100,NDX100,NQ100,US100Cash";
   if(nx == "SPX500") return "SPX500,US500,SP500,US500Cash";
   if(nx == "GER40")  return "GER40,DE40,DAX40,GER40Cash,DE40Cash";
   if(nx == "XAUUSD") return "XAUUSD,GOLD";
   if(nx == "XAGUSD") return "XAGUSD,SILVER";
   if(nx == "BTCUSD") return "BTCUSD,BTCUSDT,BITCOIN";
   if(nx == "ETHUSD") return "ETHUSD,ETHUSDT";
   return nx;
  }

string Resolve(string nx)
  {
   for(int i = 0; i < g_count; i++)
      if(g_nx[i] == nx) return g_broker[i];

   string found = "";
   string over = MapOverride(nx);
   if(over != "" && TrySymbol(over)) found = over;

   if(found == "")
     {
      string names[];
      int n = StringSplit(Aliases(nx), ',', names);
      for(int i = 0; i < n && found == ""; i++)
        {
         if(TrySymbol(names[i] + SymbolSuffix)) found = names[i] + SymbolSuffix;
         else if(TrySymbol(names[i]))           found = names[i];
        }
      // prefix match, e.g. EURUSD.raw / EURUSDm
      for(int i = 0; i < n && found == ""; i++)
        {
         int total = SymbolsTotal(false);
         for(int k = 0; k < total; k++)
           {
            string s = SymbolName(k, false);
            if(StringFind(s, names[i]) == 0 && StringLen(s) <= StringLen(names[i]) + 4)
              {
               if(SymbolSelect(s, true)) { found = s; break; }
              }
           }
        }
     }

   if(g_count < MAX_SYMBOLS)
     {
      g_nx[g_count] = nx;
      g_broker[g_count] = found;
      g_count++;
     }
   return found;
  }

string NxName(string broker)
  {
   for(int i = 0; i < g_count; i++)
      if(g_broker[i] == broker) return g_nx[i];
   return broker;
  }

//--- HTTP ---------------------------------------------------------
bool Http(string path, string body, string &response)
  {
   char data[], result[];
   string headers = "Content-Type: application/json\r\n";
   string resultHeaders;
   int len = StringToCharArray(body, data, 0, WHOLE_ARRAY, CP_UTF8);
   if(len > 0) ArrayResize(data, len - 1); // drop the terminating zero
   ResetLastError();
   int code = WebRequest("POST", NexoraUrl + path, headers, 4000, data, result, resultHeaders);
   if(code == -1)
     {
      int err = GetLastError();
      if(err == 4014 && !g_warnedUrl)
        {
         Alert("NEXORA: add ", NexoraUrl, " in Tools > Options > Expert Advisors > Allow WebRequest for listed URL");
         g_warnedUrl = true;
        }
      if(g_failStreak % 30 == 0) Print("NEXORA: WebRequest failed, error ", err);
      g_failStreak++;
      return false;
     }
   g_failStreak = 0;
   response = CharArrayToString(result, 0, WHOLE_ARRAY, CP_UTF8);
   if(code != 200)
     {
      Print("NEXORA: HTTP ", code, " ", response);
      return false;
     }
   return true;
  }

//--- state snapshot -----------------------------------------------
string AccountJson()
  {
   return StringFormat("{\"login\":%I64d,\"server\":%s,\"company\":%s,\"name\":%s,\"currency\":%s,\"balance\":%s,\"equity\":%s,\"margin\":%s,\"freeMargin\":%s,\"leverage\":%I64d,\"tradeMode\":%s,\"tradeAllowed\":%s}",
                       AccountInfoInteger(ACCOUNT_LOGIN),
                       J(AccountInfoString(ACCOUNT_SERVER)),
                       J(AccountInfoString(ACCOUNT_COMPANY)),
                       J(AccountInfoString(ACCOUNT_NAME)),
                       J(AccountInfoString(ACCOUNT_CURRENCY)),
                       N(AccountInfoDouble(ACCOUNT_BALANCE), 2),
                       N(AccountInfoDouble(ACCOUNT_EQUITY), 2),
                       N(AccountInfoDouble(ACCOUNT_MARGIN), 2),
                       N(AccountInfoDouble(ACCOUNT_MARGIN_FREE), 2),
                       AccountInfoInteger(ACCOUNT_LEVERAGE),
                       J(TradeModeName()),
                       TradingAllowed() ? "true" : "false");
  }

string PositionsJson()
  {
   string out = "[";
   int total = PositionsTotal();
   for(int i = 0; i < total; i++)
     {
      ulong ticket = PositionGetTicket(i);
      if(ticket == 0) continue;
      string sym = PositionGetString(POSITION_SYMBOL);
      int digits = (int)SymbolInfoInteger(sym, SYMBOL_DIGITS);
      if(StringLen(out) > 1) out += ",";
      out += StringFormat("{\"ticket\":%I64u,\"id\":%I64d,\"symbol\":%s,\"nx\":%s,\"type\":%s,\"volume\":%s,\"open\":%s,\"sl\":%s,\"tp\":%s,\"price\":%s,\"profit\":%s,\"magic\":%I64d,\"time\":%I64d,\"comment\":%s}",
                          ticket,
                          PositionGetInteger(POSITION_IDENTIFIER),
                          J(sym), J(NxName(sym)),
                          PositionGetInteger(POSITION_TYPE) == POSITION_TYPE_BUY ? "\"buy\"" : "\"sell\"",
                          N(PositionGetDouble(POSITION_VOLUME), 2),
                          N(PositionGetDouble(POSITION_PRICE_OPEN), digits),
                          N(PositionGetDouble(POSITION_SL), digits),
                          N(PositionGetDouble(POSITION_TP), digits),
                          N(PositionGetDouble(POSITION_PRICE_CURRENT), digits),
                          N(PositionGetDouble(POSITION_PROFIT) + PositionGetDouble(POSITION_SWAP), 2),
                          PositionGetInteger(POSITION_MAGIC),
                          (long)PositionGetInteger(POSITION_TIME),
                          J(PositionGetString(POSITION_COMMENT)));
     }
   return out + "]";
  }

string SymbolsJson()
  {
   string out = "[";
   for(int i = 0; i < g_count; i++)
     {
      string s = g_broker[i];
      if(StringLen(out) > 1) out += ",";
      if(s == "")
        {
         out += StringFormat("{\"nx\":%s,\"broker\":\"\"}", J(g_nx[i]));
         continue;
        }
      int digits = (int)SymbolInfoInteger(s, SYMBOL_DIGITS);
      out += StringFormat("{\"nx\":%s,\"broker\":%s,\"bid\":%s,\"ask\":%s,\"digits\":%d,\"tickSize\":%s,\"tickValueLoss\":%s,\"contractSize\":%s,\"volumeMin\":%s,\"volumeMax\":%s,\"volumeStep\":%s,\"stopsLevel\":%s,\"tradeMode\":%d}",
                          J(g_nx[i]), J(s),
                          N(SymbolInfoDouble(s, SYMBOL_BID), digits),
                          N(SymbolInfoDouble(s, SYMBOL_ASK), digits),
                          digits,
                          N(SymbolInfoDouble(s, SYMBOL_TRADE_TICK_SIZE), 8),
                          N(SymbolInfoDouble(s, SYMBOL_TRADE_TICK_VALUE_LOSS), 8),
                          N(SymbolInfoDouble(s, SYMBOL_TRADE_CONTRACT_SIZE), 2),
                          N(SymbolInfoDouble(s, SYMBOL_VOLUME_MIN), 4),
                          N(SymbolInfoDouble(s, SYMBOL_VOLUME_MAX), 4),
                          N(SymbolInfoDouble(s, SYMBOL_VOLUME_STEP), 4),
                          N(SymbolInfoInteger(s, SYMBOL_TRADE_STOPS_LEVEL) * SymbolInfoDouble(s, SYMBOL_POINT), digits),
                          (int)SymbolInfoInteger(s, SYMBOL_TRADE_MODE));
     }
   return out + "]";
  }

string DealsJson()
  {
   string out = "[";
   datetime from = g_lastDealTime;
   if(!HistorySelect(from, TimeCurrent() + 3600)) return "[]";
   int total = HistoryDealsTotal();
   int sent = 0;
   for(int i = 0; i < total && sent < 50; i++)
     {
      ulong deal = HistoryDealGetTicket(i);
      if(deal == 0) continue;
      long entry = HistoryDealGetInteger(deal, DEAL_ENTRY);
      if(entry != DEAL_ENTRY_OUT && entry != DEAL_ENTRY_OUT_BY && entry != DEAL_ENTRY_INOUT) continue;
      datetime t = (datetime)HistoryDealGetInteger(deal, DEAL_TIME);
      string sym = HistoryDealGetString(deal, DEAL_SYMBOL);
      int digits = (int)SymbolInfoInteger(sym, SYMBOL_DIGITS);
      if(StringLen(out) > 1) out += ",";
      out += StringFormat("{\"ticket\":%I64u,\"positionId\":%I64d,\"symbol\":%s,\"nx\":%s,\"type\":%s,\"volume\":%s,\"price\":%s,\"profit\":%s,\"commission\":%s,\"swap\":%s,\"magic\":%I64d,\"reason\":%d,\"time\":%I64d}",
                          deal,
                          HistoryDealGetInteger(deal, DEAL_POSITION_ID),
                          J(sym), J(NxName(sym)),
                          HistoryDealGetInteger(deal, DEAL_TYPE) == DEAL_TYPE_BUY ? "\"buy\"" : "\"sell\"",
                          N(HistoryDealGetDouble(deal, DEAL_VOLUME), 2),
                          N(HistoryDealGetDouble(deal, DEAL_PRICE), digits),
                          N(HistoryDealGetDouble(deal, DEAL_PROFIT), 2),
                          N(HistoryDealGetDouble(deal, DEAL_COMMISSION), 2),
                          N(HistoryDealGetDouble(deal, DEAL_SWAP), 2),
                          HistoryDealGetInteger(deal, DEAL_MAGIC),
                          (int)HistoryDealGetInteger(deal, DEAL_REASON),
                          (long)t);
      sent++;
     }
   return out + "]";
  }

//--- commands -----------------------------------------------------
void SendResult(string id, bool ok, string message, ulong order = 0, long positionId = 0, double price = 0, double volume = 0, string sym = "")
  {
   string body = StringFormat("{\"token\":%s,\"id\":%s,\"ok\":%s,\"retcode\":%d,\"message\":%s,\"order\":%I64u,\"positionId\":%I64d,\"price\":%s,\"volume\":%s,\"symbol\":%s}",
                              J(Token), J(id), ok ? "true" : "false", (int)trade.ResultRetcode(), J(message), order, positionId, N(price, 8), N(volume, 2), J(sym));
   string resp;
   Http("/api/mt5/result", body, resp);
   PrintFormat("NEXORA: command %s %s — %s", id, ok ? "OK" : "FAILED", message);
  }

double NormalizeLots(string sym, double lots)
  {
   double step = SymbolInfoDouble(sym, SYMBOL_VOLUME_STEP);
   double vmin = SymbolInfoDouble(sym, SYMBOL_VOLUME_MIN);
   double vmax = SymbolInfoDouble(sym, SYMBOL_VOLUME_MAX);
   if(step <= 0) step = 0.01;
   lots = MathFloor(lots / step + 1e-9) * step;
   lots = MathMin(lots, MathMin(vmax, MaxLots));
   if(lots < vmin) return 0;
   return NormalizeDouble(lots, 2);
  }

void DoOpen(string id, string nx, string side, double lots, double sl, double tp, double ref, string comment)
  {
   string sym = Resolve(nx);
   if(sym == "") { SendResult(id, false, "Symbol " + nx + " not found at this broker. Set SymbolSuffix or SymbolMap."); return; }
   int digits = (int)SymbolInfoInteger(sym, SYMBOL_DIGITS);
   double bid = SymbolInfoDouble(sym, SYMBOL_BID);
   double ask = SymbolInfoDouble(sym, SYMBOL_ASK);
   bool buy = (side == "buy");
   double now = buy ? ask : bid;
   if(now <= 0) { SendResult(id, false, "No quote for " + sym + " (market closed?)"); return; }

   if(ref > 0 && MathAbs(now - ref) / ref * 100.0 > MaxDeviationPct)
     {
      SendResult(id, false, StringFormat("Price moved %.3f%% since the signal (limit %.2f%%)", MathAbs(now - ref) / ref * 100.0, MaxDeviationPct));
      return;
     }
   if(sl <= 0 || (buy && sl >= bid) || (!buy && sl <= ask))
     {
      SendResult(id, false, "Stop loss missing or on the wrong side of the current price");
      return;
     }
   double vol = NormalizeLots(sym, lots);
   if(vol <= 0) { SendResult(id, false, "Volume below the broker minimum"); return; }

   sl = NormalizeDouble(sl, digits);
   tp = tp > 0 ? NormalizeDouble(tp, digits) : 0;
   trade.SetTypeFillingBySymbol(sym);
   bool ok = buy ? trade.Buy(vol, sym, 0.0, sl, tp, comment) : trade.Sell(vol, sym, 0.0, sl, tp, comment);
   uint rc = trade.ResultRetcode();
   if(!ok || (rc != TRADE_RETCODE_DONE && rc != TRADE_RETCODE_PLACED && rc != TRADE_RETCODE_DONE_PARTIAL))
     {
      SendResult(id, false, StringFormat("%u %s", rc, trade.ResultRetcodeDescription()));
      return;
     }
   long positionId = 0;
   ulong deal = trade.ResultDeal();
   if(deal > 0 && HistoryDealSelect(deal)) positionId = HistoryDealGetInteger(deal, DEAL_POSITION_ID);
   if(positionId == 0) positionId = (long)trade.ResultOrder();
   SendResult(id, true, "filled", trade.ResultOrder(), positionId, trade.ResultPrice(), trade.ResultVolume(), sym);
  }

int ClosePositions(string nx, ulong onlyTicket, bool all)
  {
   int closed = 0;
   string sym = (nx == "" || all) ? "" : Resolve(nx);
   for(int i = PositionsTotal() - 1; i >= 0; i--)
     {
      ulong ticket = PositionGetTicket(i);
      if(ticket == 0) continue;
      if(onlyTicket > 0 && ticket != onlyTicket) continue;
      if(onlyTicket == 0 && PositionGetInteger(POSITION_MAGIC) != Magic) continue;
      if(onlyTicket == 0 && !all && PositionGetString(POSITION_SYMBOL) != sym) continue;
      if(trade.PositionClose(ticket, SlippagePoints)) closed++;
     }
   return closed;
  }

//--- candle history for NEXORA's Strategy Runner / Lab -----------------
ENUM_TIMEFRAMES TfFromString(string tf)
  {
   if(tf == "M1")  return PERIOD_M1;
   if(tf == "M5")  return PERIOD_M5;
   if(tf == "M15") return PERIOD_M15;
   if(tf == "M30") return PERIOD_M30;
   if(tf == "H1")  return PERIOD_H1;
   if(tf == "H4")  return PERIOD_H4;
   if(tf == "D1")  return PERIOD_D1;
   if(tf == "W1")  return PERIOD_W1;
   return PERIOD_CURRENT;
  }

void SendBars(string line)
  {
   // BARS|reqId|nxSymbol|tf|count
   string f[];
   if(StringSplit(line, '|', f) < 5) return;
   string reqId = f[1], nx = f[2], tfs = f[3];
   int count = (int)MathMin(5000, MathMax(10, StringToInteger(f[4])));
   string sym = Resolve(nx);
   ENUM_TIMEFRAMES tf = TfFromString(tfs);
   string body;
   if(sym == "" || tf == PERIOD_CURRENT)
     {
      body = StringFormat("{\"token\":%s,\"reqId\":%s,\"symbol\":%s,\"tf\":%s,\"error\":%s,\"bars\":[]}", J(Token), J(reqId), J(nx), J(tfs), J(sym == "" ? "symbol not found" : "bad timeframe"));
     }
   else
     {
      MqlRates rates[];
      ArraySetAsSeries(rates, false);
      int n = CopyRates(sym, tf, 0, count, rates);
      int digits = (int)SymbolInfoInteger(sym, SYMBOL_DIGITS);
      string arr = "[";
      for(int i = 0; i < n; i++)
        {
         if(i > 0) arr += ",";
         arr += StringFormat("[%I64d,%s,%s,%s,%s,%I64d]", (long)rates[i].time, N(rates[i].open, digits), N(rates[i].high, digits), N(rates[i].low, digits), N(rates[i].close, digits), (long)rates[i].tick_volume);
        }
      arr += "]";
      body = StringFormat("{\"token\":%s,\"reqId\":%s,\"symbol\":%s,\"broker\":%s,\"tf\":%s,\"serverTime\":%I64d,\"bars\":%s}", J(Token), J(reqId), J(nx), J(sym), J(tfs), (long)TimeCurrent(), arr);
     }
   string resp;
   Http("/api/mt5/bars", body, resp);
  }

void Execute(string line)
  {
   // CMD|id|type|symbol|side|lots|sl|tp|ref|ticket|comment
   string f[];
   if(StringSplit(line, '|', f) < 11) return;
   string id = f[1], type = f[2], nx = f[3], side = f[4], comment = f[10];
   double lots = StringToDouble(f[5]);
   double sl = StringToDouble(f[6]);
   double tp = StringToDouble(f[7]);
   double ref = StringToDouble(f[8]);
   ulong ticket = (ulong)StringToInteger(f[9]);

   if(!IsDemo())
     {
      SendResult(id, false, "Refused: this is a " + TradeModeName() + " account. The NEXORA bridge trades demo accounts only.");
      return;
     }
   if(!TradingAllowed())
     {
      SendResult(id, false, "Algo Trading is off in the terminal or for this EA.");
      return;
     }

   if(type == "open") DoOpen(id, nx, side, lots, sl, tp, ref, comment);
   else if(type == "close") SendResult(id, true, StringFormat("closed %d", ClosePositions(nx, 0, false)));
   else if(type == "close_all") SendResult(id, true, StringFormat("closed %d", ClosePositions("", 0, true)));
   else if(type == "modify")
     {
      // move the stop (trailing) — only for positions NEXORA opened
      if(!PositionSelectByTicket(ticket) || PositionGetInteger(POSITION_MAGIC) != Magic) { SendResult(id, false, "position not found"); return; }
      string psym = PositionGetString(POSITION_SYMBOL);
      int pd = (int)SymbolInfoInteger(psym, SYMBOL_DIGITS);
      double newTp = tp > 0 ? NormalizeDouble(tp, pd) : PositionGetDouble(POSITION_TP);
      bool ok = trade.PositionModify(ticket, NormalizeDouble(sl, pd), newTp);
      SendResult(id, ok, ok ? "modified" : StringFormat("%u %s", trade.ResultRetcode(), trade.ResultRetcodeDescription()));
     }
   else if(type == "close_ticket")
     {
      int n = ClosePositions("", ticket, false);
      SendResult(id, n > 0, n > 0 ? "closed" : "position not found or close failed");
     }
   else SendResult(id, false, "unknown command " + type);
  }

//--- poll loop ----------------------------------------------------
void Poll()
  {
   string body = StringFormat("{\"token\":%s,\"version\":%s,\"terminal\":%s,\"account\":%s,\"positions\":%s,\"symbols\":%s,\"deals\":%s,\"time\":%I64d}",
                              J(Token), J(EA_VERSION), J(TerminalInfoString(TERMINAL_NAME)),
                              AccountJson(), PositionsJson(), SymbolsJson(), DealsJson(), (long)TimeCurrent());
   string resp;
   if(!Http("/api/mt5/poll", body, resp)) return;

   string lines[];
   int n = StringSplit(resp, '\n', lines);
   for(int i = 0; i < n; i++)
     {
      string line = lines[i];
      StringTrimRight(line);
      if(StringFind(line, "WATCH|") == 0)
        {
         string syms[];
         int k = StringSplit(StringSubstr(line, 6), ',', syms);
         for(int j = 0; j < k; j++) if(syms[j] != "") Resolve(syms[j]);
        }
      else if(StringFind(line, "DEALS_FROM|") == 0)
        {
         long from = StringToInteger(StringSubstr(line, 11));
         if(from > (long)g_lastDealTime) g_lastDealTime = (datetime)from;
        }
      else if(StringFind(line, "ERR|") == 0)
        {
         if(g_failStreak++ % 30 == 0) Print("NEXORA: ", StringSubstr(line, 4));
        }
      else if(StringFind(line, "CMD|") == 0) Execute(line);
      else if(StringFind(line, "BARS|") == 0) SendBars(line);
     }
  }

//+------------------------------------------------------------------+
int OnInit()
  {
   if(Token == "")
     {
      Alert("NEXORA: paste the bridge token from NEXORA > MT5 Bridge into the EA inputs.");
      return INIT_PARAMETERS_INCORRECT;
     }
   trade.SetExpertMagicNumber((ulong)Magic);
   trade.SetDeviationInPoints(SlippagePoints);
   trade.SetAsyncMode(false);
   g_lastDealTime = TimeCurrent() - 7 * 86400;
   if(!IsDemo())
      Alert("NEXORA: this is a ", TradeModeName(), " account. The bridge will report data but will NOT trade.");
   EventSetMillisecondTimer(MathMax(250, PollMs));
   Print("NEXORA bridge ", EA_VERSION, " started · ", NexoraUrl, " · account ", AccountInfoInteger(ACCOUNT_LOGIN), " (", TradeModeName(), ")");
   return INIT_SUCCEEDED;
  }

void OnDeinit(const int reason)
  {
   EventKillTimer();
  }

void OnTimer()
  {
   Poll();
  }
//+------------------------------------------------------------------+
