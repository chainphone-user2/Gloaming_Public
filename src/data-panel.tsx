import {useEffect,useRef,useState} from 'react';
import type {Session} from './core/models';
import type {Repository} from './data/repository';
import {Icon} from './icon';
import {Modal} from './modal';
import {DismissibleBanner} from './dismissible-notice';
import {RestoreReviewView} from './restore-review-view';
import {appendLog} from './services/app-log';
import {backupParts,defaultBackupParts,selectBackup,type BackupPart} from './services/backup-selection';
import {hasSessionArcData,hasSessionGuideData} from './services/director-arc-validation';
import {applyRestoreReview,inspectRestore,type RestoreReview} from './services/restore-review';
import {exportSnapshot,parseSnapshot,preflightSnapshot,type Snapshot} from './services/snapshot';

const legacyWritingKinds=new Set(['project','chapter','writingNote','writingAssistantMessage','writingAssistantMemory']);
const v4ExportParts:BackupPart[]=defaultBackupParts.filter(p=>p!=='writing'&&p!=='history');

const DEDICATED_SETTING_KEYS=new Set([
  'presetLibrary',
  'promptPreset',
  'preset',
  'workshopLibrary',
  'workshopScratchpad',
  'workshopCharacterDraft',
  'userGuideTags',
  'userPreferenceTags',
  'userCoreTemplates',
  'modelConfig',
  'modelProfiles',
  'activeModelProfile',
  'globalRoleProfiles',
  'ragConfig',
  'memoryRetrievalPolicy',
]);

function countWorkshopNotes(raw:unknown):number{
  if(typeof raw==='string')return raw.trim()?1:0;
  if(!raw||typeof raw!=='object')return 0;
  const obj=raw as Record<string,unknown>;
  if(Array.isArray(obj.notes)){
    return obj.notes.filter(item=>item&&typeof item==='object').length;
  }
  if(typeof obj.content==='string'&&obj.content.trim())return 1;
  return 0;
}

function hasWorkshopDraft(raw:unknown):boolean{
  if(!raw||typeof raw!=='object')return false;
  const obj=raw as Record<string,unknown>;
  return typeof obj.content==='string'&&obj.content.trim().length>0;
}

function detectAvailableParts(snapshot:Snapshot):BackupPart[]{
  const settings=snapshot.settings;
  return backupParts.filter(part=>{
    if(part.id==='settings'){
      const hasGeneralSettings=!!settings&&Object.keys(settings).some(k=>!DEDICATED_SETTING_KEYS.has(k)&&settings[k]!==undefined);
      return hasGeneralSettings||snapshot.records.some(r=>!r.deletedAt&&r.kind==='auxiliaryState');
    }
    if(part.id==='presets'){
      const lib=settings?.presetLibrary as {items?:unknown[]}|undefined;
      return Boolean((lib&&Array.isArray(lib.items)&&lib.items.length>0)||settings?.promptPreset||settings?.preset);
    }
    if(part.id==='workshop'){
      return Array.isArray(settings?.workshopLibrary)&&settings.workshopLibrary.length>0;
    }
    if(part.id==='workshopNotes'){
      return countWorkshopNotes(settings?.workshopScratchpad)>0||hasWorkshopDraft(settings?.workshopCharacterDraft);
    }
    if(part.id==='models'){
      return Boolean(
        settings?.modelConfig||
        (Array.isArray(settings?.modelProfiles)&&settings.modelProfiles.length>0)||
        settings?.activeModelProfile||
        settings?.globalRoleProfiles||
        settings?.ragConfig||
        settings?.memoryRetrievalPolicy
      );
    }
    if(part.id==='history')return snapshot.history.length>0;
    if(part.id==='guide'){
      return (Array.isArray(settings?.userGuideTags)&&settings.userGuideTags.length>0)
        ||(Array.isArray(settings?.userPreferenceTags)&&settings.userPreferenceTags.length>0)
        ||snapshot.records.some(r=>!r.deletedAt&&r.kind==='session'&&hasSessionGuideData(r));
    }
    if(part.id==='arc'){
      return (Array.isArray(settings?.userCoreTemplates)&&settings.userCoreTemplates.length>0)
        ||snapshot.records.some(r=>!r.deletedAt&&r.kind==='session'&&hasSessionArcData(r));
    }
    return snapshot.records.some(r=>!r.deletedAt&&(
      part.id==='character'&&r.kind==='character'||
      part.id==='persona'&&r.kind==='persona'||
      part.id==='world'&&(r.kind==='worldBook'||r.kind==='worldEntry')||
      part.id==='chat'&&(r.kind==='message'||r.kind==='session')||
      part.id==='summary'&&r.kind==='summary'||
      part.id==='memory'&&(r.kind==='memory'||r.kind==='message'&&r.specialMemory)||
      part.id==='scene'&&r.kind==='session'&&!!r.sceneState||
      part.id==='writing'&&(r.kind==='chapter'||r.kind==='project'||r.kind==='writingNote'||r.kind==='writingAssistantMessage'||r.kind==='writingAssistantMemory')
    ));
  }).map(p=>p.id);
}

function summarizeSnapshot(snapshot:Snapshot):string{
  const result=preflightSnapshot(snapshot);
  const kindNames:Record<string,string>={
    character:'人物卡',
    persona:'用户人设',
    worldBook:'世界书',
    worldEntry:'世界书条目',
    session:'会话',
    message:'消息',
    memory:'原生记忆',
    summary:'总结',
    project:'写作项目',
    chapter:'章节',
    writingNote:'写作便签',
    writingAssistantMessage:'助手消息',
    writingAssistantMemory:'助手记忆',
  };
  const summary=Object.entries(result.byKind)
    .map(([kind,count])=>`${kindNames[kind]??kind} ${count}`)
    .join('、');

  const liveSessions=snapshot.records.filter((r):r is Session=>!r.deletedAt&&r.kind==='session');
  const guideSessions=liveSessions.filter(hasSessionGuideData).length;
  const guideTags=Array.isArray(snapshot.settings?.userGuideTags)?snapshot.settings.userGuideTags.length:0;
  const arcSessions=liveSessions.filter(hasSessionArcData).length;
  const arcEvents=liveSessions.reduce((sum,s)=>sum+(s.arc?.events.length??0),0);
  const coreTemplates=Array.isArray(snapshot.settings?.userCoreTemplates)?snapshot.settings.userCoreTemplates.length:0;
  const presetLib=snapshot.settings?.presetLibrary as {items?:unknown[]}|undefined;
  const presetCount=Array.isArray(presetLib?.items)?presetLib.items.length:(snapshot.settings?.promptPreset||snapshot.settings?.preset?1:0);
  const workshopCount=Array.isArray(snapshot.settings?.workshopLibrary)?snapshot.settings.workshopLibrary.length:0;
  const workshopNoteCount=countWorkshopNotes(snapshot.settings?.workshopScratchpad);
  const workshopDraftFlag=hasWorkshopDraft(snapshot.settings?.workshopCharacterDraft);
  const modelProfileCount=Array.isArray(snapshot.settings?.modelProfiles)?snapshot.settings.modelProfiles.length:0;
  const hasModelConfig=Boolean(snapshot.settings?.modelConfig||modelProfileCount||snapshot.settings?.ragConfig||snapshot.settings?.memoryRetrievalPolicy);

  const extras:string[]=[];
  if(presetCount)extras.push(`预设库 ${presetCount} 套`);
  if(workshopCount)extras.push(`工坊资料 ${workshopCount} 份`);
  if(workshopNoteCount||workshopDraftFlag){
    extras.push(`工坊标签 ${workshopNoteCount} 张${workshopDraftFlag?' + 人物草稿':''}`);
  }
  if(hasModelConfig){
    extras.push(`模型配置${modelProfileCount?` ${modelProfileCount} 组`:''}`);
  }
  if(guideSessions||guideTags){
    extras.push(`导演小纸条 ${guideTags} 张 / ${guideSessions} 会话`);
  }
  if(arcSessions||coreTemplates){
    extras.push(`角色心境与成长 ${arcSessions} 会话${arcEvents?`（${arcEvents} 成长节点）`:''}${coreTemplates?` / ${coreTemplates} 模板`:''}`);
  }
  if(result.history)extras.push(`写作历史 ${result.history}`);

  const segments=[summary||'无主体记录',...extras,`预检 ${(result.bytes/1024/1024).toFixed(2)}MB，活跃 ${result.activeRecords} 条`];
  if(result.warnings.length)segments.push(`警告：${result.warnings.join('、')}`);
  return segments.join('；');
}

export function DataPanel({repository,onChanged,onClose}:{repository:Repository;onChanged:()=>Promise<void>;onClose:()=>void}){
  const legacyAutoSelected=useRef(false);
  const [review,Review]=useState<RestoreReview>();
  const [confirmed,Confirmed]=useState(false);
  const [hasLegacyWriting,setHasLegacyWriting]=useState(false);
  const [selected,Select]=useState<BackupPart[]>([...v4ExportParts]);
  const [restore,Restore]=useState<BackupPart[]>([]);
  const [source,Source]=useState<Snapshot|null>(null);
  const [pending,P]=useState<Snapshot|null>(null);
  const [busy,B]=useState(false);
  const [status,S]=useState('');
  const [preview,Preview]=useState<ReturnType<typeof selectBackup>|null>(null);
  const [conflicts,Conflicts]=useState(0);

  useEffect(()=>{
    let live=true;
    const loadMeta=()=>{
      void Promise.all([repository.list(),repository.history()]).then(([records,history])=>{
        if(!live)return;
        const found=history.length>0||records.some(r=>!r.deletedAt&&legacyWritingKinds.has(r.kind));
        setHasLegacyWriting(found);
        if(found&&!legacyAutoSelected.current){
          legacyAutoSelected.current=true;
          Select(prev=>[...new Set([...prev,'writing','history'])] as BackupPart[]);
        }
      }).catch(()=>{});
    };
    loadMeta();
    const offChange=repository.onChange(loadMeta);
    return()=>{live=false;offChange();};
  },[repository]);

  async function action(fn:()=>Promise<void>){
    B(true);
    try{
      await fn();
    }catch(e){
      Confirmed(false);
      appendLog({level:'error',event:'backup.failed',message:String(e)});
      S(e instanceof Error?e.message:'操作失败');
    }finally{
      B(false);
    }
  }

  function choices(
    value:BackupPart[],
    set:(parts:BackupPart[])=>void,
    available:readonly BackupPart[]=defaultBackupParts,
    visibleParts:readonly (typeof backupParts[number])[]=backupParts
  ){
    return (
      <div className="backup-choices">
        <div className="choice-actions">
          <button type="button" disabled={busy} onClick={()=>set([...available])}>全选</button>
          <button type="button" disabled={busy} onClick={()=>set([])}>全不选</button>
          <button type="button" disabled={busy} onClick={()=>set(defaultBackupParts.filter(p=>available.includes(p)))}>恢复默认</button>
        </div>
        {visibleParts.map(part=>(
          <label key={part.id}>
            <input
              type="checkbox"
              disabled={busy||!available.includes(part.id)}
              checked={value.includes(part.id)}
              onChange={e=>set(e.target.checked?[...value,part.id]:value.filter(p=>p!==part.id))}
            />
            {part.label}{!available.includes(part.id)?'（文件不包含）':''}
          </label>
        ))}
      </div>
    );
  }

  const available:BackupPart[]=pending?detectAvailableParts(pending):[];
  const restoredPreview=pending?selectBackup(pending,restore):null;
  const effectiveExportParts:BackupPart[]=!hasLegacyWriting&&v4ExportParts.every(p=>selected.includes(p))?defaultBackupParts:selected;

  return (
    <Modal label="资料导出与恢复" onClose={()=>{if(!busy)onClose();}}>
      <div className="heading">
        <div>
          <small>数据备份</small>
          <h2>资料导出与恢复</h2>
        </div>
        <button type="button" className="icon-close-btn" aria-label="关闭" disabled={busy} onClick={onClose}>
          <Icon name="close"/>
        </button>
      </div>

      <p className="hint">
        API Key 绝不进入备份；本地语义检索向量索引不随备份保存，恢复后按需在本地重建即可。相同身份且内容未变的资料会复用原记录；缺失或冲突资料会新增并在名称后标记“（恢复）”，从不覆盖已有资料。
      </p>

      <h3>自定义备份范围</h3>
      {choices(
        selected,
        parts=>{Select(parts);Preview(null);},
        hasLegacyWriting?defaultBackupParts:v4ExportParts,
        hasLegacyWriting?backupParts:backupParts.filter(p=>p.id!=='writing'&&p.id!=='history')
      )}

      <button
        type="button"
        disabled={busy||!selected.length}
        onClick={()=>void action(async()=>{
          const snapshot=await exportSnapshot(repository);
          Source(snapshot);
          Preview(selectBackup(snapshot,effectiveExportParts));
        })}
      >
        预览备份范围
      </button>

      {preview&&source&&(
        <section className="inline-panel">
          <h3>将导出的实际内容</h3>
          <p>{selected.map(id=>backupParts.find(p=>p.id===id)?.label).join('、')}</p>
          <p>{summarizeSnapshot(preview.snapshot)}</p>
          <p className="hint">
            另外带入 {preview.dependencies} 条依赖记录，例如摘要的原始来源消息或绑定角色。不会因此打包该角色的其他聊天。
          </p>
          <button
            type="button"
            disabled={busy}
            onClick={()=>void action(async()=>{
              const latest=selectBackup(await exportSnapshot(repository),effectiveExportParts);
              if(JSON.stringify(latest.snapshot)!==JSON.stringify(preview.snapshot)){
                Preview(latest);
                S('资料已变化，请检查更新后的预览，再次点击确认导出');
                return;
              }
              const url=URL.createObjectURL(new Blob([JSON.stringify(preview.snapshot)],{type:'application/json'}));
              const link=document.createElement('a');
              link.href=url;
              link.download='暮间剧场资料_'+new Date().toISOString().slice(0,10)+'.json';
              link.click();
              setTimeout(()=>URL.revokeObjectURL(url),1000);
              appendLog({
                level:'success',
                event:'backup.export',
                message:'资料已交给浏览器下载',
                meta:{selection:selected},
              });
              S('已交给浏览器下载，请确认文件保存');
            })}
          >
            确认导出所选资料
          </button>
        </section>
      )}

      <h3>导入与恢复</h3>
      <label className="file-button">
        选择恢复文件
        <input
          hidden
          type="file"
          accept=".json"
          disabled={busy}
          onChange={async e=>{
            const file=e.target.files?.[0];
            e.target.value='';
            P(null);
            Review(undefined);
            Confirmed(false);
            if(!file)return;
            await action(async()=>{
              if(file.size>100*1024*1024)throw Error('文件超过100MB');
              const snapshot=parseSnapshot(JSON.parse(await file.text()));
              const detected=detectAvailableParts(snapshot);
              P(snapshot);
              Restore(detected);
              Review(undefined);
              Confirmed(false);
              const current=await repository.list();
              Conflicts(snapshot.records.filter(r=>current.some(c=>!c.deletedAt&&(
                c.id===r.id||
                c.kind===r.kind&&(
                  ('name'in c&&'name'in r&&c.name===r.name)||
                  ('title'in c&&'title'in r&&c.title===r.title)
                )
              ))).length);
              S('文件已读取，请核对要恢复的范围');
            });
          }}
        />
      </label>

      {pending&&restoredPreview&&(
        <section className="inline-panel">
          <h3>文件实际包含</h3>
          <p>{summarizeSnapshot(pending)}</p>
          <p>同身份或同名资料 {conflicts} 条：相同资料复用；冲突资料另存为（恢复），现有资料保留。</p>
          {choices(
            restore,
            parts=>{Restore(parts);Review(undefined);Confirmed(false);},
            available
          )}

          <h3>所选恢复预览</h3>
          <p>{summarizeSnapshot({...restoredPreview.snapshot,vectorIndexBackup:undefined})}</p>
          <p className="hint">
            其中依赖补入 {restoredPreview.dependencies} 条。模型配置/预设库/工坊资料会安全合并且不复用本机 Key，也不切换当前聊天模型。摘要/场景需要来源原文，选择这些资料会一并带入相应消息。
          </p>

          {review&&(
            <>
              <RestoreReviewView review={review}/>
              <button
                type="button"
                disabled={busy}
                onClick={()=>void action(async()=>{
                  Confirmed(false);
                  Review(await inspectRestore(repository,restoredPreview.snapshot,{includeVectorIndex:false}));
                  S('恢复映射已重新检查，尚未写入');
                })}
              >
                重新检查恢复映射
              </button>
              <label>
                <input
                  aria-label="确认恢复检查结果"
                  type="checkbox"
                  checked={confirmed}
                  disabled={busy}
                  onChange={e=>Confirmed(e.target.checked)}
                />
                已核对身份映射、来源缺失及不能转换项；缺失来源不会获得原生记忆权限
              </label>
            </>
          )}

          <div className="inline-actions-row">
            <button
              type="button"
              disabled={busy||!restore.length||(!!review&&(!confirmed||!review.canApply))}
              onClick={()=>void action(async()=>{
                if(!review){
                  const checked=await inspectRestore(repository,restoredPreview.snapshot,{includeVectorIndex:false});
                  Review(checked);
                  Confirmed(false);
                  S('恢复检查已生成，请核对身份映射及待处理项；尚未写入');
                  return;
                }
                const result=await applyRestoreReview(repository,review,confirmed);
                await onChanged();
                const settingsTotal=(result.settingsCreated??0)+(result.settingsReused??0)+(result.settingsSkipped??0);
                appendLog({
                  level:'success',
                  event:'backup.restore',
                  message:'资料恢复完成',
                  meta:{records:result.created,identical:result.reused,skipped:result.skipped,settingsCreated:result.settingsCreated,settingsReused:result.settingsReused,settingsSkipped:result.settingsSkipped},
                });
                P(null);
                Review(undefined);
                Confirmed(false);
                const settingsNote=settingsTotal>0?`；库与配置项新增 ${result.settingsCreated}、复用 ${result.settingsReused}${result.settingsSkipped?`、跳过 ${result.settingsSkipped}`:''}`:'';
                S(`恢复完成：主体记录新增 ${result.created} 条，复用相同资料 ${result.reused} 条，跳过孤立资料 ${result.skipped} 条${settingsNote}；如需语义检索请在本地重建索引。`);
              })}
            >
              {review?'确认恢复副本':'检查恢复映射'}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={()=>{P(null);Review(undefined);Confirmed(false);}}
            >
              取消
            </button>
          </div>
        </section>
      )}

      <DismissibleBanner kind="status" message={status} onDismiss={()=>S('')}/>
    </Modal>
  );
}
