import {useMemo,useState} from 'react';
import {Modal} from './modal';
import {Icon} from './icon';
import {
 APP_MANUAL_CATEGORIES,
 searchAppManual,
 type ManualCategoryId
} from './services/app-manual';

export function AppHelpModal({
 initialCategory='all',
 onClose,
}: {
 initialCategory?:ManualCategoryId|'all';
 onClose:()=>void;
}){
 const [category,setCategory]=useState<ManualCategoryId|'all'>(initialCategory);
 const [query,setQuery]=useState('');

 const sections=useMemo(
  ()=>searchAppManual(query,{category}),
  [query,category]
 );

 return (
  <Modal label="使用说明与帮助" size="wide" onClose={onClose}>
   <div className="heading">
    <div>
     <h2 style={{margin:0}}>程序使用说明与帮助</h2>
     <small className="hint">覆盖内置人物卡包、单人与群聊、后台生成、世界书、记忆与弧光、创作工坊、移动端手势及多端同步。</small>
    </div>
    <button type="button" className="icon-close-btn" aria-label="关闭" onClick={onClose}>
     <Icon name="close"/>
    </button>
   </div>

   <div style={{display:'flex',flexDirection:'column',gap:10,marginTop:10}}>
    <input
     type="search"
     aria-label="搜索使用说明"
     placeholder="搜索功能、术语或排障关键词（如：群聊、后台生成、世界书、恢复内置、同步…）"
     value={query}
     onChange={e=>setQuery(e.target.value)}
    />

    <div className="settings-quick-actions" role="tablist" aria-label="说明分类" style={{margin:0}}>
     <button
      type="button"
      role="tab"
      aria-selected={category==='all'}
      className={category==='all'?'btn-primary':''}
      onClick={()=>setCategory('all')}
     >
      全部
     </button>
     {APP_MANUAL_CATEGORIES.map(cat=>(
      <button
       key={cat.id}
       type="button"
       role="tab"
       aria-selected={category===cat.id}
       className={category===cat.id?'btn-primary':''}
       onClick={()=>setCategory(cat.id)}
      >
       {cat.label}
      </button>
     ))}
    </div>

    <div style={{display:'flex',flexDirection:'column',gap:8}}>
     {sections.length===0?(
      <p className="empty-note">未找到与「{query.trim()}」相关的说明，试试更换关键词或切换到「全部」分类。</p>
     ):(
      sections.map((section,idx)=>(
       <details
        key={section.id}
        className="summary-fold-section"
        open={Boolean(query.trim())||idx===0}
       >
        <summary className="summary-fold-title">
         <span>{section.title}</span>
        </summary>
        <div className="summary-fold-body" style={{display:'flex',flexDirection:'column',gap:6}}>
         <small className="hint">{section.summary}</small>
         <div style={{whiteSpace:'pre-wrap',lineHeight:1.65}}>{section.content}</div>
        </div>
       </details>
      ))
     )}
    </div>
   </div>

   <div className="dialog-actions" style={{marginTop:12}}>
    <button type="button" onClick={onClose}>关闭</button>
   </div>
  </Modal>
 );
}
