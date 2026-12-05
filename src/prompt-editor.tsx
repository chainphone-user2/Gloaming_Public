import {useState} from 'react';
import {Modal} from './modal';
import type {PromptBlock} from './services/preset';
import {generationTypes,validateBlock} from './services/st-preset';
import {ConfirmButton} from './confirm-button';
import './preset-editor.css';
export function PromptEditor({block,onApply,onClose,onDelete,readOnly=false}:{block:PromptBlock;onApply:(block:PromptBlock)=>void;onClose:()=>void;onDelete?:()=>void;readOnly?:boolean}){
 const [draft,setDraft]=useState<PromptBlock>(structuredClone(block)),[error,E]=useState('');
 const patch=(value:Partial<PromptBlock>)=>{if(!readOnly)setDraft({...draft,...value});};
 function close(){if(readOnly||JSON.stringify(draft)===JSON.stringify(block)||confirm('段落修改尚未应用，确定放弃？'))onClose();}
 function apply(){if(readOnly)return;try{const next={...draft,unsupported:undefined};validateBlock(next);if(next.marker&&!next.marker.trim())throw Error('请填写动态入口标识。');onApply(next);onClose();}catch(e){E(e instanceof Error?e.message:String(e));}}
 return <Modal label={readOnly?'查看提示词段落':'编辑提示词段落'} onClose={close}><div className="heading"><h2>{readOnly?'查看提示词（只读）':'编辑提示词'}</h2><button onClick={close}>关闭</button></div>
  {readOnly&&<p className="hint">固定底座当前处于锁定状态，仅供只读查阅；如需修改，请先取消勾选“锁定固定底座”。</p>}
  <label>段落名称<input disabled={readOnly} value={draft.name} onChange={e=>patch({name:e.target.value})}/></label>
  <label>段落标识<input disabled={readOnly} value={draft.sourceIdentifier??draft.id} onChange={e=>patch({sourceIdentifier:e.target.value})}/></label>
  <label><input type="checkbox" disabled={readOnly} checked={draft.enabled} onChange={e=>patch({enabled:e.target.checked})}/>启用此段</label>
  {draft.unsupported&&<p role="alert">{draft.unsupported}。可修正字段后应用。</p>}
  <label>API 角色<select disabled={readOnly} value={draft.role??'system'} onChange={e=>patch({role:e.target.value as PromptBlock['role']})}><option value="system">system</option><option value="user">user</option><option value="assistant">assistant / model</option></select></label>
  <label>段落类型<select disabled={readOnly} value={draft.marker?'slot':'text'} onChange={e=>patch({marker:e.target.value==='slot'?(draft.sourceIdentifier||'customSlot'):undefined,template:e.target.value==='slot'?false:draft.template})}><option value="text">普通文本</option><option value="slot">动态资料入口</option></select></label>
  {draft.marker&&<><label>动态入口标识<input disabled={readOnly} value={draft.marker} onChange={e=>patch({marker:e.target.value,sourceIdentifier:e.target.value})}/></label><p className="hint">此处只定义入口，内容由主程序提供；缺少提供方时保留入口并报告。</p></>}
  <label>插入方式<select disabled={readOnly} value={draft.injectionPosition??0} onChange={e=>patch({injectionPosition:Number(e.target.value) as 0|1})}><option value={0}>相对顺序（按预设列表）</option><option value={1}>聊天深度</option></select></label>
  {draft.injectionPosition===1?<><label>深度（消息数，0 为最新端）<input disabled={readOnly} type="number" min="0" step="1" value={draft.injectionDepth??4} onChange={e=>patch({injectionDepth:e.target.valueAsNumber})}/></label><label>同深度顺序<input disabled={readOnly} type="number" min="0" step="1" value={draft.injectionOrder??100} onChange={e=>patch({injectionOrder:e.target.valueAsNumber})}/></label></>:draft.injectionPosition===undefined&&!draft.marker&&<label>旧格式放置区域<select disabled={readOnly} value={draft.position??'before'} onChange={e=>patch({position:e.target.value as PromptBlock['position']})}><option value="before">聊天历史之前</option><option value="after">聊天历史之后</option></select></label>}
  <fieldset><legend>生成类型（全不选表示所有类型）</legend>{[...new Set([...generationTypes,...draft.injectionTrigger??[]])].map(type=><label key={type}><input disabled={readOnly} type="checkbox" checked={draft.injectionTrigger?.includes(type)??false} onChange={e=>patch({injectionTrigger:e.target.checked?[...draft.injectionTrigger??[],type]:(draft.injectionTrigger??[]).filter(t=>t!==type)})}/>{type}</label>)}</fieldset>
  <label><input disabled={readOnly} type="checkbox" checked={draft.forbidOverrides??false} onChange={e=>patch({forbidOverrides:e.target.checked})}/>禁止外部覆盖此段</label>
  <label><input disabled={readOnly} type="checkbox" checked={draft.systemPrompt??false} onChange={e=>patch({systemPrompt:e.target.checked})}/>内置系统提示标记（system_prompt）</label>
  <label>{draft.marker?'入口原文（保留导出，不作为动态内容发送）':'Prompt'}<textarea readOnly={readOnly} aria-label={draft.marker?'入口原文':'Prompt'} className="prompt-text-editor preset-text-editor" spellCheck={false} value={draft.content} onChange={e=>patch({content:e.target.value})}/></label>
  <p className="hint">支持轻量原生宏（如 <code>{'{{user}}'}</code>、<code>{'{{char}}'}</code>、<code>{'{{setvar::键::值}}'}</code>、<code>{'{{getvar::键}}'}</code>、<code>{'{{if}}'}</code>）；不执行模板脚本。</p>
  {draft.stData&&<details><summary>来源字段（只读；额外字段可用完整 JSON 编辑）</summary><pre className="history-preview">{JSON.stringify(draft.stData,null,2)}</pre></details>}
  {error&&<p role="alert">{error}</p>}<div className="dialog-actions">{!readOnly&&<button onClick={apply}>应用到预设草稿</button>}<button onClick={close}>{readOnly?'关闭':'取消'}</button>{!readOnly&&onDelete&&<ConfirmButton label="删除此段" question="从预设草稿删除此段？保存预设后生效。" onConfirm={()=>{onDelete();onClose();}}/>}</div>{!readOnly&&<p className="hint">应用后回到列表，点击“保存预设”正式保存。</p>}
 </Modal>;
}
