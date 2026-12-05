import type {PsychologyConfig,PsychologyRule} from '../../core/psychology';
import type {VariableValue,Variables} from '../../core/auxiliary';
import {checkStateRules} from './engine';
import {variableObject,jsonValue} from '../auxiliary/variables';
import {parseStateData,validateConfig,fingerprint,isTuple,dataPath} from './data';
import {cleanMvuMetadata,inferMvuSchema,assertMvuSchema,checkMvuStructure,type MvuSchema} from './mvu-schema';
export interface SchemaDiagnostic {path:string;level:'error'|'notice';message:string}
export interface SchemaReview {version:1;sourceFingerprint:string;diagnostics:SchemaDiagnostic[];initial?:Variables;schema?:MvuSchema;generatedRules:PsychologyRule[];conflicts:string[];removedMetadata:number;strictSet:boolean;compatible:boolean}
const obj=(v:unknown):v is Record<string,any>=>!!v&&typeof v==='object'&&!Array.isArray(v);
const ptr=(keys:string[])=>'/'+keys.map(k=>k.replace(/~/g,'~0').replace(/\//g,'~1')).join('/');
export function reviewMvuSchema(text:string,current:PsychologyConfig):SchemaReview {
 const report:SchemaReview={version:1,sourceFingerprint:fingerprint(text),diagnostics:[],generatedRules:[],conflicts:[],removedMetadata:0,strictSet:false,compatible:false};
 const error=(path:string,message:string)=>report.diagnostics.push({path,level:'error',message});
 try{
  const parsed=parseStateData(text),wrapped=Object.hasOwn(parsed,'stat_data'),initial=variableObject(wrapped?parsed.stat_data:parsed),old=wrapped?parsed.schema:undefined;
  if(wrapped)for(const k of Object.keys(parsed))if(!['stat_data','schema'].includes(k))error('/'+k,'未支持的MVU外层字段；不会静默丢弃');
  if(old!==undefined)assertMvuSchema(old);
  let count=0;
  const inspect=(v:any,path:string,depth=0)=>{if(++count>4096||depth>32)throw Error('声明式结构超过节点或深度上限');if(!v||typeof v!=='object')return;
   if(obj(v)&&Object.hasOwn(v,'$schema'))error(path+'/$schema','此固定版MVU不把$schema当状态元数据；标准JSON Schema需另行转换');
   if(obj(v)&&Object.hasOwn(v,'$arrayMeta')){if(v.$arrayMeta!==true||!Object.hasOwn(v,'$meta')||Object.keys(v).some(k=>!['$arrayMeta','$meta'].includes(k)))error(path,'数组元数据载体必须只含$arrayMeta:true及$meta');}
   if(obj(v)&&Object.hasOwn(v,'$meta')){report.removedMetadata++;const meta=v.$meta;if(!obj(meta)){error(path+'/$meta','元数据必须是对象');return;}
    for(const [key,value] of Object.entries(meta)){
     if(!['extensible','recursiveExtensible','required','template','strictTemplate','concatTemplateArray','strictSet'].includes(key))error(path+'/$meta/'+key,'未支持的元数据关键字');
     if(['extensible','recursiveExtensible','strictTemplate','concatTemplateArray','strictSet'].includes(key)&&typeof value!=='boolean')error(path+'/$meta/'+key,'开关必须是布尔值');
     if(key==='required'&&(!Array.isArray(value)||value.some(x=>typeof x!=='string')))error(path+'/$meta/required','required必须是字段名数组');
     if(['strictTemplate','concatTemplateArray','strictSet'].includes(key)&&path!=='')error(path+'/$meta/'+key,'此开关仅在根节点生效');
     if(key==='template'&&!obj(value)&&!Array.isArray(value))error(path+'/$meta/template','原生转换仅接受对象或数组模板');
    }
    if(v.$arrayMeta===true){for(const key of Object.keys(meta))if(!['extensible','template'].includes(key))error(path+'/$meta/'+key,'固定MVU数组载体不会读取此项；请移入对象容器或显式schema');}
    if(Array.isArray(meta.required))for(const key of meta.required)if(typeof key==='string'&&!Object.hasOwn(v,key))error(path+'/$meta/required','required引用不存在的字段：'+key);
    if(meta.template!==undefined)inspect(meta.template,path+'/$meta/template',depth+1);
   }
   if(Array.isArray(v)){if(v.filter(x=>obj(x)&&x.$arrayMeta===true).length>1||v.filter(x=>x==='$__META_EXTENSIBLE__$').length>1)error(path,'重复数组元数据载体或扩展标记需要先整理');for(const [i,x] of v.entries())inspect(x,path+'/'+i,depth+1);}
   else for(const [key,value] of Object.entries(v))if(key!=='$meta')inspect(value,path+'/'+key,depth+1);
  };inspect(initial,'');
  if(old!==undefined)inspect(old,'/schema');
  const rootMeta=(initial as any).$meta??{},schema=inferMvuSchema(initial,old as MvuSchema|undefined);
  if(schema.type!=='object')throw Error('心理状态根必须是对象');
  for(const key of ['strictTemplate','concatTemplateArray','strictSet'] as const){const v=rootMeta[key]??(old as any)?.[key];if(v!==undefined)schema[key]=v;}
  Object.assign(initial,cleanMvuMetadata(initial));assertMvuSchema(schema);report.initial=initial;report.schema=schema;report.strictSet=schema.strictSet===true;
  const add=(value:any,node:MvuSchema,path:string[])=>{if(path.length){let kind:PsychologyRule['kind']=Array.isArray(value)?'array':value&&typeof value==='object'?'object':typeof value==='number'?'number':typeof value==='boolean'?'boolean':'string';const isVwd=!schema.strictSet&&isTuple(value)&&!Array.isArray(value[0]);let semantic=isVwd?value[0]:value;
    if(isVwd)kind=semantic!==null&&typeof semantic==='object'?'object':typeof semantic==='number'?'number':typeof semantic==='boolean'?'boolean':'string';
    if(value===null){report.diagnostics.push({path:ptr(path),level:'notice',message:'null初值使用nullable字符串规则；请在应用前确认具体领域类型'});}
    const rule:PsychologyRule={path:ptr(path),kind,category:'other',schemaDerived:true,tuple:isVwd,allowInsert:!!node.extensible,allowDelete:node.required===false,...value===null?{nullable:true}:{},...isVwd?{description:value[1]}:{}};
    report.generatedRules.push(rule);
    if(isVwd)return;
   }
   if(node.type==='object')for(const [key,child] of Object.entries(node.properties??{}))add(value[key],child,[...path,key]);
  };add(initial,schema,[]);
  if(report.generatedRules.length>256)error('/','转换后的字段规则超过256项；请拆分资料');
  for(const generated of report.generatedRules){const existing=current.rules.find(r=>JSON.stringify(dataPath(r.path))===JSON.stringify(dataPath(generated.path)));
   if(existing&&!existing.schemaDerived){report.conflicts.push(existing.path);report.diagnostics.push({path:generated.path,level:'notice',message:'保留既有领域规则（范围/冻结/候选/依据），不会被自动规则覆盖'});}
  }
  report.diagnostics.push({path:'/',level:'notice',message:'原生模块继续执行类型、冻结、单轮增量及事务整体回滚；不会仿制MVU任意脚本或宽松类型强制转换。模板仅在明确insert新增时应用；set不补默认值。'});
  report.compatible=!report.diagnostics.some(d=>d.level==='error');
  if(report.compatible)checkStateRules(initial,{...current,initial,rules:[...current.rules.filter(r=>!r.schemaDerived),...report.generatedRules.filter(r=>!current.rules.some(existing=>!existing.schemaDerived&&JSON.stringify(dataPath(existing.path))===JSON.stringify(dataPath(r.path))))],initialSchema:jsonValue(schema),schemaConversion:{version:1,reviewed:true,reference:'mvu-7574d47',sourceFingerprint:report.sourceFingerprint}});
 }catch(e){error('/',e instanceof Error?e.message:String(e));report.compatible=false;}
 return report;
}
/** Recompute from reviewed source, never accept an edited review object as authority. */
export function applyMvuSchemaReview(text:string,current:PsychologyConfig,confirm:boolean,sourceId?:string):PsychologyConfig {
 if(!confirm)throw Error('请确认结构转换的兼容提示及冲突');const review=reviewMvuSchema(text,current);if(!review.compatible||!review.initial||!review.schema)throw Error('结构转换未通过：'+review.diagnostics.filter(d=>d.level==='error').map(d=>d.path+' '+d.message).join('；'));
 const manual=current.rules.filter(r=>!r.schemaDerived),seen=new Set(manual.map(r=>JSON.stringify(dataPath(r.path)))),rules=[...manual,...review.generatedRules.filter(r=>!seen.has(JSON.stringify(dataPath(r.path))))];
 const config=validateConfig({...current,initial:review.initial,...sourceId?{initialEntryIds:[sourceId]}:{},initialSchema:jsonValue(review.schema),schemaConversion:{version:1,reviewed:true,reference:'mvu-7574d47',sourceFingerprint:review.sourceFingerprint,...sourceId?{sources:[{id:sourceId,fingerprint:review.sourceFingerprint}]}:{}},rules});checkStateRules(config.initial,config);return config;
}
