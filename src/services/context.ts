import {waveToolPayload} from './auxiliary/wave';
import {describeThinkingConfig,geminiContext,providerPayload} from './provider-payload';
import {usesSTStructure} from './preset-format';
import {characterPresetOverrides} from './character-preset-overrides';
import {characterMacroHost} from './preset-host';
import {createMacroRuntime,expandMessageVariables,hasMessageVariableMacro,type MacroEnvironment} from './preset-macros';
import {compileSTPresetPlan,type PresetInputs} from './st-preset';
import type {PromptPreset} from './preset';
import {expandMacros} from './macros';
import type {Character,Session} from '../core/models';
import type {ChatTurn} from './provider';
import {analyzeContextTokens,type TokenBreakdown} from './token-budget';
export const defaultPreset='你将扮演以下人物，继续当前会话。';
type TextPlan=Generator<ContextRender,string,string>;
export interface ContextRender {text:string;source:string;expand:(text:string)=>string;runtime?:ReturnType<typeof createMacroRuntime>}
type Render=(text:string,source:string)=>TextPlan;
function* compileBaseContext(actor:Character,story:Session,preset:string|PromptPreset,turns:ChatTurn[],world:{before:string;after:string},render:Render,slots?:PresetInputs['slots'],completionMode=false):Generator<ContextRender,{system:string;turns:ChatTurn[]},string>{
 if(typeof preset!=='string'&&preset.blocks.some(b=>b.marker))return yield* compileMarkers(actor,story,preset,turns,world,render,slots,completionMode);
 const blocks=typeof preset==='string'?[]:preset.blocks.filter(b=>b.enabled&&!b.unsupported&&b.content.trim());
 const before=blocks.filter(b=>b.position!=='after');const prefixParts:string[]=[];
 if(typeof preset!=='string')for(const b of before.filter(b=>!b.role||b.role==='system'))prefixParts.push(yield* render(b.content,'block:'+(b.sourceIdentifier??b.id)));
 const prefix=typeof preset==='string'?preset:prefixParts.join('\n\n');
 const extra:string[]=[];
 if(actor.personality)extra.push(`性格：${yield* render(actor.personality,'slot:charPersonality')}`);
 if(actor.scenario)extra.push(`人物默认背景：${yield* render(actor.scenario,'slot:scenario')}`);
 if(actor.exampleDialogue)extra.push(`对话示例（仅示例，不是实际历史）：\n${yield* render(actor.exampleDialogue,'slot:dialogueExamples')}`);
 const description=yield* render(actor.description,'slot:charDescription'),background=yield* render(story.background,'slot:scenario');
 const injected:ChatTurn[]=[];for(const b of before.filter(b=>b.role&&b.role!=='system'))injected.push({role:b.role??'system',text:yield* render(b.content,'block:'+(b.sourceIdentifier??b.id)),origin:'preset',presetBlock:b.sourceIdentifier??b.id});
 injected.push(...turns.map(t=>({...t})));for(const b of blocks.filter(b=>b.position==='after'))injected.push({role:b.role??'system',text:yield* render(b.content,'block:'+(b.sourceIdentifier??b.id)),origin:'preset',presetBlock:b.sourceIdentifier??b.id});
 return {system:`${prefix}\n人物：${actor.name}\n人物资料：${description}${extra.length?'\n'+extra.join('\n'):''}\n本局初始前提（仅代表开局背景；若剧情已推进至新时间、地点或状态，以最新场景状态与聊天历史为准）：${background}`,turns:injected};
}

export function formatPreview(model:string,provider:string,context:{system:string;turns:ChatTurn[];modelConfig?:import('./provider').ModelConfig;tokenBreakdown?:TokenBreakdown}):string {
 const channel=context.modelConfig?.waveDelivery?'\n\n正文输出容器（仅输出，不执行宿主；完整响应读取）：\n'+JSON.stringify(waveToolPayload(context.modelConfig.kind),null,2):'';
 const thinkingLine=context.modelConfig?describeThinkingConfig(context.modelConfig):undefined;
 const thinkingHeader=thinkingLine?[`思考参数：${thinkingLine}`]:[];
 const breakdown=context.tokenBreakdown??analyzeContextTokens(context);
 const tokenLines=[
  `Token 构成估算：总计约 ${breakdown.totalEstimatedTokens} Token · 可缓存前缀约 ${breakdown.cacheablePrefixTokens} Token（${Math.round(breakdown.cacheableRatio*100)}%）· 动态约 ${breakdown.dynamicTokens} Token`,
  ...breakdown.items.map(item=>`- ${item.label}：${item.tokens} Token (${item.percent}%)${item.cacheable?' [可缓存前缀]':' [动态]'}`),
  ...breakdown.hints.map(hint=>`提示：${hint}`),
 ].join('\n');
 if(context.modelConfig?.apiMode==='text'){const payload=providerPayload(context.modelConfig,context.system,context.turns,false);if(!('prompt' in payload))throw Error('文本预览配置不一致');return [`模型：${model}`,`服务：${provider} /completions`,...thinkingHeader,tokenLines,`最终文本提示词：\n${payload.prompt}`,`停止串：${JSON.stringify(payload.stop??[])}`].join('\n\n──────────\n\n')+channel;}
 const gemini=provider==='gemini';if(gemini){const normalized=geminiContext(context.system,context.turns,model);return [`模型：${model}`,`服务：${provider}`,...thinkingHeader,tokenLines,...(normalized.instruction?[`role: systemInstruction\n${normalized.instruction}`]:[]),...normalized.contents.map(turn=>`role: ${turn.role}\n${turn.parts.map(part=>part.text).join('\n\n')}`),...(!normalized.contents.length?['请求校验：没有聊天内容，不会发送；请启用聊天历史动态段落。']:[])].join('\n\n──────────\n\n')+channel;}return [`模型：${model}`,`服务：${provider}`,...thinkingHeader,tokenLines,...(context.system.trim()?[`${gemini?'role: systemInstruction':'role: system'}\n${context.system}`]:[]),...context.turns.map(t=>`role: ${gemini?(t.role==='assistant'?'model':t.role==='system'?'systemInstruction（合并至顶部）':'user'):t.role}\n${t.text}`)].join('\n\n──────────\n\n')+channel;
}

function* compileMarkers(actor:Character,story:Session,preset:PromptPreset,turns:ChatTurn[],world:{before:string;after:string},render:Render,slots?:PresetInputs['slots'],completionMode=false):Generator<ContextRender,{system:string;turns:ChatTurn[]},string>{
 const output:ChatTurn[]=[],seen=new Set<string>();
 function* append(role:ChatTurn['role'],text:string,presetBlock?:string,source=''):TextPlan {if(text.trim()){const rendered=yield* render(text,source);output.push({role,text:rendered,origin:'preset',presetBlock,...(completionMode?{completionParts:[{slot:source.startsWith('slot:')?source.slice(5):role==='system'?'system':undefined,text:rendered}]}:{})});}return '';}
 for(const block of preset.blocks){if(!block.enabled||block.unsupported)continue;const role=block.role??'system';if(block.marker){if(seen.has(block.marker))continue;seen.add(block.marker);
  if(block.marker!=='chatHistory'&&slots&&Object.hasOwn(slots,block.marker)){for(const item of slots[block.marker])yield* append(role,item.text,undefined,item.presetBlock??'slot:'+block.marker);}
  else if(block.marker==='worldInfoBefore')yield* append(role,world.before,undefined,'slot:'+block.marker);
  else if(block.marker==='worldInfoAfter')yield* append(role,world.after,undefined,'slot:'+block.marker);
  else if(block.marker==='chatHistory')output.push(...turns.map(t=>({...t})));
  else if(block.marker==='personaDescription')yield* append(role,story.userDescription?`用户：${story.userName||preset.userName||'User'}\n用户人设：${story.userDescription}`:'',undefined,'slot:'+block.marker);
  else if(block.marker==='charDescription')yield* append(role,`人物：${actor.name}\n人物资料：${actor.description}`,undefined,'slot:'+block.marker);
  else if(block.marker==='charPersonality')yield* append(role,actor.personality??'',undefined,'slot:'+block.marker);
  else if(block.marker==='scenario')yield* append(role,[actor.scenario,story.background&&`本局初始前提（仅代表开局背景；若剧情已推进至新时间、地点或状态，以最新场景状态与聊天历史为准）：${story.background}`].filter(Boolean).join('\n'),undefined,'slot:'+block.marker);
  else if(block.marker==='dialogueExamples')yield* append(role,actor.exampleDialogue?`对话示例（不是实际历史）：\n${actor.exampleDialogue}`:'',undefined,'slot:'+block.marker);
 }else yield* append(role,block.content,block.sourceIdentifier??block.id,'block:'+(block.sourceIdentifier??block.id));}
 if(!preset.blocks.some(b=>b.marker==='chatHistory'))output.push(...turns.map(t=>({...t})));
 if(!preset.blocks.some(b=>b.marker==='scenario')&&story.background)output.unshift({role:'system',text:yield* render(`本局初始前提（仅代表开局背景；若剧情已推进至新时间、地点或状态，以最新场景状态与聊天历史为准）：${story.background}`,'slot:scenario')});
 if(!preset.blocks.some(b=>b.marker==='personaDescription')&&story.userDescription)output.unshift({role:'system',text:yield* render(`用户人设：${story.userDescription}`,'slot:personaDescription')});
 return {system:'',turns:output};
}

function* compileContextPlan(actor:Character,story:Session,preset:string|PromptPreset,turns:ChatTurn[],world={before:'',after:''},options:{completionMode?:boolean;generationType?:string;slots?:PresetInputs['slots'];overrides?:PresetInputs['overrides'];macroEnvironment?:MacroEnvironment;transform?:(text:string,source:string,expand:(text:string)=>string,runtime?:ReturnType<typeof createMacroRuntime>)=>string}={}):Generator<ContextRender,{system:string;turns:ChatTurn[];presetReport:string[];macroVariables?:{local:Record<string,string>;global:Record<string,string>};macroCounts:Record<string,number>},string>{
 const overrideSelection=characterPresetOverrides(actor,preset,options.generationType,options.overrides);
 if(typeof preset==='string'&&(options.macroEnvironment?.messageVariables||hasMessageVariableMacro(preset)||hasMessageVariableMacro(world.before)||hasMessageVariableMacro(world.after)))return yield* compileContextPlan(actor,story,{version:1,name:'旧格式字符串',blocks:[{id:'legacy-text',name:'旧提示词',content:preset,enabled:true}]},turns,world,options);
 const structured=usesSTStructure(preset);
 if(typeof preset!=='string'&&!structured&&(options.transform||options.macroEnvironment?.messageVariables||hasMessageVariableMacro(world.before)||hasMessageVariableMacro(world.after)||preset.blocks.some(b=>b.enabled&&hasMessageVariableMacro(b.content)))){
  const report:string[]=[],counts:Record<string,number>={};
  const expandLegacy=(text:string)=>expandMessageVariables(text,options.macroEnvironment??{},value=>expandMacros(value,actor,story,preset.userName||'User'),missing=>{counts.get_message_variable=(counts.get_message_variable??0)+1;if(missing)report.push('get_message_variable：未提供消息变量路径，按空文本处理');});
  const render:Render=function*(text,source){return yield {text,source,expand:expandLegacy};};
  const context=yield* compileBaseContext(actor,story,preset,turns,world,render,options.slots,options.completionMode),markers=preset.blocks.map(b=>b.marker);
  for(const [place,marker] of [['before','worldInfoBefore'],['after','worldInfoAfter']] as const){if(markers.includes(marker))continue;const text=yield* render(world[place],'slot:'+marker);if(text)(place==='before'?context.turns.unshift.bind(context.turns):context.turns.push.bind(context.turns))({role:'system',text});}
  if(!markers.some(Boolean)&&story.userDescription)context.system+=`\n用户：${story.userName||preset.userName||'User'}\n用户人设：${yield* render(story.userDescription,'slot:personaDescription')}`;
  return {...context,presetReport:[...report,...overrideSelection.report],macroVariables:undefined,macroCounts:counts};
 }
 if(typeof preset!=='string'&&structured){
  const host=characterMacroHost(actor);
  const runtime=createMacroRuntime({greetings:host.greetings,...options.macroEnvironment,scope:options.macroEnvironment?.scope??story.id,values:{
   user:story.userName?.trim()||preset.userName||'User',char:actor.name,charifnotgroup:actor.name,group:actor.name,groupnotmuted:actor.name,allchatrange:turns.length?`0-${turns.length-1}`:'',notchar:story.userName?.trim()||preset.userName||'User',
   ...host.values,description:actor.description,personality:actor.personality??'',scenario:actor.scenario??'',persona:story.userDescription??'',mesexamples:actor.exampleDialogue??'',
   input:turns.at(-1)?.role==='user'?turns.at(-1)!.text:'',lastmessage:turns.at(-1)?.text??'',lastusermessage:[...turns].reverse().find(t=>t.role==='user')?.text??'',lastcharmessage:[...turns].reverse().find(t=>t.role==='assistant')?.text??'',lastmessageid:String(turns.length-1),lastgenerationtype:options.generationType??'normal',
   ...options.macroEnvironment?.values,
  }});
  const expand=function*(text:string,source?:string,templateSource='block:'+source):TextPlan {const block=preset.blocks.find(b=>(b.sourceIdentifier??b.id)===source),replaced=!!block&&!!overrideSelection.values&&Object.hasOwn(overrideSelection.values,source!);const preparedOriginal=replaced?runtime.expand(block!.content,source):undefined;let consumed=false;const original=replaced?()=>{if(consumed)return '';consumed=true;return preparedOriginal!;}:undefined;const run=(value:string)=>runtime.expand(value,source,original);return yield {text,source:templateSource,expand:run,runtime};};
  const slot=(text:string):ChatTurn[]=>text.trim()?[{role:'system',text}]:[];
  const plan=compileSTPresetPlan(preset,{completionMode:options.completionMode,generationType:options.generationType,overrides:overrideSelection.values,slots:{
   charDescription:slot(`人物：${actor.name}\n人物资料：${actor.description}`),charPersonality:slot(actor.personality??''),
   scenario:slot([actor.scenario,story.background&&`本局初始前提（仅代表开局背景；若剧情已推进至新时间、地点或状态，以最新场景状态与聊天历史为准）：${story.background}`].filter(Boolean).join('\n')),
   personaDescription:slot(story.userDescription?`用户：${story.userName||preset.userName||'User'}\n用户人设：${story.userDescription}`:''),
   dialogueExamples:slot(actor.exampleDialogue?`对话示例（不是实际历史）：\n${actor.exampleDialogue}`:''),
   worldInfoBefore:slot(world.before),worldInfoAfter:slot(world.after),chatHistory:turns,...options.slots,
  }});
  let step=plan.next();while(!step.done){const r=step.value;step=plan.next(yield* expand(r.text,r.source,r.templateSource));}const compiled=step.value;
  return {system:'',turns:compiled.turns,presetReport:[...overrideSelection.report,...compiled.report,...runtime.diagnostics.map(d=>d.source+'：'+d.message)],macroVariables:{local:runtime.local,global:runtime.global},macroCounts:runtime.counts};
 }

 const context=yield* compileBaseContext(actor,story,preset,turns,world,function*(text,source){return source.startsWith('slot:')&&(typeof preset==='string'||!preset.blocks.some(b=>b.marker))?text:expandMacros(text,actor,story,typeof preset==='string'?'User':preset.userName||'User');},options.slots,options.completionMode);const expand=(text:string)=>expandMacros(text,actor,story,typeof preset==='string'?'User':preset.userName||'User');context.system=expand(context.system);
 const markers=typeof preset==='string'?[]:preset.blocks.filter(b=>b.marker).map(b=>b.marker);if(world.before&&!markers.includes('worldInfoBefore'))context.turns.unshift({role:'system',text:expand(world.before)});if(world.after&&!markers.includes('worldInfoAfter'))context.turns.push({role:'system',text:expand(world.after)});
 if((typeof preset==='string'||!preset.blocks.some(b=>b.marker))&&story.userDescription)context.system+=`\n用户：${story.userName||(typeof preset==='string'?'User':preset.userName)||'User'}\n用户人设：${expand(story.userDescription)}`;
 return {...context,presetReport:overrideSelection.report,macroVariables:undefined,macroCounts:{} as Record<string,number>};
}

export type ContextOptions=NonNullable<Parameters<typeof compileContextPlan>[5]>;
export function compileContext(...args:Parameters<typeof compileContextPlan>){
 const plan=compileContextPlan(...args),transform=args[5]?.transform;let step=plan.next();while(!step.done){const r=step.value;step=plan.next(transform?transform(r.text,r.source,r.expand,r.runtime):r.expand(r.text));}return step.value;
}
