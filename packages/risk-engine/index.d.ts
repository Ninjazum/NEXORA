export interface Contract {base:string;quote:string;contractSize:number;pip:number;digits:number}
export const SYMBOLS:Record<string,Contract>;
export type Rates=Record<string,number>;
export function normalizeSymbol(raw:string):string;
export function valuePerPoint(symbol:string,price:number,accountCurrency?:string,rates?:Rates):number|null;
export interface PositionInput {symbol:string;entry:number;stopLoss:number;riskAmount:number;accountCurrency?:string;rates?:Rates}
export function positionSize(input:PositionInput):{lots:number;vpp:number|null;distance:number;riskAtLots?:number};
