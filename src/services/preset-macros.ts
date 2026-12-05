import {completionMacroNames} from '../core/completion-templates';
import {formatDateTime,humanizeDurationMs,parseDateInput} from './date-format';
/** Pure ST-style macro evaluation. The host owns persistence and request lifetime. */
import {readPath} from './auxiliary/read-path';
export type MacroVariables=Record<string,string>;
export interface MacroDiagnostic {code:'unknown'|'missing'|'execution-flag';name:string;source:string;offset:number;message:string}
export interface MacroEnvironment {
 values?:Readonly<Record<string,string>>;
 local?:Readonly<MacroVariables>;
 global?:Readonly<MacroVariables>;
 seed?:string;
 now?:number;
 random?:()=>number;
 scope?:string;
 messageVariables?:Readonly<Record<string,unknown>>;
 greetings?:readonly string[];
 idleSince?:number|null;
}
interface TextNode {kind:'text';text:string;offset:number}
interface CallNode {kind:'call';raw:string;inner:Node[];offset:number;body?:Node[]}
type Node=TextNode|CallNode;
interface Header {name:string;args:Node[][];preserve:boolean;flags?:string}
const simpleNames=[...completionMacroNames,'groupnotmuted','allchatrange','lastswipeid','currentswipeid','user','char','group','charifnotgroup','notchar','description','personality','scenario','persona','mesexamples','charversion','original','input','lastmessage','lastusermessage','lastcharmessage','lastmessageid','lastgenerationtype','model','maxprompt','maxcontext','maxresponse'];
const macroAliases:Record<string,string>={comment:'//',chardescription:'description',charpersonality:'personality',charscenario:'scenario',version:'charversion',char_version:'charversion',idle_duration:'idleduration',creatornotes:'charcreatornotes',greeting:'charfirstmessage',maxprompttokens:'maxprompt',maxcontexttokens:'maxcontext',maxresponsetokens:'maxresponse',setvarindex:'setvarkey',getvarindex:'getvarkey',setglobalvarindex:'setglobalvarkey',getglobalvarindex:'getglobalvarkey'};
const functions=['idleduration','roll','datetimeformat','timediff','reverse','setvarkey','getvarkey','setglobalvarkey','getglobalvarkey','charfirstmessage','charcreatornotes','mesexamplesraw','charprompt','charinstruction','chardepthprompt','setvar','getvar','addvar','incvar','decvar','hasvar','varexists','deletevar','flushvar','setglobalvar','getglobalvar','addglobalvar','incglobalvar','decglobalvar','hasglobalvar','globalvarexists','deleteglobalvar','flushglobalvar','if','else','random','pick','trim','newline','space','noop','//','time','date','weekday','isotime','isodate'];
export const macroNames=new Set([...simpleNames,...functions,...Object.keys(macroAliases),'get_message_variable']);
export class MacroError extends Error {constructor(message:string,readonly source:string,readonly offset:number){super(`${source}，位置 ${offset+1}：${message}`);this.name='MacroError';}}
function hash(value:string){let state=2166136261;for(let i=0;i<value.length;i++)state=Math.imul(state^value.charCodeAt(i),16777619);return state>>>0;}
function generator(seed:string){let state=hash(seed);return()=>{state+=0x6D2B79F5;let x=state;x=Math.imul(x^(x>>>15),x|1);x^=x+Math.imul(x^(x>>>7),x|61);return((x^(x>>>14))>>>0)/4294967296;};}

function parse(text:string,source:string):Node[]{
 let index=0;
 function sequence(nested:boolean,depth:number):Node[]{
  if(depth>64)throw new MacroError('宏嵌套超过64层',source,index);
  const nodes:Node[]=[];let start=index;
  while(index<text.length){
   if(text.startsWith('}}',index)&&nested){if(index>start)nodes.push({kind:'text',text:text.slice(start,index),offset:start});return nodes;}
   if(text.startsWith('{{',index)&&text[index-1]!=='\\'){
    if(index>start)nodes.push({kind:'text',text:text.slice(start,index),offset:start});
    const offset=index;index+=2;const inner=sequence(true,depth+1);
    if(!text.startsWith('}}',index))throw new MacroError('宏缺少结束符 }}',source,offset);
    index+=2;nodes.push({kind:'call',inner,raw:text.slice(offset,index),offset});start=index;
   }else index++;
  }
  if(index>start)nodes.push({kind:'text',text:text.slice(start,index),offset:start});return nodes;
 }
 return sequence(false,0);
}
function header(node:CallNode):Header{
 const first=node.inner[0];if(!first||first.kind!=='text')return {name:'',args:[node.inner],preserve:false};
 const match=first.text.match(/^\s*([!?~#>\s]*)(\/\/|\/?[\w.$-]+)(?:(\s*::|\s*:|\s+)|$)/);
 if(!match)return {name:'',args:[node.inner],preserve:false};
 const lower=match[2].toLowerCase(),name=Object.hasOwn(macroAliases,lower)?macroAliases[lower]:lower,preserve=match[1].includes('#'),flags=match[1].replace(/\s/g,'');
 if(name==='//')return {name,args:[],preserve,flags};
 const rest:Node[]=[{...first,text:first.text.slice(match[0].length)},...node.inner.slice(1)];
 if(rest.every(n=>n.kind==='text'&&!n.text))return {name,args:[],preserve,flags};
 const args:Node[][]=[[]];
 for(const n of rest){if(n.kind!=='text'){args.at(-1)!.push(n);continue;}const parts=n.text.split('::');let offset=n.offset;parts.forEach((text,i)=>{if(i)args.push([]);args.at(-1)!.push({kind:'text',text,offset});offset+=text.length+2;});}
 return {name,args,preserve,flags};
}
function scopes(nodes:Node[],source:string):Node[]{
 const result:Node[]=[],pairs=new Map<number,number>(),pending=new Map<string,number[]>();
 const scoped=(h:Header)=>h.name==='if'&&h.args.length===1||h.name==='trim'&&h.args.length===0||['setvar','setglobalvar'].includes(h.name)&&h.args.length===1;
 for(let i=0;i<nodes.length;i++){const node=nodes[i];if(node.kind==='text'||node.body)continue;const h=header(node);if(scoped(h)){const stack=pending.get(h.name)??[];stack.push(i);pending.set(h.name,stack);}else if(h.name.startsWith('/')&&h.name!=='//'){const start=pending.get(h.name.slice(1))?.pop();if(start!==undefined)pairs.set(start,i);}}
 for(let i=0;i<nodes.length;i++){
  const node=nodes[i];if(node.kind==='text'||node.body){result.push(node);continue;}const h=header(node),end=pairs.get(i);
  if(end!==undefined){result.push({...node,body:scopes(nodes.slice(i+1,end),source)});i=end;continue;}
  if(h.name==='if'&&h.args.length===1)throw new MacroError('if 缺少 /if',source,node.offset);
  result.push(node);
 }
 return result;
}
function shorthand(node:CallNode){const first=node.inner[0];if(first?.kind!=='text')return;const match=first.text.match(/^[\s!?~#>]*([.$])([a-zA-Z](?:[\w-]*[\w])?)(?=\s|[+?=|!<>-]|$)/);if(!match)return;const rest=first.text.slice(match[0].length).trimStart();if(!rest&&!node.inner.slice(1).length)return {flags:(first.text.match(/^[\s!?~#>]*/)?.[0]??'').replace(/\s/g,''),global:match[1]==='$',key:match[2],op:'get',value:[] as Node[]};const operator=rest.match(/^(\+\+|--|\?\?=|\?\?|\|\|=|\|\||\+=|-=|==|!=|>=|<=|>|<|=)/);if(!operator)return;return {flags:(first.text.match(/^[\s!?~#>]*/)?.[0]??'').replace(/\s/g,''),global:match[1]==='$',key:match[2],op:operator[1],value:[{...first,text:rest.slice(operator[0].length)},...node.inner.slice(1)]};}
function trimScopedContent(text:string){const lines=text.split('\n'),first=lines.find(line=>line.trim()),indent=first?.match(/^[ \t]*/)?.[0].length??0;return (indent?lines.map(line=>((line.match(/^[ \t]*/)?.[0].length??0)>=indent?line.slice(indent):line.trimStart())).join('\n'):text).trim();}
function normalize(value:string){return value.trim()!==''&&Number.isFinite(Number(value))?String(Number(value)):value;}
function variables(value:Readonly<MacroVariables>|undefined){return Object.assign(Object.create(null) as MacroVariables,value??{});}
function messageReadNodes(text:string):CallNode[]{
 if(!/get_message_variable/i.test(text))return [];
 const found:CallNode[]=[];
 const visit=(nodes:Node[])=>{for(const node of nodes){if(node.kind!=='call')continue;const h=header(node);if(h.name==='//')continue;if(h.name==='get_message_variable')found.push(node);else visit(node.inner);}};
 try{visit(parse(text,'消息变量读取'));}catch{return [];}
 return found;
}
/** Inspect the actual macro AST, not a word in a comment or an escaped token. */
export function hasMessageVariableMacro(text:string){return messageReadNodes(text).length>0;}
/** Legacy compatibility adds this one read operation without enabling ST commands.
 * Literal chunks retain their previous expander; data returned by the read is inert.
 */
export function expandMessageVariables(text:string,environment:MacroEnvironment,literal:(text:string)=>string=String,onRead?:(missing:boolean)=>void):string {
 const nodes=messageReadNodes(text);if(!nodes.length)return literal(text);
 let result='',cursor=0;
 for(const node of nodes){
  const h=header(node);if(h.args.length!==1||h.args[0].some(n=>n.kind!=='text'))throw new MacroError('get_message_variable 只接受单个字面路径','消息变量读取',node.offset);
  const path=h.args[0].map(n=>(n as TextNode).text).join('').trim();if(!path)throw new MacroError('get_message_variable 缺少变量路径','消息变量读取',node.offset);
  const value=readPath(environment.messageVariables,path);onRead?.(value===undefined);
  result+=literal(text.slice(cursor,node.offset))+(value===undefined?'':typeof value==='object'?JSON.stringify(value):String(value));cursor=node.offset+node.raw.length;
 }
 return result+literal(text.slice(cursor));
}
export function createMacroRuntime(environment:MacroEnvironment={}){
 const local=variables(environment.local),global=variables(environment.global),values=variables(Object.fromEntries(Object.entries(environment.values??{}).map(([k,v])=>[k.toLowerCase(),v])));
 const diagnostics:MacroDiagnostic[]=[],counts:Record<string,number>=Object.create(null),random=environment.random??generator(environment.seed??'preview'),now=new Date(environment.now??Date.now());
 let steps=0,activeOriginal:(()=>string)|undefined;
 const diagnostic=(name:string,source:string,offset:number,code:MacroDiagnostic['code']='unknown')=>{if(!diagnostics.some(d=>d.name===name&&d.source===source&&d.code===code))diagnostics.push({code,name,source,offset,message:code==='execution-flag'?`修饰符 ${name} 在固定ST版本也没有特定执行行为，本程序按普通顺序执行并保留此诊断`:code==='unknown'?`未支持宏 ${name}，原文保留`:`宏 ${name} 未提供上下文值，按空文本处理`});};
 function render(nodes:Node[],source:string,input:string,level=0):string{
  if(level>64)throw new MacroError('宏递归展开超过64层',source,0);
  const output:string[]=[];let length=0;
  const put=(text:string)=>{length+=text.length;if(length>2_000_000)throw new MacroError('宏展开超过200万字限制',source,0);output.push(text);};
  const resolve=(nodes:Node[])=>render(scopes(nodes,source),source,input,level+1);
  const add=(store:MacroVariables,key:string,addition:string,arrayValue:unknown=addition)=>{const previous=store[key]??'';let array:unknown;try{array=JSON.parse(previous);}catch{}const next=Array.isArray(array)?(array.push(arrayValue),JSON.stringify(array)):Number.isFinite(Number(previous||'0'))&&Number.isFinite(Number(addition))?String(Number(previous||'0')+Number(addition)):previous+addition;store[key]=next;return normalize(next);};
  for(const node of nodes){
   if(++steps>100_000)throw new MacroError('宏执行次数超过限制',source,node.offset);
   if(node.kind==='text'){put(node.text);continue;}
   const short=shorthand(node);
   if(short){for(const flag of short.flags)if('!?~>'.includes(flag))diagnostic(flag,source,node.offset,'execution-flag');const store=short.global?global:local,key=short.key,op=short.op,previous=store[key]??'',exists=Object.hasOwn(store,key),falsy=!previous||['false','off','0'].includes(normalize(previous).trim().toLowerCase());let resolved=false,cached='';const value=()=>{if(!resolved){cached=resolve(short.value).trim();resolved=true;}return cached;};counts[(short.global?'$':'.')+op]=(counts[(short.global?'$':'.')+op]??0)+1;
    if(op==='get')put(normalize(previous));
    else if(op==='++'||op==='--'){if(short.value.some(n=>n.kind!=='text'||n.text.trim()))throw new MacroError('自增/自减简写不能附带参数',source,node.offset);put(add(store,key,op==='++'?'1':'-1',op==='++'?1:-1));}
    else if(op==='=')store[key]=value();
    else if(op==='+=')add(store,key,value());
    else if(op==='-='){const number=Number(value());if(Number.isNaN(number))throw new MacroError('-= 简写只接受数字',source,node.offset);add(store,key,String(-number),-number);}
    else if(['||','??','||=','??='].includes(op)){const needs=op.startsWith('||')?falsy:!exists;if(needs){const next=value();if(op.endsWith('='))store[key]=next;put(next);}else put(normalize(previous));}
    else if(op==='=='||op==='!='){const same=normalize(previous)===value();put(String(op==='=='?same:!same));}
    else{const left=Number(normalize(previous)),right=Number(value());put(String(!Number.isNaN(left)&&!Number.isNaN(right)&&(op==='>'?left>right:op==='>='?left>=right:op==='<'?left<right:left<=right)));}continue;
   }
   const h=header(node),name=h.name;counts[name]=(counts[name]??0)+1;
   if(macroNames.has(name)||Object.hasOwn(values,name))for(const flag of h.flags??'')if('!?~>'.includes(flag))diagnostic(flag,source,node.offset,'execution-flag');
   if(name==='//')continue;
   if(name==='if'){
    let condition=resolve(h.args[0]??[]).trim(),invert=false;if(condition.startsWith('!')){invert=true;condition=condition.slice(1).trim();}
    if(condition.toLowerCase()==='original'&&activeOriginal)condition=activeOriginal();else if(condition.startsWith('.'))condition=local[condition.slice(1)]??'';else if(condition.startsWith('$'))condition=global[condition.slice(1)]??'';else if(Object.hasOwn(values,condition.toLowerCase()))condition=values[condition.toLowerCase()];
    let truthy=condition!==''&&!['false','off','0'].includes(condition.trim().toLowerCase());if(invert)truthy=!truthy;
    if(node.body){const split=node.body.findIndex(n=>n.kind==='call'&&header(n).name==='else');const chosen=truthy?(split<0?node.body:node.body.slice(0,split)):(split<0?[]:node.body.slice(split+1));const text=resolve(chosen);put(h.preserve?text:trimScopedContent(text));}
    else put(resolve(h.args[truthy?1:2]??[]));continue;
   }
   if(name.startsWith('/'))throw new MacroError(`多余的关闭标记 ${name}`,source,node.offset);
   if(!macroNames.has(name)&&!Object.hasOwn(values,name)){diagnostic(name||node.raw,source,node.offset);put(node.raw);continue;}
   const args=h.args.map(resolve);if(node.body){const body=resolve(node.body);args.push(h.preserve?body:trimScopedContent(body));}
   if(['setvarkey','getvarkey','setglobalvarkey','getglobalvarkey'].includes(name)){
    const writing=name.startsWith('set'),store=name.includes('global')?global:local,key=(args[0]??'').trim(),index=args[1];if(!key||index===undefined||writing&&args.length<3)throw new MacroError(`${name} 缺少变量名、键或值`,source,node.offset);
    if(['__proto__','constructor','prototype'].includes(index))throw new MacroError('索引宏不能读取或写入原型键',source,node.offset);
    const numeric=Number(index),property=Number.isNaN(numeric)?index:String(numeric);
    if(!Number.isNaN(numeric)&&(!Number.isInteger(numeric)||numeric<0||numeric>100000))throw new MacroError('索引宏数组下标须为0到100000的整数',source,node.offset);
    let value:any;try{value=JSON.parse(store[key]??'null');}catch{if(writing)throw new MacroError('索引宏目标不是有效JSON，未修改变量',source,node.offset);put(normalize(store[key]??''));continue;}
    if(writing){if(value===null)value=Number.isNaN(numeric)?Object.create(null):[];if(typeof value!=='object')throw new MacroError('索引宏目标必须为对象或数组',source,node.offset);if(Array.isArray(value)&&Number.isNaN(numeric))throw new MacroError('数组索引宏只接受数字下标',source,node.offset);Object.defineProperty(value,property,{value:args.slice(2).join('::'),writable:true,enumerable:true,configurable:true});store[key]=JSON.stringify(value);}
    else{const found=value!==null&&typeof value==='object'&&Object.hasOwn(value,property)?value[property]:undefined;put(found===undefined||found===null?'':typeof found==='object'?JSON.stringify(found):normalize(String(found)));}continue;
   }
   if(name==='idleduration'){if(environment.idleSince===undefined)diagnostic(name,source,node.offset,'missing');else put(environment.idleSince===null?'just now':humanizeDurationMs(now.getTime()-environment.idleSince));continue;}
   if(name==='roll'){let formula=args[0]??'';if(/^\d+$/.test(formula))formula='1d'+formula;const match=formula.match(/^([1-9]\d*)?d([1-9]\d*)([+-]\d+)?$/i);if(!match)throw new MacroError('roll 骰子公式无效',source,node.offset);const count=Number(match[1]??1),sides=Number(match[2]),modifier=Number(match[3]??0);if(!Number.isSafeInteger(count)||count>10000||!Number.isSafeInteger(sides)||!Number.isSafeInteger(modifier)||!Number.isSafeInteger(count*sides+Math.abs(modifier)))throw new MacroError('roll 超出受控整数或10000颗骰子上限',source,node.offset);let total=modifier;for(let i=0;i<count;i++)total+=1+Math.floor(random()*sides);put(String(total));continue;}
   if(name==='datetimeformat'){if(args.length!==1)throw new MacroError('datetimeformat 需要一个格式参数',source,node.offset);put(formatDateTime(now,args[0]));continue;}
   if(name==='timediff'){if(args.length!==2)throw new MacroError('timeDiff 需要两个时间参数',source,node.offset);const left=parseDateInput(args[0]),right=parseDateInput(args[1]);if(!left||!right)throw new MacroError('timeDiff 时间无效',source,node.offset);put(humanizeDurationMs(left.getTime()-right.getTime(),true));continue;}
   if(name==='reverse'){if(args.length!==1)throw new MacroError('reverse 需要一个文本参数',source,node.offset);put(Array.from(args[0]).reverse().join(''));continue;}
   if(name==='charfirstmessage'){const index=args.length?Number(args[0]):0;if(!Number.isInteger(index)||index<0)throw new MacroError('greeting 下标须为非负整数',source,node.offset);put(environment.greetings?.[index]??(index===0?values.charfirstmessage??'':''));continue;}
   if(['charcreatornotes','mesexamplesraw','charprompt','charinstruction','chardepthprompt'].includes(name)){if(Object.hasOwn(values,name))put(values[name]);else diagnostic(name,source,node.offset,'missing');continue;}
   if(name==='get_message_variable'){
    if(!args[0]?.trim())throw new MacroError('get_message_variable 缺少变量路径',source,node.offset);
    const value=readPath(environment.messageVariables,args[0].trim());
    if(value===undefined){diagnostic(name,source,node.offset,'missing');continue;}
    put(typeof value==='object'?JSON.stringify(value):String(value));continue;
   }
   if(name==='original'){if(h.args.length)throw new MacroError('original 不接受参数',source,node.offset);if(activeOriginal)put(activeOriginal());else diagnostic(name,source,node.offset,'missing');continue;}
   if(Object.hasOwn(values,name)&&!h.args.length){put(values[name]);continue;}
   if(simpleNames.includes(name)){diagnostic(name,source,node.offset,'missing');continue;}
   const varMatch=name.match(/^(set|get|add|inc|dec|has|delete|flush)(global)?var$/),alias=name==='varexists'?'has':name==='globalvarexists'?'has':undefined;
   if(varMatch||alias){
    const operation=alias??varMatch![1],store=varMatch?.[2]||name==='globalvarexists'?global:local,key=(args[0]??'').trim();if(!key)throw new MacroError(`${name} 缺少变量名`,source,node.offset);
    const previous=store[key]??'';
    if(operation==='set')store[key]=args.slice(1).join('::');
    else if(operation==='get')put(normalize(previous));
    else if(operation==='has')put(String(Object.hasOwn(store,key)));
    else if(operation==='delete'||operation==='flush')delete store[key];
    else{const addition=operation==='inc'?'1':operation==='dec'?'-1':args.slice(1).join('::');const value=add(store,key,addition,operation==='add'?addition:Number(addition));if(operation!=='add')put(value);
    }continue;
   }
   if(name==='random'||name==='pick'){
    const list=args.length===1?args[0].split(/(?<!\\),/).map(s=>s.trim().replace(/\\,/g,',')):args;
    if(list.length){const number=name==='random'?random():hash([environment.scope??'',source,input,node.offset,environment.seed&&name!=='pick'?environment.seed:''].join('|'))/4294967296;put(list[Math.floor(number*list.length)]);}continue;
   }
   if(name==='trim'){put(node.body?(h.preserve?args[0]??'':trimScopedContent(args[0]??'')):'\u0000TRIM\u0000');continue;}
   if(name==='space'||name==='newline'){const count=args.length?Number(args[0]):1;if(!Number.isInteger(count)||count<0||count>10000)throw new MacroError(`${name} 数量必须在0到10000之间`,source,node.offset);put((name==='space'?' ':'\n').repeat(count));continue;}
   if(name==='noop'||name==='else')continue;
   if(name==='time'){const offsetMatch=args[0]?.match(/^UTC([+-]\d+)$/),offset=offsetMatch?Number(offsetMatch[1]):undefined;if(offset!==undefined&&(offset<-14||offset>14))throw new MacroError('time UTC偏移必须在-14到+14之间',source,node.offset);put(formatDateTime(now,'LT',offset));}
   else if(name==='isotime')put(formatDateTime(now,'HH:mm'));
   else if(name==='date')put(formatDateTime(now,'LL'));
   else if(name==='isodate')put(formatDateTime(now,'YYYY-MM-DD'));
   else if(name==='weekday')put(formatDateTime(now,'dddd'));
  }
  return output.join('').replace(/\s*\u0000TRIM\u0000\s*/g,'');
 }
 return {local,global,diagnostics,counts,expand(text:string,source='预设',original?:(()=>string)){const previous=activeOriginal;let consumed=false;activeOriginal=original??(Object.hasOwn(values,'original')?()=>{if(consumed)return '';consumed=true;return values.original;}:undefined);try{return render(scopes(parse(text,source),source),source,text);}finally{activeOriginal=previous;}}};
}

export function inspectMacros(text:string):{name:string;count:number;supported:boolean}[]{
 const counts=new Map<string,number>();function visit(nodes:Node[]){for(const node of nodes){if(node.kind==='text')continue;const h=header(node);const short=shorthand(node);if(short){counts.set((short.global?'$':'.')+short.op,(counts.get((short.global?'$':'.')+short.op)??0)+1);visit(node.inner);continue;}if(!h.name.startsWith('/')||h.name==='//')counts.set(h.name,(counts.get(h.name)??0)+1);if(h.name!=='//')visit(node.inner);}}
 visit(parse(text,'宏清单'));return [...counts].map(([name,count])=>({name,count,supported:macroNames.has(name)||/^[.$](get|\+\+|--|\?\?=?|\|\|=?|\+=|-=|==|!=|>=?|<=?|=)$/.test(name)}));
}
