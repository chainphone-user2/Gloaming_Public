import {useState} from 'react';
import {Modal} from './modal';
import type {Session,WorldEntry,RecordEntity} from './core/models';
import type {Workspace} from './services/workspace';
import {
 automaticWorldBookReasonLabel,
 classifySessionWorldBooks,
 effectiveWorldEntries,
} from './services/world-books';

export function WorldPanel({
 session,
 entries,
 records,
 workspace,
 onChanged,
 onClose,
}:{
 session:Session;
 entries:WorldEntry[];
 records:RecordEntity[];
 workspace:Workspace;
 onChanged:()=>Promise<void>;
 onClose:()=>void;
}){
 const [selected,S]=useState(session.worldBookIds??[]);
 const [legacy,L]=useState(session.worldIds??[]);
 const [busy,B]=useState(false);
 const [error,E]=useState('');
 const {automatic,disabledAutomatic,selectableManual,hiddenUnauthorizedCount}=classifySessionWorldBooks(records,session);

 function close(){
  if(busy)return;
  if(JSON.stringify(selected)===JSON.stringify(session.worldBookIds??[])&&JSON.stringify(legacy)===JSON.stringify(session.worldIds??[])||confirm('关联尚未保存，确定关闭？'))onClose();
 }

 return (
  <Modal label="会话资料" onClose={close}>
   <div className="heading">
    <h2>本会话调用的世界书</h2>
    <button disabled={busy} onClick={close}>关闭</button>
   </div>
   <p className="hint">
    角色绑定书与当前人物关联书自动跟随该角色的聊天；会话绑定书只在当前聊天生效。未绑定角色或会话的普通世界书默认不自动生效，需在下方手动勾选，或在世界书库修改绑定范围。
   </p>

   <h3>自动生效</h3>
   {automatic.length?(
    automatic.map(({book,reason})=>(
     <p key={book.id}>
      {book.title} · {automaticWorldBookReasonLabel(reason)}
     </p>
    ))
   ):(
    <p className="hint">暂无自动生效的世界书</p>
   )}

   {disabledAutomatic.length>0&&(
    <>
     <h4>已关联但当前停用</h4>
     {disabledAutomatic.map(({book,reason})=>(
      <p key={book.id} className="hint">
       {book.title} · {automaticWorldBookReasonLabel(reason)} · 已停用（可在世界书库重新启用）
      </p>
     ))}
    </>
   )}

   <h3>额外选择手动书</h3>
   {selectableManual.length?(
    selectableManual.map(b=>(
     <label key={b.id}>
      <input
       disabled={busy}
       type="checkbox"
       checked={selected.includes(b.id)}
       onChange={e=>S(e.target.checked?[...new Set([...selected,b.id])]:selected.filter(id=>id!==b.id))}
      />
      {b.title}{b.enabled?'':' · 停用'}
     </label>
    ))
   ):(
    <p className="hint">暂无可额外勾选的普通手动世界书</p>
   )}

   {hiddenUnauthorizedCount>0&&(
    <p className="hint">已自动隔离 {hiddenUnauthorizedCount} 本属于其他角色或会话来源的专有记忆书，不会跨角色发送。</p>
   )}

   {legacy.length>0&&(
    <details>
     <summary>旧版单条关联（兼容保留）</summary>
     {entries.filter(e=>legacy.includes(e.id)).map(e=>(
      <label key={e.id}>
       <input type="checkbox" checked disabled={busy} onChange={()=>L(legacy.filter(id=>id!==e.id))}/>
       {e.title}
      </label>
     ))}
    </details>
   )}

   <p>
    按当前选择可用条目：{effectiveWorldEntries(records,{...session,worldBookIds:selected,worldIds:legacy}).length}条（还需满足启用及触发条件）。
   </p>
   <p role="status">{error}</p>
   <button
    disabled={busy}
    onClick={async()=>{
     B(true);
     try{
      await workspace.save({...session,worldBookIds:selected,worldIds:legacy});
      await onChanged();
      onClose();
     }catch(e){
      E(String(e));
     }finally{
      B(false);
     }
    }}
   >
    保存本会话选择
   </button>
  </Modal>
 );
}
