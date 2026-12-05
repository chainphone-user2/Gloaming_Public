import type {RecordEntity} from '../core/models';
import type {StringMacroState} from '../core/string-macros';
import {isChainDigestSource,validateLogicalIdentity} from './state-identity';
export function validateStringMacros(value:StringMacroState){
 if(!value||!value.variables||typeof value.variables!=='object'||Array.isArray(value.variables)||Object.values(value.variables).some(v=>typeof v!=='string')||!Array.isArray(value.applied)||value.applied.some(v=>typeof v!=='string')||value.applied.length>128)throw Error('ST字符串宏状态格式无效');
 if(value.sources!==undefined&&(!Array.isArray(value.sources)||value.sources.some(s=>!s||typeof s.id!=='string'||typeof s.text!=='string'||!Number.isSafeInteger(s.variant)||s.variant<0)))throw Error('ST字符串宏来源格式无效');
 value.sources?.forEach(validateLogicalIdentity);
}
export function validateMacroRecord(record:RecordEntity){
 if('presetMacros'in record&&record.presetMacros)validateStringMacros(record.presetMacros);
 if(record.kind==='message'&&record.presetMacroBaseline){validateStringMacros(record.presetMacroBaseline.state);validateLogicalIdentity(record.presetMacroBaseline.anchor);}
 if(record.kind==='message'&&record.presetMacroReply){const r=record.presetMacroReply;if(r.version!==1||typeof r.generationId!=='string')throw Error('ST宏回复快照格式无效');for(const state of [r.before,r.after,r.globalBefore,r.globalAfter])validateStringMacros(state);}
}
export function remapMacroRecord(record:RecordEntity,mapping:ReadonlyMap<string,string>){
 const targets=new Set(mapping.values()),remap=(value:StringMacroState)=>{if(value.sources)value.sources=value.sources.map(s=>isChainDigestSource(s)?s:({...s,id:mapping.get(s.id)??(targets.has(s.id)||s.id.startsWith('missing:')?s.id:'missing:'+s.id)}));};
 if('presetMacros'in record&&record.presetMacros)remap(record.presetMacros);
 if(record.kind==='message'&&record.presetMacroBaseline){remap(record.presetMacroBaseline.state);const anchor=record.presetMacroBaseline.anchor;anchor.id=mapping.get(anchor.id)??(targets.has(anchor.id)?anchor.id:'missing:'+anchor.id);}
 if(record.kind==='message'&&record.presetMacroReply)for(const state of [record.presetMacroReply.before,record.presetMacroReply.after,record.presetMacroReply.globalBefore,record.presetMacroReply.globalAfter])remap(state);
}
