import type {GenerationParameterLayer} from '../core/generation-parameters';
import {newId} from '../core/id';import {buildModularPreset} from '../core/modular-preset';import type {Repository} from '../data/repository';import {importSTPreset,stPayload,validatePreset} from './st-preset';
export interface PromptBlock {id:string;name:string;content:string;enabled:boolean;template?:boolean;role?:'system'|'user'|'assistant';position?:'before'|'after';unsupported?:string;marker?:string;sourceIdentifier?:string;conditionalOverlayId?:string;injectionPosition?:0|1;injectionDepth?:number;injectionOrder?:number;injectionTrigger?:string[];forbidOverrides?:boolean;systemPrompt?:boolean;stData?:Record<string,unknown>}
export interface PromptPreset {version:1;adapters?:import('../core/preset-adapters').PresetAdapters;completionTemplates?:import('../core/completion-templates').CompletionTemplates;generationParameters?:GenerationParameterLayer;modularConfig?:import('../core/modular-preset').ModularPresetConfig;name:string;blocks:PromptBlock[];templateSources?:string[];sourceData?:unknown;warnings?:string[];userName?:string;format?:'st';selectedOrderId?:string}
export interface PresetLibrary {activeId:string;items:{id:string;preset:PromptPreset}[]}
export function createDefaultPreset():PromptPreset {
 return buildModularPreset({stylePackId:'none'},'default');
}
export function completeDynamicBlocks(preset:PromptPreset):PromptPreset {
 const defaults=createDefaultPreset().blocks.filter(block=>block.marker);
 const existing=new Set(preset.blocks.map(block=>block.marker));return {...preset,blocks:[...preset.blocks,...defaults.filter(block=>!existing.has(block.marker))]};
}
export function removePreset(library:PresetLibrary,id:string):PresetLibrary {
 const items=library.items.filter(item=>item.id!==id);
 if(!items.length){const item={id:newId(),preset:createDefaultPreset()};return {activeId:item.id,items:[item]};}
 return {activeId:items.some(item=>item.id===library.activeId)?library.activeId:items[0].id,items};
}
export async function loadLibrary(repository:Repository):Promise<PresetLibrary>{
 const library=await repository.setting<PresetLibrary>('presetLibrary');if(library)return library;
 const legacyPrompt=await repository.setting<PromptPreset>('promptPreset');
 const legacyText=await repository.setting<string>('preset');
 const preset=legacyPrompt??(legacyText?{version:1 as const,name:'默认预设',blocks:[{id:newId(),name:'主提示词',content:legacyText,enabled:true}]}:createDefaultPreset());
 const id=newId();return {activeId:id,items:[{id,preset}]};
}
export async function loadLibraryEditor(repository:Repository){const snapshot=await repository.settingsSnapshot(['presetLibrary','promptPreset','preset']);const legacy=snapshot.values.promptPreset??(snapshot.values.preset?{version:1 as const,name:'默认预设',blocks:[{id:newId(),name:'主提示词',content:snapshot.values.preset,enabled:true}]}:createDefaultPreset());const id=newId();return {library:(snapshot.values.presetLibrary??{activeId:id,items:[{id,preset:legacy}]}) as PresetLibrary,snapshot};}
export async function saveLibrary(repository:Repository,library:PresetLibrary,expected?:Awaited<ReturnType<Repository['settingsSnapshot']>>){
 if(!library.items.length||!library.items.some(item=>item.id===library.activeId))throw Error('预设库必须保留至少一份有效预设。');
 if(library.items.some(item=>!item.preset.name.trim()))throw Error('请填写预设名称。');
 for(const item of library.items)validatePreset(item.preset);
 await repository.settingsBatch({presetLibrary:library},{},expected?.guards,expected?.secretGuards);
}
export function resolvePresetFromLibrary(library:PresetLibrary,actor?:{presetId?:string|null}):{preset:PromptPreset;presetId:string;isCharacterBound:boolean;fallbackMissing:boolean}{
 if(actor?.presetId){
  const bound=library.items.find(item=>item.id===actor.presetId);
  if(bound)return {preset:bound.preset,presetId:bound.id,isCharacterBound:true,fallbackMissing:false};
 }
 const active=library.items.find(item=>item.id===library.activeId)??library.items[0];
 return {preset:active.preset,presetId:active.id,isCharacterBound:false,fallbackMissing:Boolean(actor?.presetId)};
}
export async function loadPreset(repository:Repository):Promise<PromptPreset>{const library=await loadLibrary(repository);return library.items.find(item=>item.id===library.activeId)!.preset;}
export async function loadPresetForCharacter(repository:Repository,actor?:{presetId?:string|null}):Promise<{preset:PromptPreset;presetId:string;isCharacterBound:boolean;fallbackMissing:boolean}>{const library=await loadLibrary(repository);return resolvePresetFromLibrary(library,actor);}
export function presetText(preset:PromptPreset){return preset.blocks.filter(b=>b.enabled&&b.content.trim()).map(b=>b.content).join('\n\n');}
export function parsePreset(raw:unknown,fileName?:string,orderId?:string):PromptPreset {
 if(stPayload(raw))return importSTPreset(raw,fileName,orderId);
 if(!raw||typeof raw!=='object')throw Error('无效的预设文件。');
 const preset=raw as PromptPreset;
 if(preset.version!==1||!Array.isArray(preset.blocks)||typeof preset.name!=='string')throw Error('无效的预设文件：需要本应用或 ST Chat Completion 预设 JSON。');
 validatePreset(preset);
 return {...structuredClone(preset),blocks:preset.blocks.map(block=>({...structuredClone(block),id:newId()}))};
}
