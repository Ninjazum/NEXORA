import type { z } from "zod";
export interface Candle { t:number; o:number; h:number; l:number; c:number; v?:number }
export interface Condition {left:string; op:"crosses_above"|"crosses_below"|">"|"<"; right:string}
export interface Strategy {
  name:string; description?:string; long:Condition[]; short:Condition[];
  atrPeriod?:number; slAtr:number; tpRR:number; riskPct:number; costR?:number;
  exitOnOpposite?:boolean; trailAtr?:number;
  htf?:{tf:"15m"|"30m"|"1h"|"4h"|"1d"|"1w";long:Condition[];short:Condition[]}|null;
}
export interface Trade {side:"buy"|"sell";entryTime:number;exitTime:number;entry:number;exit:number;r:number;pnlPct:number;bars:number;reason:string}
export interface Stats {
  trades:number;winRate:number;netPct:number;profitFactor:number|null;expectancyR:number;totalR:number;
  maxDrawdownPct:number;avgBars:number;longs:number;shorts:number;buyAndHoldPct:number;years:number;rPerYear:number
}
export const StrategySchema:z.ZodType<Required<Strategy>,Strategy>;
export const TEMPLATES:Strategy[];
export const TF_MS:Record<"1m"|"5m"|"15m"|"30m"|"1h"|"4h"|"1d"|"1w",number>;
export function backtestCandles(candles:Candle[],strategy:Strategy,options?:{from?:number;to?:number;tf?:keyof typeof TF_MS|null;startEquity?:number}):{
  strategy:Required<Strategy>;stats:Stats;trades:Trade[];curve:{t:number;equity:number}[]
};
export function resample(candles:Candle[],tfMs:number):Required<Candle>[];
export function makeSeriesResolver(candles:Candle[]):(ref:string|number)=>number[];
export function makeRuleChecker(series:ReturnType<typeof makeSeriesResolver>):(conditions:Condition[],i:number)=>boolean;
export function sma(values:number[],n:number):number[];
export function ema(values:number[],n:number):number[];
export function rsi(values:number[],n?:number):number[];
export function atr(candles:Candle[],n?:number):number[];
export function adx(candles:Candle[],n?:number):number[];
export function highest(candles:Candle[],n:number):number[];
export function lowest(candles:Candle[],n:number):number[];
