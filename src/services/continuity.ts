import {fallbackSha256} from './chunk-transfer';
import {stamp,type Message,type Summary,type SourceRef,type SceneState} from '../core/models';
const SHA256_RE=/^sha256:[a-f0-9]{64}$/;
export function sourceTextHash(text:string):string{return 'sha256:'+fallbackSha256(new TextEncoder().encode(text).buffer as ArrayBuffer);}
export function sourceRefOf(message:Pick<Message,'id'|'text'>):SourceRef{return {id:message.id,text:'',textHash:sourceTextHash(message.text)};}
export function sourceRefMatchesText(source:SourceRef,text:string):boolean{
 if(typeof source.textHash==='string'&&SHA256_RE.test(source.textHash)){
  return sourceTextHash(text)===source.textHash&&(source.text===''||source.text===text);
 }
 return text===source.text;
}
export function sessionMessages(records:Message[],id:string){return records.filter(m=>m.sessionId===id&&!m.deletedAt).sort((a,b)=>(a.createdAt??a.updatedAt).localeCompare(b.createdAt??b.updatedAt));}
export function sourcesValid(sources:SourceRef[],messages:Message[]){return sources.length>0&&sources.every(s=>messages.some(m=>m.id===s.id&&!m.deletedAt&&!m.contextExcluded&&sourceRefMatchesText(s,m.text)));}
export function sceneValid(scene:SceneState,messages:Message[]){return scene.lineageVersion===1&&sourcesValid(scene.sources,messages);}
export function createSummary(sessionId:string,text:string,messages:Message[],from:number,to:number,model:string):Summary{
 if(!Number.isInteger(from)||!Number.isInteger(to)||from<1||to<from||to>messages.length)throw Error('楼层范围无效。');if(!text.trim())throw Error('总结内容为空。');return {...stamp('summary'),kind:'summary',sessionId,text,sources:messages.slice(from-1,to).map(sourceRefOf),from,to,model};
}
export function reminderTarget(text:string,messages:Message[]):Message|undefined{
 if(!/(记住你(今天|刚才|自己)?说过的话|记住你(今天|刚才)?的承诺|别忘了你(刚才|今天)?答应)/.test(text))return;
 const last=messages.at(-1);return last?.role==='assistant'?last:undefined;
}
