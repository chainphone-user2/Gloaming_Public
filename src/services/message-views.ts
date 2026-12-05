import type {Message,Session} from '../core/models';
import {stripStateBlock} from '../psychology-core';
import {parseUpdates} from './psychology/parser';
import {fingerprint} from './psychology/data';
import {candidateVariant} from './state-identity';
export const messageViewVersion='narrative-v1';
export interface TextViews {raw:string;display:string;history:string;extraction:string;blocks:number;incomplete:boolean;diagnostics:string[]}
export function textViews(text:string,psychology:boolean):TextViews{
 const stripped=stripStateBlock(text);
 if(!psychology)return {raw:text,display:stripped,history:stripped,extraction:stripped,blocks:0,incomplete:false,diagnostics:[]};
 try{const parsed=parseUpdates(stripped);let display=parsed.displayBody;
  for(const block of parsed.blocks)if(!block.closed){const longest=Math.max(2,...[...block.raw.matchAll(/~+/g)].map(m=>m[0].length)),fence='~'.repeat(longest+1);display=display.replace(block.raw,'\n'+fence+'\n'+block.raw+'\n'+fence+'\n');}
  return {raw:text,display,history:parsed.body,extraction:parsed.body,blocks:parsed.blocks.length,incomplete:parsed.incomplete,diagnostics:parsed.diagnostics};
 }catch(e){return {raw:text,display:stripped,history:'',extraction:'',blocks:0,incomplete:false,diagnostics:[e instanceof Error?e.message:String(e)]};}
}
export function messageViews(message:Message,session?:{psychology?:Pick<NonNullable<Session['psychology']>,'enabled'>}){
 const enabled=message.role==='assistant'&&!!(session?.psychology?.enabled||message.psychologyReport||message.auxiliary?.after.psychology),views=textViews(message.text,enabled);
 let status:'unprocessed'|'expired'|NonNullable<Message['psychologyReport']>['status']='unprocessed';
 if(message.psychologyReport){try{status=message.psychologyReport.bodyFingerprint===fingerprint(message.text)&&message.psychologyReport.variant===candidateVariant(message)?message.psychologyReport.status:'expired';}catch{status='expired';}}
 const decisions={accepted:0,proposed:0,rejected:0};if(status!=='expired')for(const c of message.psychologyReport?.changes??[])decisions[c.status]++;
 return {...views,enabled,status,decisions,manualReason:message.auxiliaryBaseline?.state.reason};
}
