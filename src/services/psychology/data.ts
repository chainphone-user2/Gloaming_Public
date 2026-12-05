import {assertMvuSchema} from './mvu-schema';
export const isInitialization=(title:string)=>/^\s*\[(?:InitVar|InitialVariables)\]/i.test(title);
import JSON5 from 'json5';import {parseDocument} from 'yaml';
import type {Variables,VariableValue} from '../../core/auxiliary';import type {PsychologyConfig} from '../../core/psychology';
import {variableObject,jsonValue,writePath} from '../auxiliary/variables';
export const psychologyLimits={input:2_000_000,block:100_000,operations:128,proposals:128} as const;
export const fingerprint=(text:string)=>{let a=2166136261,b=5381;for(let i=0;i<text.length;i++){a=Math.imul(a^text.charCodeAt(i),16777619);b=Math.imul(b,33)^text.charCodeAt(i);}return (a>>>0).toString(16)+(b>>>0).toString(16)+':'+text.length;};
export function parseStateData(text:string):Variables{
 if(text.length>psychologyLimits.block)throw Error('心理初始化资料超过10万字符');
 let value:unknown;try{value=JSON5.parse(text);}catch{const doc=parseDocument(text,{uniqueKeys:true});if(doc.errors.length||doc.warnings.length)throw Error('初始化JSON/JSON5/YAML格式错误：'+[...doc.errors,...doc.warnings].map(x=>x.message).join('；'));value=doc.toJS({maxAliasCount:0});}
 return variableObject(value);
}
export function dataPath(path:string):string[]{
 if(typeof path!=='string')throw Error('状态路径必须是字符串');
 let keys=path.startsWith('/')?path.slice(1).split('/').map(k=>{if(/~(?![01])/g.test(k))throw Error('无效JSON Pointer转义');return k.replace(/~1/g,'/').replace(/~0/g,'~');}):writePath(path);
 if(keys[0]==='stat_data')keys=keys.slice(1);
 if(!keys.length||keys.some(k=>!k||['__proto__','prototype','constructor'].includes(k)))throw Error('禁止更新状态根或危险路径');return keys;
}
export function atPath(root:unknown,keys:readonly string[]):VariableValue|undefined{let value:any=root;for(const key of keys){if(!value||typeof value!=='object'||!Object.hasOwn(value,key))return undefined;value=value[key];}return value;}
export const isTuple=(value:unknown):value is [VariableValue,string]=>Array.isArray(value)&&value.length===2&&typeof value[1]==='string';
export const actualValue=(value:VariableValue|undefined)=>isTuple(value)?value[0]:value;
export function validateConfig(input:unknown):PsychologyConfig{
 const config=structuredClone(input) as PsychologyConfig;
 if(!config||config.version!==1||typeof config.enabled!=='boolean'||typeof config.ruleVersion!=='string'||!config.ruleVersion.trim()||!Array.isArray(config.rules)||config.rules.length>256||!Array.isArray(config.initialEntryIds)||config.initialEntryIds.some(x=>typeof x!=='string'))throw Error('心理配置身份、版本或规则无效');
 if(config.strictOld!==undefined&&typeof config.strictOld!=='boolean')throw Error('strictOld必须是布尔值');
 if(JSON.stringify(config).length>750_000)throw Error('心理配置超过75万字符');
 if(config.injection!==undefined&&!['automatic','templates'].includes(config.injection))throw Error('心理注入模式无效');
 if(config.schemaConversion){const c=config.schemaConversion;if(c.version!==1||c.reviewed!==true||c.reference!=='mvu-7574d47'||typeof c.sourceFingerprint!=='string'||!c.sourceFingerprint)throw Error('MVU结构转换合同无效');assertMvuSchema(config.initialSchema);if(c.sources!==undefined&&(!Array.isArray(c.sources)||c.sources.some(s=>typeof s.id!=='string'||typeof s.fingerprint!=='string')))throw Error('MVU来源映射无效');}
 config.initial=variableObject(config.initial);if(config.initialSchema!==undefined)config.initialSchema=jsonValue(config.initialSchema);const used=new Set<string>();
 for(const rule of config.rules){const key=JSON.stringify(dataPath(rule.path));if(used.has(key))throw Error('心理规则路径重复：'+rule.path);used.add(key);if(!['number','string','boolean','array','object'].includes(rule.kind)||!['emotion','relationship','cognition','other'].includes(rule.category))throw Error('心理规则类型无效');for(const field of ['min','max','maxDelta'] as const)if(rule[field]!==undefined&&(!Number.isFinite(rule[field])||field==='maxDelta'&&rule[field]!<0))throw Error('心理规则数值无效：'+field);if(rule.min!==undefined&&rule.max!==undefined&&rule.min>rule.max)throw Error('心理规则最小值大于最大值');for(const flag of ['schemaDerived','nullable','tuple','frozen','proposed','allowInsert','allowDelete','requireEvidence'] as const)if(rule[flag]!==undefined&&typeof rule[flag]!=='boolean')throw Error('心理规则开关必须是布尔值');if(rule.enum!==undefined){if(!Array.isArray(rule.enum))throw Error('心理枚举必须是数组');jsonValue(rule.enum);}}
 return config;
}
export function demoPsychologyConfig():PsychologyConfig{return {version:1,enabled:false,ruleVersion:'心理示例-1',initialEntryIds:[],initial:{Elias:{trust:[75,'信任，0至100；单轮最多2，需原文依据'],autonomy_acceptance:[25,'长期接受度，暂时冻结'],family_belief:[90,'长期信念，暂时冻结'],emotional_defense:[80,'长期防御，暂时冻结'],current_emotion:['平静','即时情绪，不自动推导长期成长']}},rules:[{path:'Elias.current_emotion',kind:'string',category:'emotion'},{path:'Elias.trust',kind:'number',category:'relationship',min:0,max:100,maxDelta:2,requireEvidence:true},{path:'Elias.autonomy_acceptance',kind:'number',category:'cognition',min:0,max:100,frozen:true,proposed:true},{path:'Elias.family_belief',kind:'number',category:'cognition',min:0,max:100,frozen:true,proposed:true},{path:'Elias.emotional_defense',kind:'number',category:'cognition',min:0,max:100,frozen:true,proposed:true}]};}

export function emptyPsychologyConfig():PsychologyConfig{return {version:1,enabled:false,ruleVersion:'心理规则-1',initialEntryIds:[],initial:{},rules:[]};}
