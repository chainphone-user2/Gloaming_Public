import {mergeMvuObjects,checkMvuTransition,checkMvuStructure,prepareMvuOperation,reviewedSchema} from './mvu-schema';
import {fingerprint as ruleFingerprint} from './data';
import type {Variables,VariableValue} from '../../core/auxiliary';import type {PsychologyConfig,PsychologyOperation,PsychologyChange,PsychologyState,PsychologyReport} from '../../core/psychology';
import {variableObject,jsonValue} from '../auxiliary/variables';import {dataPath,atPath,isTuple,actualValue,fingerprint,psychologyLimits} from './data';import {parseUpdates} from './parser';
const semantic=(value:VariableValue|undefined,rule:PsychologyConfig['rules'][number])=>(rule.tuple??!['array','object'].includes(rule.kind))&&isTuple(value)?value[0]:value;
export const readValue=(data:Variables,path:string,config:PsychologyConfig)=>{const keys=dataPath(path),rule=config.rules.find(r=>same(dataPath(r.path),keys));return rule?semantic(atPath(data,keys),rule):atPath(data,keys);};
const same=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b),prefix=(a:string[],b:string[])=>a.length<=b.length&&a.every((key,i)=>key===b[i]);
function assign(root:Variables,keys:string[],value:VariableValue|undefined,remove=false,insert=false){let parent:any=root;for(const key of keys.slice(0,-1)){if(!parent||typeof parent!=='object'||!Object.hasOwn(parent,key))throw Error('状态父路径不存在');parent=parent[key];}if(!parent||typeof parent!=='object')throw Error('状态父级不是容器');const key=keys.at(-1)!;
 if(Array.isArray(parent)){const index=key==='-'&&insert?parent.length:Number(key);if(!/^\d+$/.test(key)&&!(key==='-'&&insert)||!Number.isSafeInteger(index)||index<0||index>parent.length||!insert&&index>=parent.length)throw Error('状态数组索引越界');if(remove)parent.splice(index,1);else if(insert)parent.splice(index,0,value);else parent[index]=value;}
 else if(remove){if(!Object.hasOwn(parent,key))throw Error('删除的状态字段不存在');delete parent[key];}else parent[key]=value;
}
export function checkStateRules(data:Variables,config:PsychologyConfig){
 variableObject(data);checkMvuStructure(data,config);
 for(const rule of config.rules){const value=semantic(atPath(data,dataPath(rule.path)),rule);if(value===undefined)continue;if(value===null&&rule.nullable)continue;
  const kind=Array.isArray(value)?'array':value!==null&&typeof value==='object'?'object':typeof value;if(kind!==rule.kind)throw Error('心理字段类型不符：'+rule.path);
  if(typeof value==='number'&&(rule.min!==undefined&&value<rule.min||rule.max!==undefined&&value>rule.max))throw Error('心理字段越界：'+rule.path);
  if(rule.enum&&!rule.enum.some(item=>same(item,value)))throw Error('心理字段不在枚举内：'+rule.path);
 }
}
const ruleTuple=(rule:PsychologyConfig['rules'][number])=>rule.tuple??!['array','object'].includes(rule.kind);
function applyOne(data:Variables,operation:PsychologyOperation,config:PsychologyConfig){const keys=dataPath(operation.path);operation=prepareMvuOperation(data,operation,keys,config);const structural=!!reviewedSchema(config),rules=config.rules.map(rule=>({rule,keys:dataPath(rule.path)})),match=rules.filter(x=>prefix(x.keys,keys)).sort((a,b)=>b.keys.length-a.keys.length)[0];if(!match)throw Error('没有允许该路径的心理规则：'+operation.path);
 const rule=match.rule,raw=atPath(data,keys),tuple=(ruleTuple(match.rule))&&isTuple(raw)&&keys.length===match.keys.length;
 if(!operation.reason.trim())throw Error('心理更新缺少变化理由');
 if(rule.frozen)throw Error('心理字段已冻结：'+rule.path);
 if(keys.length>match.keys.length&&rule.kind!=='object'&&rule.kind!=='array'&&!(keys.length===match.keys.length+1&&keys.at(-1)==='0'&&isTuple(atPath(data,match.keys))))throw Error('禁止修改标量说明或其子路径');
 if(config.strictOld&&operation.hasOld&&!same(semantic(raw,rule),operation.old))throw Error('旧值校验失败');
 if(operation.op==='set'&&raw===undefined&&!(rule.allowInsert||config.schemaConversion&&rule.schemaDerived))throw Error('规则未允许创建新字段');
 if(operation.op==='set')assign(data,tuple?[...keys,'0']:keys,jsonValue(operation.value));
 else if(operation.op==='add'){const old=semantic(raw,rule);if(typeof old!=='number'||typeof operation.value!=='number'||!Number.isFinite(operation.value))throw Error('心理add只支持有限数值增量');assign(data,tuple?[...keys,'0']:keys,jsonValue(old+operation.value));}
 else if(operation.op==='insert'){
  if(!(rule.allowInsert||config.schemaConversion&&rule.schemaDerived))throw Error('规则未允许insert/add结构扩展');const target=raw;
  if(operation.index!==undefined){if(!target||typeof target!=='object'||(ruleTuple(rule)&&isTuple(target)))throw Error('insert目标必须是普通数组/对象');assign(data,[...keys,String(operation.index)],jsonValue(operation.value),false,Array.isArray(target));}
  else if(Array.isArray(target)&&!(ruleTuple(rule)&&isTuple(target)))assign(data,[...keys,String(target.length)],jsonValue(operation.value),false,true);
  else if(structural&&target&&typeof target==='object'&&!Array.isArray(target))assign(data,keys,jsonValue(mergeMvuObjects(target,operation.value)));
  else assign(data,keys,jsonValue(operation.value),false,Array.isArray(atPath(data,keys.slice(0,-1))));
 }else if(operation.op==='remove'){
  if(!(rule.allowDelete||config.schemaConversion&&rule.schemaDerived))throw Error('规则未允许删除');assign(data,operation.index!==undefined?[...keys,String(operation.index)]:keys,undefined,true);
 }else if(operation.op==='move'){
  if(!operation.from)throw Error('move缺少from');const source=dataPath(operation.from),sourceRule=rules.filter(x=>prefix(x.keys,source)).sort((a,b)=>b.keys.length-a.keys.length)[0];if(!(rule.allowInsert||config.schemaConversion&&rule.schemaDerived)||!(sourceRule?.rule.allowDelete||structural&&sourceRule?.rule.schemaDerived)||sourceRule.rule.frozen)throw Error('move需要来源删除和目标插入权限');const value=atPath(data,source);if(value===undefined)throw Error('move来源不存在');if(prefix(source,keys))throw Error('不能move到自身或子路径');assign(data,source,undefined,true);assign(data,keys,jsonValue(value),false,Array.isArray(atPath(data,keys.slice(0,-1))));
 }
 return match;
}
export function evaluateUpdates(input:Variables,metadata:PsychologyState,text:string,config:PsychologyConfig,generationId:string,evidenceContext:string,partial=false,approve=false):{data:Variables;metadata:PsychologyState;report:PsychologyReport}{
 const parsed=parseUpdates(text),changes:PsychologyChange[]=[],original=variableObject(input),state=structuredClone(metadata),diagnostics=[...parsed.diagnostics];let next=structuredClone(original),failed=parsed.diagnostics.some(x=>x!=='更新标签未闭合，本段不执行');const base=structuredClone(original);
 for(const [index,operation] of parsed.operations.entries()){
  let old:VariableValue|undefined;try{old=readValue(next,operation.path,config);
   const trial=structuredClone(next),match=applyOne(trial,operation,config);
   // All affected rules, including frozen descendants of container writes, must pass.
   for(const rule of config.rules){const path=dataPath(rule.path),before=semantic(atPath(base,path),rule),after=semantic(atPath(trial,path),rule);const rawBefore=atPath(base,path),rawAfter=atPath(trial,path);if(ruleTuple(rule)&&isTuple(rawBefore)&&rawAfter!==undefined&&(!isTuple(rawAfter)||rawBefore[1]!==rawAfter[1]))throw Error('禁止模型改写变量说明：'+rule.path);if(before!==undefined&&after===undefined&&!(rule.allowDelete||config.schemaConversion&&rule.schemaDerived))throw Error('规则未允许删除：'+rule.path);if(before===undefined&&after!==undefined&&!(rule.allowInsert||config.schemaConversion&&rule.schemaDerived))throw Error('规则未允许创建：'+rule.path);if(same(before,after))continue;if(rule.frozen)throw Error('更新影响冻结字段：'+rule.path);if(rule.maxDelta!==undefined&&typeof before==='number'&&typeof after==='number'&&Math.abs(after-before)>rule.maxDelta)throw Error('单轮变化超限：'+rule.path);if(rule.requireEvidence&&!same(semantic(atPath(next,path),rule),after)&&(!operation.evidence||!evidenceContext.includes(operation.evidence)))throw Error('缺少可核对的原文依据：'+rule.path);}
   checkMvuTransition(next,trial,config);checkStateRules(trial,config);const value=readValue(trial,operation.path,config),needsProposal=!approve&&config.rules.some(rule=>(rule.proposed??rule.category==='cognition')&&!same(semantic(atPath(next,dataPath(rule.path)),rule),semantic(atPath(trial,dataPath(rule.path)),rule)));
   if(needsProposal){state.proposals.push({id:generationId+':'+index,generationId,operation:structuredClone(operation),...(old!==undefined?{before:old}:{}),reason:operation.reason});changes.push({operation,before:old,after:value,status:'proposed',detail:'长期/推测变化等待人工确认'});}else{next=trial;changes.push({operation,before:old,after:value,status:'accepted',detail:'已通过字段、范围、单轮增量及依据校验'});}
   void match;
  }catch(error){failed=true;changes.push({operation,before:old,status:'rejected',detail:error instanceof Error?error.message:String(error)});}
 }
 if(state.proposals.length>psychologyLimits.proposals||JSON.stringify(state).length>750_000){failed=true;diagnostics.push('心理候选或审计资料达到上限，请处理候选或缩小资料；本批次整体撤销');}
 if(failed){next=original;state.proposals=metadata.proposals;for(const change of changes)if(change.status!=='rejected'){change.status='rejected';change.detail='本批次存在错误，心理变化整体撤销；'+change.detail;}}
 state.ruleVersion=config.ruleVersion;state.ruleFingerprint=ruleFingerprint(JSON.stringify(config));
 const status:PsychologyReport['status']=failed?'rejected':changes.some(x=>x.status==='accepted')?'applied':changes.some(x=>x.status==='proposed')?'proposed':parsed.incomplete?'incomplete':'unchanged';
 return {data:next,metadata:state,report:{version:1,ruleVersion:config.ruleVersion,ruleFingerprint:state.ruleFingerprint,generationId,status,changes,diagnostics,bodyFingerprint:fingerprint(text),partial,variant:0}};
}
