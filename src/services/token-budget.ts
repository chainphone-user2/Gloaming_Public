import {waveToolPayload} from './auxiliary/wave';
import {serializeCompletion} from './completion-templates';
import {defaultCompletionTemplates} from '../core/completion-templates';
import {effectiveOutputLimit,type ChatTurn,type ModelConfig} from './provider';

export function estimateTokens(text:string){
 let wide=0,narrow=0;
 for(const char of text){
  if(char.charCodeAt(0)>255)wide++;
  else narrow++;
 }
 return Math.ceil(wide*0.95+narrow/3.5);
}

export type TokenBreakdownCategory=
 |'preset'
 |'character'
 |'worldStatic'
 |'worldDynamic'
 |'memoryAndSummaries'
 |'history'
 |'psychologyAndScene'
 |'guideAndTail';

export interface TokenBreakdownItem {
 category:TokenBreakdownCategory;
 label:string;
 tokens:number;
 percent:number;
 cacheable:boolean;
}

export interface TokenBreakdown {
 totalEstimatedTokens:number;
 cacheablePrefixTokens:number;
 dynamicTokens:number;
 cacheableRatio:number;
 contextWindow?:number;
 outputReserve?:number;
 items:TokenBreakdownItem[];
 hints:string[];
}

const CATEGORY_ORDER:{category:TokenBreakdownCategory;label:string;cacheable:boolean}[]=[
 {category:'preset',label:'预设指令与模板',cacheable:true},
 {category:'character',label:'人物卡 / 人设 / 开局背景',cacheable:true},
 {category:'worldStatic',label:'静态常驻世界书',cacheable:true},
 {category:'history',label:'保留的近期对话历史',cacheable:true},
 {category:'worldDynamic',label:'动态世界书 / 检索总结 (@Depth 2)',cacheable:false},
 {category:'memoryAndSummaries',label:'记忆召回与剧情总结',cacheable:false},
 {category:'psychologyAndScene',label:'人物心理与场景状态',cacheable:false},
 {category:'guideAndTail',label:'导演指引与尾部控制 (@Depth 0)',cacheable:false},
];

export function buildTokenBreakdown(input:{
 categoryTokens:Partial<Record<TokenBreakdownCategory,number>>;
 cacheablePrefixTokens:number;
 totalEstimatedTokens:number;
 config?:Pick<ModelConfig,'contextTokens'|'maxTokens'|'reasoningEffort'|'apiMode'>;
 extraHints?:string[];
}):TokenBreakdown{
 const total=Math.max(0,Math.round(input.totalEstimatedTokens));
 const cacheablePrefixTokens=Math.min(total,Math.max(0,Math.round(input.cacheablePrefixTokens)));
 const dynamicTokens=Math.max(0,total-cacheablePrefixTokens);
 const cacheableRatio=total>0?Number((cacheablePrefixTokens/total).toFixed(3)):0;

 const rawItems=CATEGORY_ORDER.map(meta=>{
  const tokens=Math.max(0,Math.round(input.categoryTokens[meta.category]??0));
  return {
   category:meta.category,
   label:meta.label,
   tokens,
   percent:total>0?Math.round((tokens/total)*1000)/10:0,
   cacheable:meta.cacheable,
  };
 }).filter(item=>item.tokens>0);

 const hints:string[]=[];
 const effort=input.config?.reasoningEffort;
 if(input.config?.apiMode!=='text'&&(effort==='high'||effort==='xhigh')){
  hints.push(`推理强度当前为 ${effort}：每轮隐式思考消耗可能额外增加 1,000～8,000+ Token；日常对话建议调低至 minimal / low / none。`);
 }
 if(input.extraHints?.length)hints.push(...input.extraHints);
 if(total>=1500&&cacheableRatio<0.5){
  hints.push(`可缓存前缀占比偏低（${Math.round(cacheableRatio*100)}%）：建议精简动态注入或检查顶部是否有频繁变动的模块。`);
 }

 return {
  totalEstimatedTokens:total,
  cacheablePrefixTokens,
  dynamicTokens,
  cacheableRatio,
  ...(input.config?.contextTokens?{contextWindow:input.config.contextTokens}:{}),
  ...(input.config?{outputReserve:effectiveOutputLimit(input.config as ModelConfig)}:{}),
  items:rawItems,
  hints,
 };
}

export function analyzeContextTokens(context:{system:string;turns:ChatTurn[];modelConfig?:ModelConfig}):TokenBreakdown{
 const categoryTokens:Partial<Record<TokenBreakdownCategory,number>>={};
 const add=(category:TokenBreakdownCategory,tokens:number)=>{
  categoryTokens[category]=(categoryTokens[category]??0)+tokens;
 };

 const systemTokens=context.system.trim()?estimateTokens(context.system):0;
 if(systemTokens>0){
  if(/人物：|人物资料：|用户人设：/.test(context.system))add('character',systemTokens);
  else add('preset',systemTokens);
 }

 const turns=context.turns.filter(t=>t.text.trim());
 let lastBreakpointIdx=-1;
 for(let i=0;i<turns.length;i++){
  if(turns[i].cacheBreakpoint)lastBreakpointIdx=i;
 }
 let cacheablePrefixTokens=systemTokens;

 for(let i=0;i<turns.length;i++){
  const turn=turns[i];
  const tokens=estimateTokens(turn.text)+8;
  const text=turn.text;
  let cat:TokenBreakdownCategory='preset';
  if(turn.origin==='preset'){
   if(/^(人物：|用户：|用户人设：|本局初始前提|对话示例)/.test(text))cat='character';
   else if(/^(世界书资料|补充世界书资料)/.test(text))cat='worldStatic';
   else cat='preset';
  }else if(turn.messageId!==undefined||turn.role!=='system'){
   cat='history';
  }else if(text.startsWith('【人物静态心理底档')||text.startsWith('【人物心理状态输出契约')||text.startsWith('【当前场景连续性状态')||text.startsWith('【人物动态心理状态')||text.startsWith('[上一轮瞬时潜台词')){
   cat='psychologyAndScene';
  }else if(text.startsWith('世界书资料（动态触发')||text.startsWith('补充世界书资料（动态触发')){
   cat='worldDynamic';
  }else if(text.startsWith('世界书资料')||text.startsWith('补充世界书资料')){
   cat='worldStatic';
  }else if(/^(已有剧情总结|特别记忆：|历史经历资料|原生记忆资料|检索到的本会话往事|检索来源时间|【人物弧光|【剧情正史)/.test(text)){
   cat='memoryAndSummaries';
  }else if(i===turns.length-1||/^(【续写衔接|【剧情节奏|【已启用导演便签|【本轮导演指引|本局临时调和预设)/.test(text)){
   cat='guideAndTail';
  }else{
   cat='preset';
  }
  add(cat,tokens);
  if(lastBreakpointIdx>=0){
   if(i<=lastBreakpointIdx)cacheablePrefixTokens+=tokens;
  }else if(cat==='preset'||cat==='character'||cat==='worldStatic'){
   cacheablePrefixTokens+=tokens;
  }
 }

 const totalTurnTokens=turns.reduce((sum,t)=>sum+estimateTokens(t.text)+8,0);
 const waveTokens=context.modelConfig?.waveDelivery?estimateTokens(JSON.stringify(waveToolPayload(context.modelConfig.kind)))+8:0;
 const totalEstimatedTokens=systemTokens+totalTurnTokens+waveTokens;

 return buildTokenBreakdown({
  categoryTokens,
  cacheablePrefixTokens,
  totalEstimatedTokens,
  config:context.modelConfig,
 });
}

export function fitTokenBudget(context:{system:string;turns:ChatTurn[]},history:ChatTurn[],config:ModelConfig,protectedIds?:ReadonlySet<string>){
 if(!config.contextTokens)return {context,report:[] as string[]};const reserved=effectiveOutputLimit(config)??2048,limit=config.contextTokens-reserved-256;if(limit<=0)throw Error('上下文预算必须大于最大输出量与256预留Token');
 const turns=[...context.turns],latest=[...history].reverse().find(t=>t.role==='user'),removable=history.slice(0,-1),estimate=()=>config.apiMode==='text'?estimateTokens(serializeCompletion(context.system,turns,config.completionTemplates??defaultCompletionTemplates(),config.completionFrame??{char:'Assistant',user:'User',generationType:'normal'},config.stop).prompt):estimateTokens(context.system)+(config.waveDelivery?estimateTokens(JSON.stringify(waveToolPayload(config.kind)))+8:0)+turns.reduce((sum,turn)=>sum+estimateTokens(turn.text)+8,0);let removed=0;
 for(const turn of removable){if(estimate()<=limit)break;if(turn===latest||turn.messageId&&protectedIds?.has(turn.messageId))continue;const at=turns.findIndex(t=>turn.messageId?t.messageId===turn.messageId:t.role===turn.role&&t.text===turn.text);if(at>=0){turns.splice(at,1);removed++;}}
 const tokens=estimate();if(tokens>limit)throw Error('人物/预设/记忆与最新输入已超过上下文预算，未发送请求；请提高预算或缩短资料');return {context:{...context,turns},report:[`上下文保守估算约${tokens}Token；窗口${config.contextTokens}，预留输出${reserved}+256；额外移除早期历史${removed}楼（非精确厂商计数）`]};
}
