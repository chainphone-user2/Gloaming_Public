import type {NativeRegexRule} from '../../../core/preset-adapters';
export interface RegexItem {id:string;text:string;placement:1|2;stage:'display'|'prompt';depth?:number;edited?:boolean}
export interface RegexJob {rules:NativeRegexRule[];items:RegexItem[];names:{char:string;user:string}}
export interface RegexResult {items:{id:string;text:string}[];report:string[]}
export interface RegexWorker {postMessage(job:RegexJob):void;terminate():unknown;onmessage:((event:{data:{result?:RegexResult;error?:string}})=>void)|null;onerror:((event:{message:string;preventDefault?:()=>void})=>void)|null}
export type RegexWorkerFactory=()=>RegexWorker;
export const regexLimits={timeoutMs:2500,maxText:2000000,maxInput:12000000,maxRules:100,maxItems:200} as const;
