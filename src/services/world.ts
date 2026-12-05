import type {WorldEntry,Session} from '../core/models';
export interface WorldMatch {entry:WorldEntry;reason:string;included:boolean}
export function matchWorld(entries:WorldEntry[],session:Session,recent:string|readonly string[],budget=12000):WorldMatch[]{
 let remaining=budget;
 const wonGroups=new Set<string>();
 const recentTurns=typeof recent==='string'?null:recent;
 const defaultWindow=(recentTurns?recentTurns.slice(-6).join('\n'):String(recent)).toLowerCase();
 return entries.filter(e=>session.worldIds?.includes(e.id)&&!e.deletedAt).sort((a,b)=>(b.priority??0)-(a.priority??0)||a.id.localeCompare(b.id)).map(entry=>{
  let reason=entry.enabled?'':'已停用';
  if(!reason&&entry.sessionId&&entry.sessionId!==session.id)reason='属于另一会话';
  if(!reason&&entry.importWarning)reason='导入规则待处理：'+entry.importWarning;
  if(!reason&&entry.mode==='semantic')reason='等待语义检索';
  if(!reason&&(entry.mode??'keyword')==='keyword'){
   const scanWindow=recentTurns&&entry.scanDepth&&entry.scanDepth>0?recentTurns.slice(-entry.scanDepth).join('\n').toLowerCase():defaultWindow;
   const hit=(entry.keywords??[]).find(k=>k.trim()&&scanWindow.includes(k.trim().toLowerCase()));
   if(!hit){
    reason='未命中触发词';
   }else{
    const secList=(entry.secondaryKeywords??[]).map(k=>k.trim()).filter(Boolean);
    if(secList.length){
     const secHits=secList.filter(k=>scanWindow.includes(k.toLowerCase()));
     const logic=entry.selectiveLogic??0;
     if(logic===0)reason=secHits.length>0?`关键词：${hit} + ${secHits[0]}`:'未命中次级触发词';
     else if(logic===1)reason=secHits.length<secList.length?`关键词：${hit}`:'次级排除词全部命中';
     else if(logic===2)reason=secHits.length===0?`关键词：${hit}`:`命中次级排除词：${secHits[0]}`;
     else reason=secHits.length===secList.length?`关键词：${hit}（次级全命中）`:'未命中全部次级触发词';
    }else{
     reason='关键词：'+hit;
    }
   }
  }
  if(!reason)reason='固定加入';
  let included=reason==='固定加入'||reason.startsWith('关键词：');
  if(included&&!entry.content.trim()){included=false;reason='内容为空';}
  if(included&&entry.group?.trim()){
   const g=entry.group.trim();
   if(wonGroups.has(g)){included=false;reason=`同互斥组（${g}）已有更高优先级条目生效`;}
   else wonGroups.add(g);
  }
  if(included&&entry.content.length>remaining){included=false;reason='超过本次资料预算';}
  if(included)remaining-=entry.content.length;
  return {entry,reason,included};
 });
}
export interface ImportedWorld {title:string;content:string;enabled:boolean;mode:WorldEntry['mode'];keywords:string[];secondaryKeywords?:string[];selectiveLogic?:0|1|2|3;scanDepth?:number;group?:string;placement:WorldEntry['placement'];depth?:number;depthRole?:WorldEntry['depthRole'];priority:number;sourceData:unknown;importWarning?:string}
export async function migrateWorldRules(repository:import('../data/repository').Repository){
 const updates:WorldEntry[]=[];for(const record of await repository.list()){if(record.kind!=='worldEntry'||record.deletedAt||record.simpleRulesConfirmed||!record.sourceData)continue;try{const parsed=parseWorld({entries:[record.sourceData]})[0];if(parsed.importWarning!==record.importWarning)updates.push({...record,enabled:parsed.importWarning?false:record.enabled,importWarning:parsed.importWarning,secondaryKeywords:parsed.secondaryKeywords,selectiveLogic:parsed.selectiveLogic,scanDepth:parsed.scanDepth,group:parsed.group,placement:parsed.placement,depth:parsed.depth,depthRole:parsed.depthRole});}catch{}}
 if(updates.length)await repository.putMany(updates);
}
export function parseWorld(raw:unknown):ImportedWorld[]{
 if(!raw||typeof raw!=='object')throw Error('世界书必须为JSON对象。');const data=raw as Record<string,any>;const source=data.entries??data.character_book?.entries;if(!source||typeof source!=='object')throw Error('未找到ST entries或character_book.entries。');
 const entries=Array.isArray(source)?source:Object.values(source);if(entries.length>2000)throw Error('一次最多导入2000条。');
 return entries.map((e:any,i:number)=>{if(!e||typeof e.content!=='string')throw Error('第'+(i+1)+'条缺少文字内容。');const rules={...(e.extensions??{}),...e};for(const [native,extension] of Object.entries({scanDepth:'scan_depth',caseSensitive:'case_sensitive',matchWholeWords:'match_whole_words',excludeRecursion:'exclude_recursion',preventRecursion:'prevent_recursion',delayUntilRecursion:'delay_until_recursion',ignoreBudget:'ignore_budget',matchPersonaDescription:'match_persona_description',matchCharacterDescription:'match_character_description',matchCharacterPersonality:'match_character_personality',matchCharacterDepthPrompt:'match_character_depth_prompt',matchScenario:'match_scenario',matchCreatorNotes:'match_creator_notes',automationId:'automation_id',outletName:'outlet_name',selectiveLogic:'selective_logic'}))if(rules[native]!==undefined)rules[extension]=rules[native];
 const warnings:string[]=[];
 const rawSec=e.keysecondary??e.secondary_keys??rules.keysecondary??[];
 const secKeys=Array.isArray(rawSec)?rawSec.filter((k:unknown):k is string=>typeof k==='string'&&!!k.trim()):[];
 const rawLogic=Number(rules.selective_logic??0);
 const selectiveLogic:0|1|2|3=rawLogic===1||rawLogic===2||rawLogic===3?rawLogic:0;
 if(rules.selective!==false&&secKeys.length&&![0,1,2,3].includes(rawLogic))warnings.push('次级关键词逻辑');
 if(rules.use_regex)warnings.push('正则');
 if(rules.probability!==undefined&&rules.probability!==100&&rules.useProbability!==false)warnings.push('概率触发');
 const group=typeof rules.group==='string'&&rules.group.trim()?rules.group.trim():undefined;
 if(rules.delay||rules.cooldown||rules.sticky)warnings.push('时序规则');
 const rawScanDepth=rules.scan_depth;
 const scanDepth=typeof rawScanDepth==='number'&&Number.isInteger(rawScanDepth)&&rawScanDepth>0&&rawScanDepth<=100?rawScanDepth:undefined;
 if(rawScanDepth!==undefined&&rawScanDepth!==null&&scanDepth===undefined)warnings.push('独立扫描范围');
 if(rules.case_sensitive||rules.match_whole_words)warnings.push('大小写/整词匹配');
 if(rules.delay_until_recursion)warnings.push('递归延后触发');
 if(rules.vectorized)warnings.push('ST向量触发');
 if(rules.ignore_budget)warnings.push('忽略预算');
 if(Object.keys(rules).some(key=>key.startsWith('match_')&&key!=='match_whole_words'&&rules[key]))warnings.push('人物/人设资料扫描');
 if(rules.automation_id||rules.outlet_name||rules.triggers?.length)warnings.push('自动化/输出口/触发类型');
 const position=e.extensions?.position??e.position??0;
 if(![0,1,4,'before_char','after_char','at_depth'].includes(position))warnings.push('特殊插入位置');
 const placement:WorldEntry['placement']=position===4||position==='at_depth'?'depth':position===1||position==='after_char'?'after':'before';
 const rawDepth=e.extensions?.depth??e.depth;
 const depth=placement==='depth'?(typeof rawDepth==='number'&&Number.isFinite(rawDepth)&&rawDepth>=0?Math.floor(rawDepth):4):undefined;
 const rawRole=e.extensions?.role??e.role;
 const depthRole:WorldEntry['depthRole']=placement==='depth'?(rawRole===1||rawRole==='user'?'user':rawRole===2||rawRole==='assistant'?'assistant':'system'):undefined;
 const keys=e.key??e.keys??[];if(!Array.isArray(keys))throw Error('第'+(i+1)+'条触发词必须是数组。');
 return {title:String(e.comment??e.name??('条目'+(i+1))),content:e.content,enabled:!(e.disable??false)&&(e.enabled??true)&&!warnings.length,mode:e.constant?'always':'keyword',keywords:keys.filter((k:unknown)=>typeof k==='string'),...(secKeys.length&&rules.selective!==false?{secondaryKeywords:secKeys,selectiveLogic}:{}),...(scanDepth!==undefined?{scanDepth}:{}),...(group?{group}:{}),placement,...(depth!==undefined?{depth,depthRole}:{}),priority:Number.isFinite(e.order??e.insertion_order)?(e.order??e.insertion_order):0,sourceData:e,importWarning:warnings.length?warnings.join('、'):undefined};});
}
export const worldExamples=[
 {title:'林医生的习惯',content:'林医生惯用左手，紧张时会整理袖口。此习惯不代表他每轮都要重复动作。',category:'setting' as const,mode:'always' as const,keywords:[]},
 {title:'青石桥',content:'青石桥位于旧城南侧，桥下是浅河。桥头有一家营业到深夜的茶馆。',category:'setting' as const,mode:'keyword' as const,keywords:['青石桥','茶馆']},
 {title:'雨夜的约定',content:'此前雨夜，林医生亲口答应陪用户去找失踪的哥哥。约定尚未履行，不能写成已经找到。',category:'memory' as const,mode:'keyword' as const,keywords:['约定','哥哥','雨夜']}
];
