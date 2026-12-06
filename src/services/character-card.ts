import {validatePresetAdapters,type PresetAdapters} from '../core/preset-adapters';
import {importSourceAdapters,writeAdapterExtensions} from './auxiliary/adapters';
import {validateCharacterPresetOverrides,type CharacterPresetOverrides} from '../core/preset-overrides';
import {validateGenerationParameterLayer,type GenerationParameterLayer} from '../core/generation-parameters';
import {validateCoreConfigShape} from './director-arc-validation';
import type {Character} from '../core/models';
export interface CardDraft {importNotes?:string[];cardRole?:'standard'|'bard'|'director';presetId?:string|null;modelProfileId?:string|null;defaultCoreConfig?:import('../psychology-core').CoreConfig;defaultCoreTemplateId?:string|null;adapters?:PresetAdapters;presetOverrides?:CharacterPresetOverrides;generationParameters?:GenerationParameterLayer;name:string;description:string;personality:string;scenario:string;firstMessage:string;exampleDialogue:string;creatorNotes:string;tags:string[];worldBookIds?:string[];auxiliaryWorldBookIds?:string[];personaId?:string|null;avatar?:string;sourceData?:unknown}
export const emptyCard:CardDraft={name:'',description:'',personality:'',scenario:'',firstMessage:'',exampleDialogue:'',creatorNotes:'',tags:[]};
export function cardDraft(c:Character):CardDraft{return {...emptyCard,...c};}
export function parseCard(data:unknown):CardDraft {
 if(!data||typeof data!=='object'||Array.isArray(data))throw Error('不是可识别的人物卡对象。');
 const raw=data as Record<string,unknown>;const nested=raw.data;
 const c=(nested&&typeof nested==='object'&&!Array.isArray(nested)?nested:raw) as Record<string,unknown>;
 if(typeof c.name!=='string'||!c.name.trim())throw Error('人物卡缺少名称，请检查是否误选了聊天或世界书文件。');
 const field=(name:string)=>{const value=c[name];if(value!==undefined&&typeof value!=='string')throw Error(`人物卡字段 ${name} 应为文本。`);return (value as string|undefined)??'';};
 const ext=c.extensions&&typeof c.extensions==='object'&&!Array.isArray(c.extensions)?(c.extensions as Record<string,unknown>):undefined;
 const adapterNotes:string[]=[];let adapters:PresetAdapters|undefined;const nativeAdapters=ext?.narrative_workbench_adapters;if(nativeAdapters!==undefined)adapters=validatePresetAdapters(nativeAdapters);else try{const imported=importSourceAdapters(data);if(imported.config.regex.length)adapters=imported.config;adapterNotes.push(...imported.report);}catch(e){adapterNotes.push('外部辅助配置保留，未自动适配：'+String(e));}
 const override=ext?.narrative_workbench_preset_overrides;
 const generation=ext?.narrative_workbench_generation;
 const rawCardRole=ext?.narrative_workbench_card_role??c.cardRole;
 const cardRole=rawCardRole==='bard'||rawCardRole==='director'||rawCardRole==='standard'?rawCardRole:undefined;
 const rawDefaultCoreConfig=ext?.narrative_workbench_default_core_config;
 const defaultCoreConfig=rawDefaultCoreConfig===undefined?undefined:validateCoreConfigShape(rawDefaultCoreConfig);
 return {
  adapters,
  ...(adapterNotes.length?{importNotes:adapterNotes}:{}),
  ...(cardRole?{cardRole}:{}),
  ...(defaultCoreConfig!==undefined?{defaultCoreConfig}:{}),
  presetOverrides:override===undefined?undefined:validateCharacterPresetOverrides(override),
  generationParameters:generation===undefined?undefined:validateGenerationParameterLayer(generation),
  name:c.name.trim(),
  description:field('description'),
  personality:field('personality'),
  scenario:field('scenario'),
  firstMessage:field('first_mes'),
  exampleDialogue:field('mes_example'),
  creatorNotes:field('creator_notes'),
  tags:Array.isArray(c.tags)?c.tags.filter((t):t is string=>typeof t==='string'):[],
  sourceData:data,
 };
}
function base64Json(text:string):unknown{try{const bytes=Uint8Array.from(atob(text.trim()),c=>c.charCodeAt(0));return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));}catch{throw Error('PNG 人物卡中的文字数据损坏或编码不受支持。');}}
export function parsePngCard(bytes:Uint8Array):CardDraft{
 const signature=[137,80,78,71,13,10,26,10];if(signature.some((v,i)=>bytes[i]!==v))throw Error('文件不是有效的 PNG。');
 const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);let offset=8,candidate:CardDraft|undefined;
 while(offset+12<=bytes.length){const size=view.getUint32(offset);if(size>bytes.length-offset-12)throw Error('PNG 文件不完整。');const type=new TextDecoder().decode(bytes.slice(offset+4,offset+8));
  if(type==='tEXt'){const chunk=bytes.slice(offset+8,offset+8+size),zero=chunk.indexOf(0);if(zero>0){const key=new TextDecoder().decode(chunk.slice(0,zero));if(key==='chara'||key==='ccv3'){const card=parseCard(base64Json(new TextDecoder().decode(chunk.slice(zero+1))));if(key==='ccv3')return card;candidate=card;}}}
  offset+=size+12;if(type==='IEND')break;
 }
 if(!candidate)throw Error('PNG 中没有找到 chara/ccv3 人物卡数据；普通图片不能作为人物卡导入。');return candidate;
}
export async function readCardFile(file:File):Promise<CardDraft>{
 if(file.size>20*1024*1024)throw Error('文件超过 20 MB，请先缩小图片或改用 JSON 人物卡。');
 const bytes=new Uint8Array(await file.arrayBuffer());
 if(bytes[0]===137&&bytes[1]===80){const card=parsePngCard(bytes);const avatar=await new Promise<string>((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result));reader.onerror=()=>reject(Error('图片读取失败。'));reader.readAsDataURL(file);});return {...card,avatar};}
 try{return parseCard(JSON.parse(new TextDecoder().decode(bytes).replace(/^\uFEFF/,'')));}catch(e){if(e instanceof SyntaxError)throw Error('无法解析 JSON，请选择人物卡 JSON 或 PNG 文件。');throw e;}
}
export function exportCard(c:Character):{spec:string;spec_version:string;data:Record<string,unknown>}{const raw=c.sourceData&&typeof c.sourceData==='object'&&!Array.isArray(c.sourceData)?c.sourceData as Record<string,unknown>:{};const data=raw.data&&typeof raw.data==='object'&&!Array.isArray(raw.data)?raw.data as Record<string,unknown>:raw;const extensions={...data.extensions as object};writeAdapterExtensions(extensions,c.adapters);delete (extensions as any).narrative_workbench_generation;delete (extensions as any).narrative_workbench_preset_overrides;delete (extensions as any).narrative_workbench_card_role;delete (extensions as any).narrative_workbench_default_core_config;if(c.cardRole==='bard'||c.cardRole==='director'||c.cardRole==='standard')(extensions as any).narrative_workbench_card_role=c.cardRole;if(c.defaultCoreConfig!==undefined)(extensions as any).narrative_workbench_default_core_config=validateCoreConfigShape(c.defaultCoreConfig);if(c.presetOverrides!==undefined)(extensions as any).narrative_workbench_preset_overrides=validateCharacterPresetOverrides(c.presetOverrides);if(c.generationParameters!==undefined)(extensions as any).narrative_workbench_generation=validateGenerationParameterLayer(c.generationParameters);return {spec:'chara_card_v2',spec_version:'2.0',...raw,data:{...data,extensions,name:c.name,description:c.description,personality:c.personality??'',scenario:c.scenario??'',first_mes:c.firstMessage??'',mes_example:c.exampleDialogue??'',creator_notes:c.creatorNotes??'',tags:c.tags??[]}};}

/** 将外部导入的 JSON/PNG 人物卡文本设定覆盖进现有表单，同时完整保留工作区绑定（世界书/预设/模型/用户设定/默认心理配置与头像回退） */
export function mergeCardFileIntoExistingDraft(existing:CardDraft,loaded:CardDraft):CardDraft{
 return {
  ...existing,
  name:loaded.name,
  description:loaded.description,
  personality:loaded.personality,
  scenario:loaded.scenario,
  firstMessage:loaded.firstMessage,
  exampleDialogue:loaded.exampleDialogue,
  creatorNotes:loaded.creatorNotes,
  tags:[...loaded.tags],
  sourceData:loaded.sourceData,
  importNotes:loaded.importNotes,
  cardRole:loaded.cardRole??existing.cardRole,
  avatar:loaded.avatar??existing.avatar,
  personaId:existing.personaId,
  worldBookIds:existing.worldBookIds,
  auxiliaryWorldBookIds:existing.auxiliaryWorldBookIds,
  presetId:existing.presetId,
  modelProfileId:existing.modelProfileId,
  defaultCoreTemplateId:existing.defaultCoreTemplateId,
  defaultCoreConfig:loaded.defaultCoreConfig??existing.defaultCoreConfig,
  adapters:loaded.adapters??existing.adapters,
  presetOverrides:loaded.presetOverrides??existing.presetOverrides,
  generationParameters:loaded.generationParameters??existing.generationParameters,
 };
}
