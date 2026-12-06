import {validatePresetAdapters} from '../core/preset-adapters';
import {parseModularConfig} from '../core/modular-preset';
import {importSourceAdapters,writeAdapterExtensions} from './auxiliary/adapters';
import {validateCompletionTemplates} from '../core/completion-templates';
import {validateGenerationParameterLayer} from '../core/generation-parameters';
import {inspectSTGenerationParameters,writeSTGenerationParameters} from './preset-parameters';
import {newId} from '../core/id';
import type {PromptBlock,PromptPreset} from './preset';
import type {ChatTurn} from './provider';

type JsonObject=Record<string,any>;
const object=(value:unknown):value is JsonObject=>!!value&&typeof value==='object'&&!Array.isArray(value);
export const stMarkers=['charDescription','charPersonality','scenario','dialogueExamples','chatHistory','personaDescription','worldInfoBefore','worldInfoAfter'];
export const generationTypes=['normal','continue','impersonate','swipe','regenerate','quiet'];
export function stPayload(raw:unknown):JsonObject|undefined {
 if(!object(raw))return;
 const data=object(raw.data)&&Array.isArray(raw.data.prompts)?raw.data:raw;
 return Array.isArray(data.prompts)?data:undefined;
}
export function stOrderChoices(raw:unknown):{id:string;label:string}[]{
 const data=stPayload(raw);if(!data)return [];
 const orders=data.prompt_order;if(!Array.isArray(orders)||!orders.length||orders[0]?.identifier!==undefined)return [];
 return orders.map((group:unknown)=>{if(!object(group)||!['number','string'].includes(typeof group.character_id)||!Array.isArray(group.order))throw Error('ST prompt_order 分组格式错误。');return {id:String(group.character_id),label:String(group.character_id)==='100001'?'全局顺序（100001）':`角色顺序 ${group.character_id}`};});
}
function builtin(identifier:string):JsonObject|undefined {
 if(stMarkers.includes(identifier))return {identifier,name:identifier,marker:true,system_prompt:true};
 const texts:Record<string,string>={main:"Write {{char}}'s next reply in a fictional chat between {{charIfNotGroup}} and {{user}}.",nsfw:'',jailbreak:'',enhanceDefinitions:"If you have more knowledge of {{char}}, add to the character's lore and personality to enhance them but keep the Character Sheet's definitions absolute."};
 if(Object.hasOwn(texts,identifier))return {identifier,name:identifier,role:'system',system_prompt:true,content:texts[identifier]};
}
export function validateBlock(block:PromptBlock){
 if(!block||typeof block.id!=='string'||typeof block.name!=='string'||typeof block.content!=='string'||typeof block.enabled!=='boolean')throw Error('预设段落格式错误。');
 if(block.role!==undefined&&!['system','user','assistant'].includes(block.role))throw Error('未知 API 角色。');
 if(block.position!==undefined&&!['before','after'].includes(block.position))throw Error('未知放置区域。');
 if(block.injectionPosition!==undefined&&![0,1].includes(block.injectionPosition))throw Error('未知插入方式。');
 if(block.injectionDepth!==undefined&&(!Number.isSafeInteger(block.injectionDepth)||block.injectionDepth<0))throw Error('深度必须为非负整数。');
 if(block.injectionOrder!==undefined&&(!Number.isSafeInteger(block.injectionOrder)||block.injectionOrder<0))throw Error('插入顺序必须为非负整数。');
 if(block.injectionTrigger!==undefined&&(!Array.isArray(block.injectionTrigger)||block.injectionTrigger.some(x=>typeof x!=='string'||!x.trim())))throw Error('生成类型必须为非空字符串列表。');
 for(const key of ['forbidOverrides','systemPrompt'] as const)if(block[key]!==undefined&&typeof block[key]!=='boolean')throw Error('覆盖或内置标记必须为布尔值。');
 if(block.sourceIdentifier!==undefined&&(typeof block.sourceIdentifier!=='string'||!block.sourceIdentifier.trim()))throw Error('ST 标识不能为空。');
 if(block.conditionalOverlayId!==undefined&&(typeof block.conditionalOverlayId!=='string'||!block.conditionalOverlayId.trim()))throw Error('条件覆层标识不能为空。');
 if(block.marker!==undefined&&typeof block.marker!=='string')throw Error('动态入口必须为字符串。');
 if(block.template!==undefined&&typeof block.template!=='boolean')throw Error('历史模板执行标记必须为布尔值。');
 if(block.marker&&block.template)throw Error('动态入口请在资料模板来源中选择，不能执行入口原文。');
}
export function validatePreset(preset:PromptPreset){
 if(preset.adapters!==undefined)validatePresetAdapters(preset.adapters);
 if(preset.completionTemplates!==undefined)validateCompletionTemplates(preset.completionTemplates);
 if(preset.generationParameters!==undefined)validateGenerationParameterLayer(preset.generationParameters);
 if(preset.version!==1||!preset.name?.trim()||!Array.isArray(preset.blocks))throw Error('无效的预设名称或结构。');
 const identifiers=new Set<string>();
 const ids=new Set<string>();for(const block of preset.blocks){validateBlock(block);if(ids.has(block.id))throw Error('段落 ID 重复。');ids.add(block.id);const identifier=block.marker||block.sourceIdentifier||block.id;if(identifiers.has(identifier))throw Error('ST identifier 重复。');identifiers.add(identifier);}
 if(preset.blocks.filter(block=>block.marker==='chatHistory').length>1)throw Error('聊天历史入口不能重复。');
 if(preset.templateSources!==undefined&&(!Array.isArray(preset.templateSources)||preset.templateSources.length>2000||preset.templateSources.some(source=>typeof source!=='string'||!/^(?:world:[^\r\n]+|slot:(charDescription|charPersonality|scenario|personaDescription|dialogueExamples))$/.test(source))||new Set(preset.templateSources).size!==preset.templateSources.length))throw Error('资料模板来源格式无效或重复，聊天历史不能作为模板。');
}
export function importSTPreset(raw:unknown,fileName?:string,orderId?:string):PromptPreset {
 const data=stPayload(raw);if(!data)throw Error('无效的 ST 预设。');
 const prompts=new Map<string,JsonObject>();
 for(const prompt of data.prompts){if(!object(prompt)||typeof prompt.identifier!=='string'||!prompt.identifier.trim()||prompts.has(prompt.identifier))throw Error('ST 预设存在无效或重复 identifier。');if(prompt.content!==undefined&&typeof prompt.content!=='string')throw Error(`段落 ${prompt.identifier} 的 content 必须为文本。`);prompts.set(prompt.identifier,prompt);}
 const choices=stOrderChoices(raw);if(new Set(choices.map(c=>c.id)).size!==choices.length)throw Error('ST 顺序分组 ID 重复。');
 const selected=orderId??choices.find(c=>c.id==='100001')?.id??(choices.length===1?choices[0].id:undefined);
 if(choices.length&&!selected)throw Error('文件包含多个角色的提示顺序，请选择一组导入。');
 if(orderId&&!choices.some(c=>c.id===orderId))throw Error('所选顺序分组不存在。');
 let order:unknown=data.prompt_order;
 if(choices.length)order=data.prompt_order.find((group:JsonObject)=>String(group.character_id)===selected).order;
 if(order!==undefined&&order!==null&&!Array.isArray(order))throw Error('ST prompt_order 格式错误。');
 const warnings=['已支持名称、变量、条件、随机和注释等宏；未支持的宏会在编译说明中列出。生成参数默认不应用，可在参数层单独启用；其它顶层配置保留，不修改地址、Key或模型连接。'];
 if(order===undefined||order===null)warnings.push('文件没有启用顺序，按段落定义顺序全部启用；这是独立导入策略，不能恢复 ST 当前安装中的原有开关。');
 const seen=new Set<string>();
 const entries:(JsonObject)[]=Array.isArray(order)?order: data.prompts.map((p:JsonObject)=>({identifier:p.identifier,enabled:true}));
 for(const entry of entries){
  if(!object(entry)||typeof entry.identifier!=='string'||typeof entry.enabled!=='boolean'||seen.has(entry.identifier))throw Error('ST 顺序条目无效、重复或缺少 enabled。');
  seen.add(entry.identifier);
  if(!prompts.has(entry.identifier)){const fallback=builtin(entry.identifier);if(!fallback)throw Error('提示顺序引用了文件中不存在的段落：'+entry.identifier);prompts.set(entry.identifier,fallback);warnings.push(`${entry.identifier}：文件未包含定义，补入 ST 内置默认定义；原安装中修改过的内置文本无法恢复。`);}
 }
 const all=[...entries,...[...prompts.keys()].filter(id=>!seen.has(id)).map(identifier=>({identifier,enabled:false}))];
 const blocks=all.map(entry=>{
  const p=prompts.get(entry.identifier)!;
  const reasons:string[]=[];
  if(!['system','user','assistant'].includes(p.role??'system'))reasons.push('未知 API 角色');
  if(p.injection_position!==undefined&&![0,1].includes(p.injection_position))reasons.push('未知插入方式');
  if(p.marker&&!stMarkers.includes(p.identifier))warnings.push(`${p.name??p.identifier}：外部动态入口尚无数据提供方，保留入口与开关，暂不产生内容。`);
  const block:PromptBlock={id:newId(),sourceIdentifier:p.identifier,name:p.name??p.identifier,content:p.content??'',marker:p.marker?p.identifier:undefined,role:['system','user','assistant'].includes(p.role)?p.role:'system',enabled:entry.enabled,position:'before',injectionPosition:[0,1].includes(p.injection_position)?p.injection_position:0,injectionDepth:p.injection_depth??4,injectionOrder:p.injection_order??100,injectionTrigger:p.injection_trigger??[],forbidOverrides:p.forbid_overrides??false,systemPrompt:p.system_prompt??false,stData:structuredClone(p),unsupported:reasons.join('；')||undefined};
  if(p.extensions?.narrative_workbench_template!==undefined){const own=p.extensions.narrative_workbench_template;if(!object(own)||own.version!==1||typeof own.enabled!=='boolean')throw Error('历史模板来源配置无效');block.template=own.enabled;}
  if(typeof p.extensions?.narrative_workbench_conditional_overlay==='string'&&p.extensions.narrative_workbench_conditional_overlay.trim()){block.conditionalOverlayId=p.extensions.narrative_workbench_conditional_overlay.trim();}
  validateBlock(block);if(block.unsupported)warnings.push(`${block.name}：${block.unsupported}；开关保留，但不会发送此段。`);return block;
 });
 const preset:PromptPreset={version:1,format:'st',name:typeof data.name==='string'&&data.name.trim()?data.name:fileName?.replace(/\.json$/i,'')||'导入的 ST 预设',blocks,sourceData:structuredClone(raw),selectedOrderId:selected,warnings};
 if(data.extensions?.narrative_workbench_template!==undefined){const own=data.extensions.narrative_workbench_template;if(!object(own)||own.version!==1||!Array.isArray(own.sources))throw Error('本程序资料模板来源配置无效');preset.templateSources=structuredClone(own.sources);}
 if(data.extensions?.narrative_workbench_modular!==undefined){const modular=parseModularConfig(data.extensions.narrative_workbench_modular);if(modular)preset.modularConfig=modular;}
 if(data.extensions?.narrative_workbench_completion!==undefined)preset.completionTemplates=validateCompletionTemplates(data.extensions.narrative_workbench_completion);
 if(data.extensions?.narrative_workbench_adapters!==undefined)preset.adapters=validatePresetAdapters(data.extensions.narrative_workbench_adapters);else try{const imported=importSourceAdapters(raw);if(imported.config.regex.length)preset.adapters=imported.config;warnings.push(...imported.report);}catch(e){warnings.push('外部辅助配置保留，未自动适配：'+String(e));}
 const generation=inspectSTGenerationParameters(data);preset.generationParameters=generation.layer;warnings.push(...generation.report);
 validatePreset(preset);return preset;
}
/** Rebuild editable ST fields from current blocks; original data is never replayed as executable state. */
export function exportSTPreset(preset:PromptPreset):JsonObject {
 validatePreset(preset);
 const source=object(preset.sourceData)?structuredClone(preset.sourceData):{};
 const wrapped=object(source.data)&&Array.isArray(source.data.prompts);
 const data=wrapped?source.data:source;
 const identifiers=new Set<string>();
 const stBuiltinSystemIds=new Set(['main','nsfw','jailbreak','enhanceDefinitions']);
 const prompts=preset.blocks.map(block=>{
  const identifier=block.marker||block.sourceIdentifier||block.id;if(identifiers.has(identifier))throw Error('ST identifier 重复，请先修改段落标识。');identifiers.add(identifier);
  // SillyTavern's openai.js filters custom relative prompts with `false === prompt.system_prompt`.
  // Only built-in identifiers (`main`, `nsfw`, `jailbreak`, `enhanceDefinitions`) and markers may set `system_prompt: true`.
  const isSystemPrompt=block.marker?true:(stBuiltinSystemIds.has(identifier)?(block.systemPrompt??true):false);
  const prompt:JsonObject={...block.stData,identifier,name:block.name,role:block.role??'system',content:block.content,marker:!!block.marker,system_prompt:isSystemPrompt,injection_position:block.injectionPosition??(block.position==='after'?1:0),injection_depth:block.injectionPosition===undefined&&block.position==='after'?0:block.injectionDepth??4,injection_order:block.injectionOrder??100,injection_trigger:block.injectionTrigger??[],forbid_overrides:block.forbidOverrides??false};
  const ownExtensions={...prompt.extensions};delete ownExtensions.narrative_workbench_template;delete ownExtensions.narrative_workbench_conditional_overlay;
  if(block.template!==undefined)ownExtensions.narrative_workbench_template={version:1,enabled:block.template};
  if(block.conditionalOverlayId?.trim())ownExtensions.narrative_workbench_conditional_overlay=block.conditionalOverlayId.trim();
  if(object(prompt.extensions)||block.template!==undefined||block.conditionalOverlayId!==undefined)prompt.extensions=ownExtensions;
  return prompt;
 });
 const choices=stOrderChoices(source);
 const selectedId=preset.selectedOrderId??choices.find(c=>c.id==='100001')?.id??choices[0]?.id;
 const originalOrder=choices.length?data.prompt_order.find((group:JsonObject)=>String(group.character_id)===selectedId)?.order:data.prompt_order;
 const order=prompts.map((prompt,index)=>({...Array.isArray(originalOrder)?originalOrder.find((entry:JsonObject)=>entry.identifier===(preset.blocks[index].stData?.identifier??prompt.identifier)):undefined,identifier:prompt.identifier,enabled:preset.blocks[index].enabled}));
 const renamed=new Map(preset.blocks.map((block,index)=>[block.stData?.identifier??prompts[index].identifier,prompts[index].identifier]));
 if(choices.length){
  for(const group of data.prompt_order){if(String(group.character_id)===selectedId)continue;
   group.order=group.order.map((entry:JsonObject)=>({...entry,identifier:renamed.get(entry.identifier)??entry.identifier}));
   for(const entry of group.order){if(prompts.some(p=>p.identifier===entry.identifier))continue;const original=data.prompts.find((p:JsonObject)=>p.identifier===entry.identifier);if(original)prompts.push(original);}
  }
 }

 if(choices.length){const id=preset.selectedOrderId??choices.find(c=>c.id==='100001')?.id??choices[0].id;data.prompt_order=data.prompt_order.map((group:JsonObject)=>String(group.character_id)===id?{...group,order}:group);}
 else data.prompt_order=wrapped?order:[{character_id:100001,order}];
 data.extensions={...data.extensions};writeAdapterExtensions(data.extensions,preset.adapters);delete data.extensions.narrative_workbench_completion;if(preset.completionTemplates)data.extensions.narrative_workbench_completion=structuredClone(preset.completionTemplates);
 data.prompts=prompts;data.name=preset.name;writeSTGenerationParameters(data,preset.generationParameters);
 const ownExtensions={...data.extensions};delete ownExtensions.narrative_workbench_template;delete ownExtensions.narrative_workbench_modular;
 if(preset.templateSources!==undefined)ownExtensions.narrative_workbench_template={version:1,sources:preset.templateSources};
 if(preset.modularConfig!==undefined)ownExtensions.narrative_workbench_modular=structuredClone(preset.modularConfig);
 if(object(data.extensions)||preset.templateSources!==undefined||preset.modularConfig!==undefined)data.extensions=ownExtensions;
 return source;
}

export interface PresetInputs {
 completionMode?:boolean;
 slots:Readonly<Record<string,readonly ChatTurn[]>>;
 expand?:(text:string,source?:string,templateSource?:string)=>string;
 generationType?:string;
 overrides?:Readonly<Record<string,string>>;
}
export interface PresetExpansion {text:string;source?:string;templateSource?:string}
export function compileSTPreset(preset:PromptPreset,input:PresetInputs):{turns:ChatTurn[];report:string[]} {
 const plan=compileSTPresetPlan(preset,input);let step=plan.next();while(!step.done){const r=step.value;step=plan.next(input.expand?input.expand(r.text,r.source,r.templateSource):r.text);}return step.value;
}
/** Canonical order/depth assembly. Drivers differ only in awaiting each render. */
export function* compileSTPresetPlan(preset:PromptPreset,input:PresetInputs):Generator<PresetExpansion,{turns:ChatTurn[];report:string[]},string> {
 const report:string[]=[],relative:ChatTurn[]=[],depths:{block:PromptBlock;messages:ChatTurn[]}[]=[];
 const seen=new Set<string>();let historyStart=-1,historyLength=0;
 for(const block of preset.blocks){
  if(!block.enabled)continue;
  if(block.unsupported){report.push(`${block.name}：${block.unsupported}，未发送`);continue;}
  if(block.injectionTrigger?.length&&!block.injectionTrigger.includes(input.generationType??'normal'))continue;
  let messages:ChatTurn[];
  if(block.marker){
   if(seen.has(block.marker)){report.push(`${block.name}：重复动态入口，未再次插入`);continue;}seen.add(block.marker);
   const slot=Object.hasOwn(input.slots,block.marker)?input.slots[block.marker]:undefined;if(!slot){report.push(`${block.name}：动态入口 ${block.marker} 尚未提供内容`);continue;}
   if(block.marker==='chatHistory'&&block.injectionPosition!==1){historyStart=relative.length;historyLength=slot.filter(m=>m.text.trim()).length;}
   messages=[];for(const [index,message] of slot.entries()){messages.push(block.marker==='chatHistory'?{...message}:{...message,role:block.role??message.role,...(input.completionMode?{completionParts:[{slot:block.marker,text:''}]}:{}),text:yield {text:message.text,source:(block.sourceIdentifier??block.id)+':'+index,templateSource:message.presetBlock?.startsWith('world:')?message.presetBlock:'slot:'+block.marker}});if(input.completionMode&&block.marker!=='chatHistory'){const current=messages.at(-1)!;current.completionParts=[{slot:block.marker,text:current.text}];}}
  }else{const text=!block.forbidOverrides&&input.overrides&&Object.hasOwn(input.overrides,block.sourceIdentifier??block.id)?input.overrides[block.sourceIdentifier??block.id]:block.content;messages=[{role:block.role??'system',text:yield {text,source:block.sourceIdentifier??block.id,templateSource:'block:'+(block.sourceIdentifier??block.id)},origin:'preset',presetBlock:block.sourceIdentifier??block.id,...(input.completionMode&&(block.role??'system')==='system'?{completionParts:[{slot:'system',text:''}]}:{})}];if(messages[0].completionParts)messages[0].completionParts[0].text=messages[0].text;}
  messages=messages.filter(message=>message.text.trim());
  if(block.injectionPosition===1)depths.push({block,messages});else relative.push(...messages);
 }
 // Insert relative to original history messages, not already inserted prompts or full Q/A pairs.
 const anchor=historyStart<0?relative.length:historyStart+historyLength;
 const groups=new Map<number,typeof depths>();for(const item of depths){const depth=item.block.injectionDepth??4;if(depth>historyLength)report.push(`${item.block.name}：深度超出当前历史，插入历史起点`);groups.set(depth,[...(groups.get(depth)??[]),item]);}
 // ST reverses per-depth order groups and role groups before sending chronological history.
 let inserted=0;
 for(const depth of [...groups.keys()].sort((a,b)=>b-a)){
  const items=groups.get(depth)!;const result:ChatTurn[]=[];
  for(const order of [...new Set(items.map(item=>item.block.injectionOrder??100))].sort((a,b)=>a-b))for(const role of ['assistant','user','system'] as const){
   const messages=items.filter(item=>(item.block.injectionOrder??100)===order).flatMap(item=>item.messages).filter(m=>m.role===role);if(messages.length)result.push({role,text:messages.map(m=>m.text).join('\n'),origin:'preset',presetBlock:messages.map(m=>m.presetBlock).filter(Boolean).join(','),...(input.completionMode?{completionParts:messages.flatMap(m=>m.completionParts??[{text:m.text}])}:{})});
  }
  relative.splice(anchor-Math.min(depth,historyLength)+inserted,0,...result);inserted+=result.length;
 }
 return {turns:relative,report};
}
