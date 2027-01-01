export type Provider="anthropic"|"gemini"|"ollama";
export type Privacy="strict-offline"|"free-only"|"hybrid"|"paid";
export const PRIVACY:Privacy[];
export const PROVIDERS:Provider[];
export function isLocalUrl(url:string):boolean;
export interface Settings {
  mode:"auto"|"gemini-first"|"gemini-only"|"claude-only"|"ollama-only";
  privacy:Privacy; pin?:{provider:Provider}|null;ollamaUrl?:string;allowPaid?:boolean;geminiTier?:"free"|"paid"
}
export interface RoutingOptions {
  pii?:boolean;configured?:Partial<Record<Provider,()=>boolean>>;down?:Partial<Record<Provider,number>>;
  budgetLeft?:(key:string)=>number;allowPII?:boolean
}
export function selectProviders(settings:Settings,options?:RoutingOptions):Provider[];
