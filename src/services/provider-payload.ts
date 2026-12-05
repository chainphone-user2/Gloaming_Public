import {waveToolPayload} from './auxiliary/wave';
import {serializeCompletion} from './completion-templates';
import {defaultCompletionTemplates} from '../core/completion-templates';
import {resolveGenerationParameters} from './generation-parameters';
import type {ChatTurn,ModelConfig} from './provider';
export function rejectsGeminiPrefill(model:string){return /gemini-3\.[67]-flash|gemini-3\.5-flash-lite/.test(model);}
export function geminiAdaptations(turns:ChatTurn[],model:string){return rejectsGeminiPrefill(model)&&turns.filter(turn=>turn.text.trim()).at(-1)?.role==='assistant'?['ST 兼容：末尾 assistant 以 user 发送，文字和位置保留']:[];}
export function geminiContext(system:string,turns:ChatTurn[],model=''){
 const pending=turns.filter(turn=>turn.text.trim()).map(turn=>({...turn})),instructions=system.trim()?[system]:[];
 while(pending[0]?.role==='system')instructions.push(pending.shift()!.text);
 const contents:{role:'user'|'model';parts:{text:string}[]}[]=[];
 for(const [index,turn] of pending.entries()){
  const role=turn.role==='assistant'&&!(rejectsGeminiPrefill(model)&&index===pending.length-1)?'model':'user';
  const last=contents.at(-1);if(last?.role===role)last.parts.push({text:turn.text});else contents.push({role,parts:[{text:turn.text}]});
 }
 return {instruction:instructions.join('\n\n'),contents};
}
function usesGeminiThinkingLevel(model:string){return /gemini-(?:[3-9]|\d{2,})(?:\.|-|$)/i.test(model);}
function isGemini4Plus(model:string){return /gemini-(?:[4-9]|\d{2,})(?:\.|-|$)/i.test(model);}
function geminiThinkingConfig(model:string,effort:NonNullable<ModelConfig['reasoningEffort']>){
 if(usesGeminiThinkingLevel(model)){
  if(isGemini4Plus(model)){
   const levels:Record<NonNullable<ModelConfig['reasoningEffort']>,'LOW'|'MEDIUM'|'HIGH'|'XHIGH'>={none:'LOW',minimal:'LOW',low:'LOW',medium:'MEDIUM',high:'HIGH',xhigh:'XHIGH'};
   return {thinkingLevel:levels[effort]??'MEDIUM'};
  }
  const levels:Record<NonNullable<ModelConfig['reasoningEffort']>,'MINIMAL'|'LOW'|'MEDIUM'|'HIGH'|'XHIGH'>={none:'MINIMAL',minimal:'MINIMAL',low:'LOW',medium:'MEDIUM',high:'HIGH',xhigh:'XHIGH'};
  return {thinkingLevel:levels[effort]??'MEDIUM'};
 }
 const thinkingBudgets:Record<string,number>={none:0,minimal:128,low:1024,medium:4096,high:8192,xhigh:24576};
 return {thinkingBudget:thinkingBudgets[effort]??0};
}
export function describeThinkingConfig(config:Pick<ModelConfig,'kind'|'model'|'reasoningEffort'|'apiMode'>):string|undefined{
 if(!config.reasoningEffort||config.apiMode==='text')return undefined;
 if(config.kind==='gemini'){
  const tc=geminiThinkingConfig(config.model,config.reasoningEffort);
  return 'thinkingLevel'in tc?`Gemini thinkingLevel=${tc.thinkingLevel}（由 ${config.reasoningEffort} 映射）`:`Gemini thinkingBudget=${tc.thinkingBudget}（由 ${config.reasoningEffort} 映射）`;
 }
 return `OpenAI reasoning_effort=${config.reasoningEffort}`;
}
export function supportsExplicitCacheControl(config:Pick<ModelConfig,'kind'|'baseUrl'|'model'|'apiMode'>):boolean{
 if(config.kind!=='openai'||config.apiMode==='text')return false;
 const base=config.baseUrl??'',model=config.model??'';
 if(/openrouter\.ai/i.test(base)&&/(claude|gemini)/i.test(model))return true;
 if(/anthropic/i.test(base))return true;
 if(/claude/i.test(model))return true;
 return false;
}
function formatOpenAIMessage(role:ChatTurn['role'],text:string,withCacheControl:boolean){
 if(!withCacheControl)return {role,content:text};
 return {role,content:[{type:'text' as const,text,cache_control:{type:'ephemeral' as const}}]};
}
export function providerPayload(config:ModelConfig,system:string,turns:ChatTurn[],streaming:boolean,outputLimit?:number){
 if(config.waveDelivery&&config.apiMode==='text')throw Error('正文工具通道不能用于文本补全接口');const parameters=resolveGenerationParameters(config,config.kind).effective;
 if(config.apiMode==='text'){if(config.kind!=='openai')throw Error('文本补全仅支持OpenAI兼容服务');const text=serializeCompletion(system,turns,config.completionTemplates??defaultCompletionTemplates(),config.completionFrame??{char:'Assistant',user:'User',generationType:'normal'},parameters.stop);return {model:config.model,prompt:text.prompt,stream:streaming,temperature:parameters.temperature,top_p:parameters.topP,max_tokens:outputLimit,...(parameters.seed===undefined?{}:{seed:parameters.seed}),...(parameters.presencePenalty===undefined?{}:{presence_penalty:parameters.presencePenalty}),...(parameters.frequencyPenalty===undefined?{}:{frequency_penalty:parameters.frequencyPenalty}),...(text.stop.length?{stop:text.stop}:{})};}
 if(config.kind==='gemini'){
  const context=geminiContext(system,turns,config.model);
  if(!context.contents.length)throw Error('预设没有输出聊天内容，请在预设中启用“聊天历史”，或点击“补齐动态资料段落”。本次没有发送模型请求。');
  return {...(config.waveDelivery?waveToolPayload('gemini'):{}),...(context.instruction?{systemInstruction:{parts:[{text:context.instruction}]}}:{}),contents:context.contents,generationConfig:{temperature:parameters.temperature,topP:parameters.topP,maxOutputTokens:outputLimit,...(parameters.topK===undefined?{}:{topK:parameters.topK}),...(parameters.seed===undefined?{}:{seed:parameters.seed}),...(parameters.presencePenalty===undefined?{}:{presencePenalty:parameters.presencePenalty}),...(parameters.frequencyPenalty===undefined?{}:{frequencyPenalty:parameters.frequencyPenalty}),...(parameters.stop===undefined?{}:{stopSequences:parameters.stop}),...(parameters.reasoningEffort===undefined?{}:{thinkingConfig:geminiThinkingConfig(config.model,parameters.reasoningEffort)})}};
 }
 const cacheEnabled=supportsExplicitCacheControl(config);
 const nonEmptyTurns=turns.filter(turn=>turn.text.trim());
 const hasStaticTurnBreakpoint=nonEmptyTurns.some(turn=>turn.cacheBreakpoint==='static');
 return {...(config.waveDelivery?waveToolPayload('openai'):{}),model:config.model,messages:[...(system.trim()?[formatOpenAIMessage('system',system,cacheEnabled&&!hasStaticTurnBreakpoint)]:[]),...nonEmptyTurns.map(turn=>formatOpenAIMessage(turn.role,turn.text,cacheEnabled&&Boolean(turn.cacheBreakpoint)))],stream:config.waveDelivery?false:streaming,temperature:parameters.temperature,top_p:parameters.topP,max_tokens:outputLimit,...(parameters.seed===undefined?{}:{seed:parameters.seed}),...(parameters.presencePenalty===undefined?{}:{presence_penalty:parameters.presencePenalty}),...(parameters.frequencyPenalty===undefined?{}:{frequency_penalty:parameters.frequencyPenalty}),...(parameters.stop===undefined?{}:{stop:parameters.stop}),...(parameters.reasoningEffort===undefined?{}:{reasoning_effort:parameters.reasoningEffort})};
}
