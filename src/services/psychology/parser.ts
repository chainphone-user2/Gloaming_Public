import JSON5 from 'json5';import type {PsychologyOperation} from '../../core/psychology';import {jsonValue} from '../auxiliary/variables';import {psychologyLimits} from './data';
export interface ParsedUpdates {operations:PsychologyOperation[];diagnostics:string[];incomplete:boolean;body:string;displayBody:string;blocks:{raw:string;closed:boolean}[]}
/** Only explicit update blocks outside Markdown fences/thinking are data. Never eval model text. */
export function parseUpdates(text:string):ParsedUpdates{
 if(text.length>psychologyLimits.input)throw Error('心理解析输入超过200万字符');
 const blocks:string[]=[],body:string[]=[],display:string[]=[],rawBlocks:{raw:string;closed:boolean}[]=[],diagnostics:string[]=[];let fence='',thinking=false,buffer:string[]|undefined,rawBuffer:string[]|undefined,incomplete=false,scan={quote:'',escape:false,comment:false};
 const narrative=(line:string)=>{body.push(line);display.push(line);};
 const suffix=(value:string,index:number)=>{const tag=value.slice(index).match(/^<\/UpdateVariable\s*>/i);const rest=value.slice(index+(tag?.[0].length??0));if(rest.trim())narrative(rest);};
 for(const line of text.split(/\r?\n/)){
  if(rawBuffer)rawBuffer.push(line);
  const trimmed=line.trim();if(/^(```|~~~)/.test(trimmed)){const mark=trimmed.slice(0,3);if(!fence)fence=mark;else if(fence===mark)fence='';if(!buffer)narrative(line);continue;}
  if(fence){if(!buffer)narrative(line);continue;}
  if(/^<(think|analysis)>/i.test(trimmed)&&!buffer){thinking=true;if(!/<\/(think|analysis)>/i.test(trimmed))continue;thinking=false;continue;}
  if(thinking){if(/<\/(think|analysis)>/i.test(trimmed))thinking=false;continue;}
  if(!buffer){const match=trimmed.match(/^<UpdateVariable\s*>/i);if(!match){narrative(line);continue;}buffer=[];rawBuffer=[line];scan={quote:'',escape:false,comment:false};const tail=trimmed.slice(match[0].length),end=closingTag(tail,scan);if(end>=0){blocks.push(tail.slice(0,end));rawBlocks.push({raw:rawBuffer.join('\n'),closed:true});rawBuffer=undefined;buffer=undefined;suffix(tail,end);}else buffer.push(tail);}
  else {const end=closingTag(line,scan);if(end>=0){buffer.push(line.slice(0,end));blocks.push(buffer.join('\n'));rawBlocks.push({raw:rawBuffer!.join('\n'),closed:true});rawBuffer=undefined;buffer=undefined;suffix(line,end);}else buffer.push(line);}
 }
 if(buffer){display.push(...rawBuffer??[]);rawBlocks.push({raw:(rawBuffer??[]).join('\n'),closed:false});incomplete=true;diagnostics.push('更新标签未闭合，本段不执行');}
 const operations:PsychologyOperation[]=[];
 for(const raw of blocks){try{if(raw.length>psychologyLimits.block)throw Error('单个更新块超过10万字符');const block=raw.replace(/<Analysis\s*>[\s\S]*?<\/Analysis\s*>/gi,'').trim(),patch=block.match(/<JSONPatch>([\s\S]*?)<\/JSONPatch>/i);if(patch||block.startsWith('[')){
   const value=JSON5.parse(patch?patch[1]:block);if(!Array.isArray(value))throw Error('JSONPatch必须是数组');
   for(const item of value){if(!item||typeof item!=='object'||typeof item.path!=='string')throw Error('补丁路径缺失');const kind=({replace:'set',add:'insert',insert:'insert',remove:'remove',delta:'add',move:'move'} as const)[item.op as 'replace'];if(!kind)throw Error('未支持JSONPatch操作：'+item.op);operations.push({op:kind,path:item.path,...(Object.hasOwn(item,'value')?{value:jsonValue(item.value)}:{}),...(typeof item.from==='string'?{from:item.from}:{}),reason:typeof item.reason==='string'?item.reason:'',...(typeof item.evidence==='string'?{evidence:item.evidence}:{})});}
  }else operations.push(...parseLegacy(block));
  if(operations.length>psychologyLimits.operations)throw Error('心理更新操作超过128条');
 }catch(error){diagnostics.push(error instanceof Error?error.message:String(error));}}
 // A malformed closed block invalidates the update batch, rather than executing a regex-selected fragment.
 return {operations:diagnostics.some(x=>x!=='更新标签未闭合，本段不执行')?[]:operations,diagnostics,incomplete,body:body.join('\n'),displayBody:display.join('\n'),blocks:rawBlocks};
}
function parseLegacy(text:string):PsychologyOperation[]{
 const out:PsychologyOperation[]=[];let i=0;
 while(i<text.length){while(/\s|;/.test(text[i]??'')&&i<text.length)i++;if(i>=text.length)break;if(text.slice(i,i+2)==='//'){i=text.indexOf('\n',i);if(i<0)break;continue;}
  const match=text.slice(i).match(/^_\.(set|add|insert|assign|remove|unset|delete)\s*\(/);if(!match)throw Error('更新块只允许声明支持的_.set/add/insert/remove命令');i+=match[0].length;
  const args:string[]=[];let start=i,depth=0,quote='',escape=false,closed=false;
  for(;i<text.length;i++){const c=text[i];if(quote){if(escape)escape=false;else if(c==='\\')escape=true;else if(c===quote)quote='';continue;}if(c==='"'||c==="'"){quote=c;continue;}if('([{'.includes(c)){depth++;continue;}if(c===')'&&depth===0){const tail=text.slice(start,i).trim();if(tail)args.push(tail);i++;closed=true;break;}if(')]}'.includes(c)){depth--;if(depth<0)throw Error('更新参数括号不匹配');continue;}if(c===','&&depth===0){args.push(text.slice(start,i).trim());start=i+1;}}
  if(!closed)throw Error('更新命令未闭合');const values=args.map(arg=>jsonValue(JSON5.parse(arg)));if(typeof values[0]!=='string')throw Error('更新路径必须是字符串');
  while(text[i]===' '||text[i]==='\t'||text[i]===';')i++;let reason='',evidence:string|undefined;if(text.slice(i,i+2)==='//'){const end=text.indexOf('\n',i),comment=text.slice(i+2,end<0?text.length:end).trim(),split=comment.match(/^(.*?)\s*\|\s*(?:evidence|依据)\s*[:：]\s*([\s\S]+)$/i);reason=split?split[1].trim():comment;evidence=split?.[2].trim();i=end<0?text.length:end;}
  const name=match[1],operation:PsychologyOperation={op:name==='set'?'set':name==='add'?'add':['insert','assign'].includes(name)?'insert':'remove',path:values[0],reason,...(evidence?{evidence}:{})};
  if(name==='set'){if(values.length!==2&&values.length!==3)throw Error('set需要path,new或path,old,new');operation.value=values.at(-1);if(values.length===3){operation.hasOld=true;operation.old=values[1];}}
  else if(name==='add'){if(values.length!==2)throw Error('add仅支持path,delta');operation.value=values[1];}
  else if(operation.op==='insert'){if(values.length!==2&&values.length!==3)throw Error('insert需要path,value或path,index/key,value');operation.value=values.at(-1);if(values.length===3){if(typeof values[1]!=='string'&&typeof values[1]!=='number')throw Error('insert索引必须为字符串或数值');operation.index=values[1];}}
  else {if(values.length!==1&&values.length!==2)throw Error('remove仅支持path或path,index/key');if(values.length===2){if(typeof values[1]!=='string'&&typeof values[1]!=='number')throw Error('remove索引必须为字符串或数值');operation.index=values[1];}}
  out.push(operation);if(out.length>psychologyLimits.operations)throw Error('心理更新操作超过128条');
 }return out;
}

function closingTag(line:string,state:{quote:string;escape:boolean;comment:boolean;analysis?:boolean}):number{
 for(let i=0;i<line.length;i++){
  const c=line[i];if(state.analysis){const close=line.slice(i).match(/^<\/Analysis\s*>/i);if(close){state.analysis=false;i+=close[0].length-1;}continue;}if(state.comment){if(line.slice(i,i+2)==='*/'){state.comment=false;i++;}continue;}
  if(state.quote){if(state.escape)state.escape=false;else if(c==='\\')state.escape=true;else if(c===state.quote)state.quote='';continue;}
  if(line.slice(i,i+2)==='//')break;if(line.slice(i,i+2)==='/*'){state.comment=true;i++;continue;}
  const analysis=line.slice(i).match(/^<Analysis\s*>/i);if(analysis){state.analysis=true;i+=analysis[0].length-1;continue;}
  if(c==='"'||c==="'"){state.quote=c;continue;}if(c==='<'&&/^<\/UpdateVariable\s*>/i.test(line.slice(i)))return i;
 }return -1;
}
