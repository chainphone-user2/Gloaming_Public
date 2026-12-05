import type {Variables,VariableValue,VariableScope} from '../../core/auxiliary';
import {readPath} from './read-path';

const forbidden=new Set(['__proto__','constructor','prototype']);
export function jsonValue(value:unknown):VariableValue {
 let nodes=0;
 function visit(v:unknown,depth:number):VariableValue{
  if(++nodes>100000||depth>64)throw Error('辅助变量超过深度或节点限制');
  if(v===null||typeof v==='string'||typeof v==='boolean')return v;
  if(typeof v==='number'&&Number.isFinite(v))return v;
  if(Array.isArray(v)){if(v.length>100000)throw Error('辅助变量数组超过节点限制');return Array.from(v,x=>visit(x,depth+1));}
  if(v&&typeof v==='object'&&(Object.getPrototypeOf(v)===Object.prototype||Object.getPrototypeOf(v)===null)){
   const out:Variables={};for(const key of Object.keys(v)){if(forbidden.has(key))throw Error('禁止的辅助变量字段：'+key);out[key]=visit((v as Variables)[key],depth+1);}return out;
  }throw Error('辅助变量仅支持有限数值、字符串、布尔、null、对象和数组');
 }
 const result=visit(value,0);if(JSON.stringify(result).length>1000000)throw Error('辅助变量超过100万字符限制');return result;
}
export function variableObject(value:unknown):Variables{const clean=jsonValue(value);if(!clean||Array.isArray(clean)||typeof clean!=='object')throw Error('变量根必须是JSON对象');return clean;}
export function writePath(path:string):string[]{
 if(typeof path!=='string'||!path.trim())throw Error('写入路径不能为空');
 // Deliberately strict subset, shared with the own-property reader.
 const normalized=path.replace(/\[(\d+)\]/g,'.$1').replace(/\["([^"\\]+)"\]|\['([^'\\]+)'\]/g,(_s,a,b)=>{const key=a??b;if(/[.\[\]]/.test(key))throw Error('写入暂不支持含点号或括号的引号字段');return '.'+key;});
 if(/[\[\]]/.test(normalized)||normalized.split('.').some(k=>!k||forbidden.has(k)))throw Error('无效或禁止的变量路径：'+path);
 return normalized.split('.');
}
const protectedKeys=new Set(['stat_data','schema','_schema','initialized_lorebooks','character_arc']);
export function checkProtected(before:Variables,after:Variables){for(const key of protectedKeys)if(JSON.stringify(before[key])!==JSON.stringify(after[key]))throw Error('心理命名空间 '+key+' 由心理模块验证后写入；辅助模板不能直接修改');}
export interface WriteOptions {scope?:VariableScope;results?:'old'|'new';flags?:'nx'|'xx'|'n'}
export interface IncrementOptions extends WriteOptions {inscope?:VariableScope;outscope?:VariableScope;defaults?:number;min?:number;max?:number}
/** Per-request private workspace; preview and send both calculate, neither commits here. */
export function variableRuntime(input:Partial<Record<VariableScope,Variables>>={}){
 const scopes:Record<VariableScope,Variables>={global:{},local:{},message:{},initial:{},cache:{}};
 for(const scope of Object.keys(scopes) as VariableScope[])scopes[scope]=variableObject(input[scope]??{});
 const initial=structuredClone(scopes);let operations=0;
 const writes:{keys:string[];value?:VariableValue;remove:boolean}[]=[];
 function cacheView(base:Variables={...initial.global,...initial.initial,...initial.local,...initial.message,...initial.cache}):Variables{
  const view=structuredClone(base);
  for(const write of writes){let node:any=view;for(let i=0;i<write.keys.length-1;i++){const key=write.keys[i];if(!node[key]||typeof node[key]!=='object')node[key]=/^\d+$/.test(write.keys[i+1])?[]:{};node=node[key];}const key=write.keys.at(-1)!;if(write.remove){if(Array.isArray(node)&&/^\d+$/.test(key))node.splice(+key,1);else delete node[key];}else node[key]=structuredClone(write.value);}
  return view;
 }
 const cache=()=>cacheView();
 function options(raw:WriteOptions|VariableScope={}){const opt=typeof raw==='string'?{scope:raw}:raw;if(!opt||typeof opt!=='object'||Object.keys(opt).some(k=>!['scope','results','flags'].includes(k)))throw Error('未支持的模板写入选项（支持scope/results/flags）');if(opt.scope&&!Object.hasOwn(scopes,opt.scope)||opt.results&&!['old','new'].includes(opt.results)||opt.flags&&!['nx','xx','n'].includes(opt.flags))throw Error('模板写入选项无效');return opt;}
 function mutate(path:string,value:unknown,raw:WriteOptions|VariableScope={},operation:'set'|'delete'='set'){
  if(++operations>1000)throw Error('单次模板变量操作超过1000次');
  const opt=options(raw),scope=opt.scope??'cache',keys=writePath(path),old=readPath(cache(),path);
  if(protectedKeys.has(keys[0]))throw Error('心理命名空间 '+keys[0]+' 由心理模块验证后写入；辅助模板不能直接修改');
  if(opt.flags==='nx'&&old!==undefined||opt.flags==='xx'&&old===undefined)return undefined;
  const next=structuredClone(scopes[scope]);let node:any=next;
  for(let i=0;i<keys.length-1;i++){const key=keys[i];if(Array.isArray(node)&&(!/^\d+$/.test(key)||+key>node.length||+key>100000))throw Error('数组索引越界或稀疏写入');if(!Object.hasOwn(node,key))node[key]=/^\d+$/.test(keys[i+1])?[]:{};if(!node[key]||typeof node[key]!=='object')throw Error('变量路径父级不是容器：'+key);node=node[key];}
  const key=keys.at(-1)!;let result:VariableValue|undefined;
  if(operation==='delete'){if(Array.isArray(node)){if(!/^\d+$/.test(key)||+key>=node.length)throw Error('删除数组索引越界');node.splice(+key,1);}else delete node[key];}
  else {
   result=jsonValue(value);
   if(Array.isArray(node)){if(!/^\d+$/.test(key)||+key>node.length)throw Error('数组索引越界或稀疏写入');node[+key]=result;}
   else node[key]=result;
  }
  const validated=variableObject(next);checkProtected(scopes[scope],validated);scopes[scope]=validated;
  if(scope!=='initial')writes.push({keys,value:result,remove:operation==='delete'});
  return structuredClone(opt.results==='old'?old:result);
 }
 function increment(p:string,v:number,raw:IncrementOptions|VariableScope={},sign=1){
  const opt=typeof raw==='string'?{scope:raw}:raw;
  if(!opt||Object.keys(opt).some(k=>!['scope','inscope','outscope','defaults','min','max','flags','results'].includes(k)))throw Error('未支持的incvar/decvar选项');
  for(const k of ['defaults','min','max'] as const)if(opt[k]!==undefined&&(typeof opt[k]!=='number'||!Number.isFinite(opt[k])))throw Error('增减选项必须是有限数值');
  const from=opt.inscope??opt.scope??'cache',to=opt.outscope??opt.scope??'cache';
  if(!Object.hasOwn(scopes,from)||!Object.hasOwn(scopes,to))throw Error('无效的增减变量作用域');
  options({scope:to,flags:opt.flags,results:opt.results});
  const old=readPath(from==='cache'?cache():scopes[from],p)??opt.defaults??0;
  if(typeof old!=='number'||typeof v!=='number'||!Number.isFinite(v))throw Error('incvar/decvar仅接受有限数值，不隐式修改字符串或数组');
  let next=old+v*sign;if(opt.min!==undefined)next=Math.max(next,opt.min);if(opt.max!==undefined)next=Math.min(next,opt.max);
  const existing=readPath(cache(),p);if(opt.flags==='nx'&&existing!==undefined||opt.flags==='xx'&&existing===undefined)return undefined;
  const result=mutate(p,next,{scope:to,flags:'n',results:'new'});return opt.results==='old'?existing:result;
 }
 function insert(p:string,v:unknown,index?:string|number,o:WriteOptions|VariableScope={}){
  const opt=options(o),scope=opt.scope??'cache',value=structuredClone(readPath(scope==='cache'?cache():scopes[scope],p));
  if(Array.isArray(value)){let at=index===undefined?value.length:Number(index);if(at<0)at=value.length+at;if(!Number.isSafeInteger(at)||at<0||at>value.length)throw Error('插入数组索引越界');value.splice(at,0,jsonValue(v));}
  else if(value&&typeof value==='object'&&index!==undefined){const key=String(index);if(forbidden.has(key))throw Error('禁止的变量字段');if(opt.flags==='nx'&&Object.hasOwn(value,key)||opt.flags==='xx'&&!Object.hasOwn(value,key))return undefined;(value as Variables)[key]=jsonValue(v);}
  else throw Error('insvar仅支持已有数组或对象；不支持字符串插入');
  return mutate(p,value,{...opt,flags:'n'});
 }
 function remove(p:string,index:unknown=undefined,o:WriteOptions|VariableScope={}){
  const opt=options(o);if(index===undefined||index===null)return mutate(p,undefined,opt,'delete');
  if(opt.flags==='nx'||opt.flags==='xx')throw Error('delvar删除子项不支持nx/xx条件；请省略flags或使用n，避免ST引用副作用与事务计划混用');
  const scope=opt.scope??'cache',value=structuredClone(readPath(scope==='cache'?cache():scopes[scope],p));
  if(Array.isArray(value)){const at=value.findIndex(x=>x===index);if(at<0)return undefined;value.splice(at,1);}
  else if(value&&typeof value==='object'){const key=String(index);if(forbidden.has(key))throw Error('禁止的变量字段');delete (value as Variables)[key];}
  else throw Error('delvar带第二参数仅支持数组值删除或对象字段删除');
  return mutate(p,value,opt);
 }
 return {scopes,initial,cache,cacheView,get operations(){return operations;},
  setvar:(p:string,v:unknown,o?:WriteOptions|VariableScope)=>mutate(p,v,o),
  incvar:(p:string,v=1,o?:IncrementOptions|VariableScope)=>increment(p,v,o),
  decvar:(p:string,v=1,o?:IncrementOptions|VariableScope)=>increment(p,v,o,-1),
  delvar:remove,insvar:insert,
 };
}
