import type { z } from "zod";
export type Autonomy="observe"|"suggest"|"act";
export const AUTONOMY:Record<Autonomy,{label:string;doc:string}>;
export interface Agent {
  name:string;objective:string;instructions:string;tools:string[];autonomy:Autonomy;
  dept:"assistant"|"trading"|"commerce"|"intel"|"marketing"|"support"|"finance"|"security"|"custom";
  businessId:string|null;memoryScope:"own"|"dept"|"global";
  model:{prefer:"auto"|"gemini"|"anthropic"|"ollama";strict:boolean;allowPaid:boolean};
  limits:{maxRunsPerDay:number;maxToolCalls:number};
  schedule:{kind:"manual"|"daily"|"interval";time:string;days:number[]|null;everyMin:number;prompt:string};
  communication:{channels:("dashboard"|"telegram"|"discord")[];notifyOn:"always"|"findings"|"never";quietFrom:string|null;quietTo:string|null};
}
export type AgentInput=Pick<Agent,"name"|"objective"> & {[K in Exclude<keyof Agent,"name"|"objective">]?: K extends "model"|"limits"|"schedule"|"communication" ? Partial<Agent[K]> : Agent[K]};
export const AgentConfig:z.ZodType<Agent,AgentInput>;
