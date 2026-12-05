import {useState,type ReactNode} from 'react';
import {Icon} from './icon';
import {AppearanceEditor,type Appearance} from './appearance';
import type {Repository} from './data/repository';
import {type EffectiveUiMode,type UiModePreference} from './ui-mode';

export function SettingsHub({
 appearance,
 repository,
 onChangeAppearance,
 onOpenStorage,
 onOpenLogs,
 onOpenSync,
 onOpenData,
 onRestoreBuiltinPacks,
 onOpenHelp,
 shortcutsSlot,
 effectiveUiMode='full',
 onChangeUiMode,
}: {
 appearance:Appearance;
 repository:Repository;
 onChangeAppearance:(v:Appearance)=>void;
 onOpenStorage?:()=>void;
 onOpenLogs:()=>void;
 onOpenSync:()=>void;
 onOpenData:()=>void;
 onRestoreBuiltinPacks?:()=>void;
 onOpenHelp?:()=>void;
 shortcutsSlot?:ReactNode;
 uiModePreference?:UiModePreference;
 effectiveUiMode?:EffectiveUiMode;
 onChangeUiMode?:(next:UiModePreference)=>void;
}){
 const [tab,Tab]=useState<'appearance'|'other'>('appearance');
 const isLite=effectiveUiMode==='lite';

 return (
  <div className="left-hub-panel">
   <div className="heading">
    <div>
     <small>系统与偏好</small>
     <h2>设置</h2>
    </div>
    {onChangeUiMode&&(
     <button
      type="button"
      role="switch"
      aria-checked={isLite}
      aria-label="切换轻量模式或完整功能"
      className={'ui-mode-switch'+(isLite?' is-lite':'')}
      onClick={()=>onChangeUiMode(isLite?'full':'lite')}
     >
      <span className="ui-mode-switch-label">{isLite?'轻量模式':'完整功能'}</span>
      <span className="ui-mode-switch-track" aria-hidden="true"><span className="ui-mode-switch-thumb"/></span>
     </button>
    )}
   </div>

   <div className="segmented-tabs" role="tablist" aria-label="设置分类">
    <button type="button" role="tab" aria-selected={tab==='appearance'} onClick={()=>Tab('appearance')}>外观配置</button>
    <button type="button" role="tab" aria-selected={tab==='other'} onClick={()=>Tab('other')}>其他配置</button>
   </div>

   {tab==='appearance'?(
    <AppearanceEditor value={appearance} repository={repository} onChange={onChangeAppearance}/>
   ):(
    <div className="hub-section">
     <h3>系统与数据</h3>
     {onOpenStorage&&(
      <button type="button" className="hub-item-btn" onClick={onOpenStorage}>
       <Icon name="sliders"/>
       <span><b>存储诊断与瘦身</b><small>查看本机与云端占用、无损瘦身、清理向量与离线缓存</small></span>
      </button>
     )}
     <button type="button" className="hub-item-btn" onClick={onOpenSync}>
      <Icon name="refresh"/>
      <span><b>云端同步</b><small>使用 Cloudflare 端到端加密跨端同步资料</small></span>
     </button>
     <button type="button" className="hub-item-btn" onClick={onOpenData}>
      <Icon name="download"/>
      <span><b>数据备份与恢复</b><small>按分类选择性导出与恢复 JSON 备份（不含 API Key）</small></span>
     </button>
     {onRestoreBuiltinPacks&&(
      <button type="button" className="hub-item-btn" onClick={onRestoreBuiltinPacks}>
       <Icon name="group"/>
       <span><b>恢复内置人物卡包</b><small>恢复缺失的于连·索黑尔、托尔金、玛蒂尔德人设及工坊资料，已有项不重复</small></span>
      </button>
     )}
     {!isLite&&(
      <button type="button" className="hub-item-btn" onClick={onOpenLogs}>
       <Icon name="list"/>
       <span><b>运行日志</b><small>查看请求、流式片段与运行异常记录</small></span>
      </button>
     )}
     {onOpenHelp&&(
      <button type="button" className="hub-item-btn" onClick={onOpenHelp}>
       <Icon name="book-open"/>
       <span><b>使用说明与帮助</b><small>检索聊天、模型提速、世界书、记忆与同步说明</small></span>
      </button>
     )}

     {shortcutsSlot&&(
      <>
       <h3>快捷键</h3>
       {shortcutsSlot}
      </>
     )}
    </div>
   )}
  </div>
 );
}
