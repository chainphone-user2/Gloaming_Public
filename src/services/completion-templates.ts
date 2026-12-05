import {defaultCompletionTemplates,validateCompletionTemplates,type CompletionTemplates,type CompletionFrame} from '../core/completion-templates';import type {ChatTurn} from './provider';
export const completionSlots:Record<string,string>={charDescription:'description',charPersonality:'personality',scenario:'scenario',personaDescription:'persona',dialogueExamples:'mesExamples',worldInfoBefore:'wiBefore',worldInfoAfter:'wiAfter'};
const fields=new Set(['system','description','personality','scenario','persona','mesExamples','wiBefore','wiAfter','anchorBefore','anchorAfter','char','user','trim']);
type StoryNode={type:'text';text:string}|{type:'field';name:string}|{type:'block';kind:'if'|'unless';field:string;body:StoryNode[];elseBody?:StoryNode[]};

/** Bounded declarative template parser & evaluator (zero Handlebars runtime). */
export function renderCompletionStory(text:string,data:Record<string,string>){
 let cursor=0,nodes=0;
 const countNode=(depth:number)=>{if(++nodes>2000||depth>16)throw Error('Context模板超过2000节点或16层');};
 const assertField=(name:string)=>{
  if(!name||/[.\s/]|^@/.test(name))throw Error('Context未知或禁止字段：'+name);
  if(!fields.has(name))throw Error('Context未知或禁止字段：'+name);
 };
 function parseBlock(stopAt:('else'|'if'|'unless')|null,depth:number):{nodes:StoryNode[];closedBy?:'else'|'if'|'unless';stripNext?:boolean}{
  if(depth>16)throw Error('Context模板超过2000节点或16层');
  const list:StoryNode[]=[];
  let stripLeading=false;
  const pushText=(raw:string)=>{
   const segment=stripLeading?raw.replace(/^\s+/,''):raw;
   stripLeading=false;
   if(segment){countNode(depth);list.push({type:'text',text:segment});}
  };
  const trimPrev=()=>{
   const prev=list.at(-1);
   if(prev?.type==='text')prev.text=prev.text.replace(/\s+$/,'');
  };
  while(cursor<text.length){
   const open=text.indexOf('{{',cursor);
   if(open<0){
    if(cursor<text.length)pushText(text.slice(cursor));
    cursor=text.length;
    break;
   }
   if(open>cursor)pushText(text.slice(cursor,open));
   if(text.startsWith('{{!--',open)||text.startsWith('{{~!--',open)){
    const stripLeft=text.startsWith('{{~!--',open);
    const end=text.indexOf('--}}',open+(stripLeft?6:5));
    const endStrip=text.indexOf('--~}}',open+(stripLeft?6:5));
    const useStrip=endStrip>=0&&(end<0||endStrip<end);
    const closeIdx=useStrip?endStrip:end;
    if(closeIdx<0)throw Error('Context模板注释未闭合');
    if(stripLeft)trimPrev();
    stripLeading=useStrip;
    countNode(depth);cursor=closeIdx+(useStrip?5:4);continue;
   }
   const triple=text.startsWith('{{{',open);
   const closeToken=triple?'}}}':'}}';
   const close=text.indexOf(closeToken,open+(triple?3:2));
   if(close<0)throw Error('Context模板标签未闭合');
   let rawTag=text.slice(open+(triple?3:2),close);
   cursor=close+closeToken.length;
   let stripLeft=false,stripRight=false;
   if(!triple){
    if(rawTag.startsWith('~')){stripLeft=true;rawTag=rawTag.slice(1);}
    if(rawTag.endsWith('~')){stripRight=true;rawTag=rawTag.slice(0,-1);}
   }
   rawTag=rawTag.trim();
   if(!rawTag)throw Error('Context不支持空标签');
   if(stripLeft)trimPrev();
   if(triple&&(rawTag.startsWith('#')||rawTag.startsWith('/')||rawTag.startsWith('!')||rawTag.startsWith('>')||rawTag==='else')){
    throw Error('Context三花括号仅支持字段输出');
   }
   if(rawTag.startsWith('!')){countNode(depth);stripLeading=stripRight;continue;}
   if(rawTag.startsWith('>'))throw Error('Context只支持字段if/unless，不支持each/with/lookup/partial');
   if(rawTag==='else'){
    if(stopAt==='else')return {nodes:list,closedBy:'else',stripNext:stripRight};
    throw Error('Context出现未匹配的 {{else}}');
   }
   if(rawTag.startsWith('/')){
    const endName=rawTag.slice(1).trim();
    if(stopAt===endName||(stopAt==='else'&&(endName==='if'||endName==='unless')))return {nodes:list,closedBy:endName as 'if'|'unless',stripNext:stripRight};
    throw Error('Context出现未匹配的闭合标签：/'+endName);
   }
   if(rawTag.startsWith('#')){
    const parts=rawTag.slice(1).trim().split(/\s+/);
    const kind=parts[0];
    if((kind!=='if'&&kind!=='unless')||parts.length!==2||parts[1].includes('='))throw Error('Context只支持字段if/unless，不支持each/with/lookup/partial');
    assertField(parts[1]);
    countNode(depth+1);
    const thenBranch=parseBlock('else',depth+1);
    if(stripRight&&thenBranch.nodes[0]?.type==='text')thenBranch.nodes[0].text=thenBranch.nodes[0].text.replace(/^\s+/,'');
    let elseBody:StoryNode[]|undefined;
    let closeStrip=thenBranch.stripNext??false;
    if(thenBranch.closedBy==='else'){
     const elseBranch=parseBlock(kind,depth+1);
     if(thenBranch.stripNext&&elseBranch.nodes[0]?.type==='text')elseBranch.nodes[0].text=elseBranch.nodes[0].text.replace(/^\s+/,'');
     if(elseBranch.closedBy!==kind)throw Error(`Context块 {{#${kind}}} 缺少闭合标签`);
     elseBody=elseBranch.nodes;
     closeStrip=elseBranch.stripNext??false;
    }else if(thenBranch.closedBy!==kind){
     throw Error(`Context块 {{#${kind}}} 缺少闭合标签`);
    }
    list.push({type:'block',kind,field:parts[1],body:thenBranch.nodes,elseBody});
    stripLeading=closeStrip;
    continue;
   }
   if(/\s|=/.test(rawTag))throw Error('Context只支持字段输出与if/unless，不支持任意helper');
   assertField(rawTag);
   countNode(depth);
   list.push({type:'field',name:rawTag});
   stripLeading=stripRight;
  }
  if(stopAt!==null)throw Error('Context条件块未闭合');
  return {nodes:list};
 }
 const ast=parseBlock(null,0).nodes;
 let totalLen=0;
 const evalNodes=(list:StoryNode[]):string=>{
  const chunks:string[]=[];
  for(const node of list){
   let piece='';
   if(node.type==='text')piece=node.text;
   else if(node.type==='field')piece=Object.hasOwn(data,node.name)?(data[node.name]??''):'';
   else{
    const val=Object.hasOwn(data,node.field)?data[node.field]:'';
    const truthy=Boolean(val);
    const takeThen=node.kind==='if'?truthy:!truthy;
    piece=evalNodes(takeThen?node.body:(node.elseBody??[]));
   }
   totalLen+=piece.length;
   if(totalLen>2000000)throw Error('Context输出超过200万字');
   chunks.push(piece);
  }
  return chunks.join('');
 };
 return evalNodes(ast).replace(/^\n+/,'');
}
export function completionTemplateReport(input:CompletionTemplates){const t=validateCompletionTemplates(input),report:string[]=[];const knownContext=new Set(Object.keys(defaultCompletionTemplates().context)),knownInstruct=new Set(Object.keys(defaultCompletionTemplates().instruct));for(const k of Object.keys(t.context))if(!knownContext.has(k))report.push('Context字段 '+k+' 保留，不执行');for(const k of Object.keys(t.instruct))if(!knownInstruct.has(k))report.push('Instruct字段 '+k+' 保留，不执行');if(t.instruct.activation_regex)report.push('activation_regex保留，不自动选择模型模板');if(t.context.always_force_name2)report.push('always_force_name2由Instruct姓名格式取代，不强行追加第二份姓名');if(t.context.trim_sentences||t.context.single_line)throw Error('本轮不支持自动裁句/单行后处理，请关闭trim_sentences/single_line');if(t.instruct.skip_examples)report.push('skip_examples启用：仅移除显式对话示例资料，不删除真实历史');renderCompletionStory(t.context.story_string,Object.fromEntries([...fields].map(k=>[k,''])));return report;}
function names(text:string,frame:CompletionFrame,name:string,enabled=true){if(!enabled)return text;return text.replace(/{{\s*(char|user|name)\s*}}/gi,(_,key:string)=>key.toLowerCase()==='char'?frame.char:key.toLowerCase()==='user'?frame.user:name);}
export function completionMacroValues(input:CompletionTemplates,characterPrompt=''){const t=validateCompletionTemplates(input),i=t.instruct,values:Record<string,string>={},put=(keys:string,value:unknown)=>keys.split('|').forEach(k=>{values[k.toLowerCase()]=String(value??'');});for(const [keys,key] of [['instructStoryStringPrefix','story_string_prefix'],['instructStoryStringSuffix','story_string_suffix'],['instructInput|instructUserPrefix','input_sequence'],['instructUserSuffix','input_suffix'],['instructOutput|instructAssistantPrefix','output_sequence'],['instructSeparator|instructAssistantSuffix','output_suffix'],['instructSystemPrefix','system_sequence'],['instructSystemSuffix','system_suffix'],['instructStop','stop_sequence'],['instructUserFiller','user_alignment_message'],['instructSystemInstructionPrefix','last_system_sequence']] as const)put(keys,i[key]);put('instructFirstInput|instructFirstUserPrefix',i.first_input_sequence||i.input_sequence);put('instructLastInput|instructLastUserPrefix',i.last_input_sequence||i.input_sequence);put('instructFirstOutputPrefix|instructFirstOutput|instructFirstAssistantPrefix',i.first_output_sequence||i.output_sequence);put('instructLastOutputPrefix|instructLastOutput|instructLastAssistantPrefix',i.last_output_sequence||i.output_sequence);put('systemPrompt',t.system.enabled?(t.system.preferCharacter&&characterPrompt?characterPrompt:t.system.content):'');put('defaultSystemPrompt|instructSystem|instructSystemPrompt',t.system.enabled?t.system.content:'');put('exampleSeparator|chatSeparator',t.context.example_separator);put('chatStart',t.context.chat_start);return values;}
export function serializeCompletion(system:string,turns:ChatTurn[],templates:CompletionTemplates,frame:CompletionFrame,customStops:string[]=[]){const t=validateCompletionTemplates(templates),i=t.instruct,c=t.context,report=completionTemplateReport(t),data=Object.fromEntries([...fields].map(k=>[k,'']));data.char=frame.char;data.user=frame.user;const push=(key:string,text:string)=>{if(text)data[key]+=(data[key]?'\n\n':'')+text;};push('system',system);if(t.system.enabled)push('system',names(t.system.preferCharacter&&frame.characterPrompt?frame.characterPrompt:t.system.content,frame,'System'));const messages:ChatTurn[]=[];
 for(const m of turns){if(!m.completionParts){messages.push({...m});continue;}const left:string[]=[];for(const p of m.completionParts){const key=p.slot==='system'?'system':completionSlots[p.slot??''];if(key){if(key==='mesExamples'&&i.skip_examples)continue;push(key,p.text);}else left.push(p.text);}if(left.length)messages.push({...m,text:left.join('\n')});}
 let story=renderCompletionStory(c.story_string,data);const hasFieldRef=(tpl:string,key:string)=>new RegExp('{{{?~?\\s*(?:#(?:if|unless)\\s+)?'+key+'\\b').test(tpl);for(const key of ['system','description','personality','scenario','persona','wiBefore','wiAfter','mesExamples'])if(data[key]&&!hasFieldRef(c.story_string,key))report.push('Context未引用已启用资料 '+key+'，该资料不进入story_string');const sep=i.wrap?'\n':'',sub=(v:unknown,name='System')=>names(String(v??''),frame,name,!!i.macro),segments:{role:string;source:string;text:string}[]=[];
 const wrapStory=(text:string)=>text?sub(i.story_string_prefix)+((i.story_string_prefix&&i.wrap)?'\n':'')+text+sub(i.story_string_suffix):'';
 if(t.instruct.user_alignment_message&&!messages.some(m=>m.role==='user'))messages.unshift({role:'user',text:sub(t.instruct.user_alignment_message,frame.user)});
 if(story&&!story.endsWith('\n')&&c.story_string_position!==1&&i.wrap&&!i.story_string_suffix)story+='\n';
 const rows=messages.filter(m=>m.text.trim()),continuation=frame.generationType==='continue'?[...rows].reverse().find(m=>m.role==='assistant'&&m.origin!=='preset'):undefined;if(frame.generationType==='continue'&&!continuation)throw Error('文本续写缺少可用的助手原文；请启用对应聊天历史');if(data.mesExamples&&!i.skip_examples&&!hasFieldRef(c.story_string,'mesExamples')){const prefix=sub(i.system_same_as_user?i.input_sequence:i.system_sequence),suffix=sub(i.system_same_as_user?i.input_suffix:i.system_suffix)||sep;segments.push({role:'system',source:'dialogue-examples',text:sub(c.example_separator)+(c.example_separator?sep:'')+[prefix,data.mesExamples+suffix].filter(Boolean).join(sep)});report.push('对话示例复用原生只读资料格式，不重构为实际聊天楼层');}if(story&&c.story_string_position===1){const role=(['system','user','assistant'] as const)[Number(c.story_string_role)];rows.splice(Math.max(0,rows.length-Number(c.story_string_depth)),0,{role,text:story});}else if(story)segments.unshift({role:'system',source:'Context',text:wrapStory(story)});
 if(c.chat_start)segments.push({role:'separator',source:'chat_start',text:sub(c.chat_start)});
 if(continuation){const at=rows.indexOf(continuation);if(at!==rows.length-1){rows.splice(at,1);rows.push(continuation);report.push('续写目标移至最终文本末尾，后置资料保留在目标之前；目标正文不加结束串');}}
 const includeNames=i.names_behavior==='always';let assistantSeen=false,userSeen=false;
 const sequence=(m:ChatTurn,last:boolean)=>{const role=m.role==='system'&&i.system_same_as_user?'user':m.role;let prefix=role==='system'?i.system_sequence:role==='user'?(last&&i.last_input_sequence?i.last_input_sequence:!userSeen&&i.first_input_sequence?i.first_input_sequence:i.input_sequence):(!assistantSeen&&i.first_output_sequence?i.first_output_sequence:i.output_sequence);const suffix=role==='system'?i.system_suffix:role==='user'?i.input_suffix:i.output_suffix,name=m.speakerName||(m.role==='system'?'System':role==='user'?frame.user:frame.char);if(role==='assistant')assistantSeen=true;if(role==='user')userSeen=true;return {prefix:sub(prefix,name),suffix:sub(suffix,name)||sep,name,include:m.role!=='system'&&(includeNames||i.names_behavior==='force'&&!!m.speakerName&&m.speakerName!==frame.user)};};
 for(const [index,m] of rows.entries()){const continuing=m===continuation;const s=sequence(m,index===rows.length-1);segments.push({role:m.role,source:m.messageId??m.presetBlock??'message',text:[s.prefix,(s.include?s.name+': ':'')+m.text+(continuing?'':s.suffix)].filter(Boolean).join(sep)});}
 if(!continuation)segments.push({role:frame.generationType==='impersonate'?'user':'assistant',source:'generation-prefix',text:completionGenerationPrefix(t,frame)});
 const stop=completionStoppingSequences(t,frame,customStops);const prompt=segments.map(s=>s.text).join('');if(!prompt.trim())throw Error('文本补全没有有效提示词');if(prompt.length>2000000)throw Error('文本补全输出超过200万字');return {prompt,stop,segments,report};}

export function completionStoppingSequences(templates:CompletionTemplates,frame:CompletionFrame,customStops:string[]=[]){const t=validateCompletionTemplates(templates),i=t.instruct,c=t.context,sub=(value:unknown,name='System')=>names(String(value??''),frame,name,!!i.macro); const stop:string[]=[...customStops],add=(value:string)=>{if(value.trim()&&!stop.includes(value))stop.push(value);};const auto:[unknown,string][]=[[i.stop_sequence,'System'],...(i.sequences_as_stop_strings?[[i.input_sequence,frame.user],[i.output_sequence,frame.char],[i.first_output_sequence,frame.char],[i.last_output_sequence,frame.char],[i.system_sequence,'System'],[i.last_system_sequence,'System']] as [unknown,string][]:[])];for(const [raw,name] of auto)for(const line of String(raw??'').replace(/{{name}}/gi,name).split('\n'))if(line.trim())add((i.wrap?'\n':'')+sub(line,name));if(c.use_stop_strings){for(const raw of [c.chat_start,c.example_separator])if(raw)add('\n'+sub(raw));}if(c.names_as_stop_strings){add('\n'+frame.user+':');add('\n'+frame.char+':');}if(stop.length>4)throw Error('OpenAI文本补全最多4条停止串；请减少自定义停止串或关闭模板的自动序列/姓名停止条件');return stop;}

export function completionGenerationPrefix(templates:CompletionTemplates,frame:CompletionFrame){const i=templates.instruct,impersonate=frame.generationType==='impersonate',quiet=frame.generationType==='quiet',name=impersonate?frame.user:quiet?'System':frame.char,includeNames=i.names_behavior==='always'&&!quiet,sep=i.wrap?'\n':'';let sequence=String(impersonate?i.last_input_sequence||i.input_sequence:quiet?i.last_system_sequence||i.output_sequence:i.last_output_sequence||i.output_sequence),filler='';if(includeNames&&i.last_output_sequence&&i.output_sequence&&sequence===i.last_output_sequence&&/\s$/.test(String(i.output_sequence))&&!/\s$/.test(String(i.last_output_sequence)))filler=String(i.output_sequence).slice(-1);sequence=names(sequence,frame,name,!!i.macro);let out=includeNames?sep+sequence+sep+filler+name+':':sep+sequence;if(quiet&&sep)out=out.slice(sep.length);return (i.wrap?out.trimEnd():out)+(includeNames?'':sep);}
