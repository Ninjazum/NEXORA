import type { z } from "zod";
export type StepType="condition"|"transform"|"ai"|"agent"|"research"|"task"|"notify"|"memory"|"http"|"email"|"approval"|"consult"|"delay";
export type EventName="leadpilot.inquiry"|"research.done"|"prospect.qualified"|"saas.payment";
export const STEP_TYPES:Record<StepType,string>;
export const EVENTS:Record<EventName,string>;
export interface Step {id:string;type:StepType;name?:string;config?:Record<string,unknown>;next?:string;onError?:string;retry?:{max?:number;backoffSec?:number}}
export interface Workflow {trigger:{type:"manual"|"schedule"|"webhook"|"event";event?:EventName;schedule?:{kind:"daily"|"interval";time?:string;everyMin?:number;days?:number[]|null}};steps:Step[]}
export type ParsedWorkflow=Workflow & {steps:(Step & {name:string;config:Record<string,unknown>;onError:string;retry:{max:number;backoffSec:number}})[]};
export const Definition:z.ZodType<ParsedWorkflow,Workflow>;
export function validateDefinition(raw:unknown):{ok:true;errors:string[];definition:ParsedWorkflow}|{ok:false;errors:string[];definition?:ParsedWorkflow};
