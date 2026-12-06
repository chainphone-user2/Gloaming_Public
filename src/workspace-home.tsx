import {useEffect,useLayoutEffect,useMemo,useRef,useState,type CSSProperties,type MutableRefObject,type ReactNode,type RefObject} from 'react';
import {createPortal} from 'react-dom';
import type {Character,Session,Message,Persona,RecordEntity,WorldBook} from './core/models';
import {Icon} from './icon';
import {DismissibleBanner} from './dismissible-notice';
import {hasOpenModal} from './modal';
import {stepHomeTab} from './services/swipe-gesture';
import {useEdgeBackSwipe,useHomeTabSwipe} from './use-swipe-navigation';
import {downloadCharacter} from './services/card-export';
import {getDisplayMediaUrl} from './services/blob-store';
import {type EffectiveUiMode,type UiModePreference} from './ui-mode';

type Mode='chat';
export type LeftNavTab='contacts'|'models'|'presets'|'memory'|'settings';
type ContactFilter='all'|'single'|'group'|'starred';
type RightTab='sessions'|'profile';

interface Props {
 sessionId?:string;
 generatingSessionId?:string;
 active?:boolean;
 children?:ReactNode;
 info?:ReactNode;
 infoActions?:ReactNode;
 mode:Mode;
 characterId:string;
 disabled:boolean;
 activePersona?:Persona;
 leftTab?:LeftNavTab;
 onLeftTabChange?:(tab:LeftNavTab)=>void;
 leftPanelContent?:ReactNode;
 mobileMemoryContent?:ReactNode;
 mobileWorkshopContent?:ReactNode;
 onSelectCharacter:(character:Character)=>boolean;
 onLeaveSession?:(preserve?:boolean)=>void;
 onReturnToSession?:()=>void;
 messages:Message[];
 characters:Character[];
 sessions:Session[];
 worldBooks?:WorldBook[];
 records?:RecordEntity[];
 personas?:Persona[];
 presetOptions?:Array<{id:string;name:string}>;
 modelProfileOptions?:Array<{id:string;name:string;model:string}>;
 onOpenSession:(session:Session)=>boolean;
 onNewCharacter:()=>void;
 onImportCharacter:(file?:File)=>void;
 onNewSession:(character?:Character,initialType?:'main'|'quick'|'theatre')=>void;
 onNewGroupSession?:()=>void;
 onForkSessionToGroup?:(session:Session)=>void;
 onImportSession?:(character:Character)=>void;
 onEditSession?:(session:Session)=>void;
 onRenameSession?:(session:Session,title:string)=>Promise<boolean>;
 onTogglePinSession?:(session:Session)=>Promise<boolean>;
 onExportSessionJsonl?:(session:Session)=>Promise<void>;
 onExportSessionFullJsonl?:(session:Session)=>Promise<void>;
 onDeleteSession?:(session:Session)=>Promise<boolean>;
 onEditCharacter:(character:Character)=>void;
 onQuickSaveCharacter?:(character:Character)=>Promise<boolean>;
 onDuplicateCharacter?:(character:Character)=>Promise<boolean>;
 onDeleteCharacter?:(character:Character)=>void|Promise<boolean>;
 onSettings:()=>void;
 onAppearance:()=>void;
 onPresets:()=>void;
 onWorld:()=>void;
 onPersona:()=>void;
 onLogs:()=>void;
 onManage:()=>void;
 onOpenMemoryPanel?:()=>void;
 onOpenPsychologyPanel?:()=>void;
 onOpenDataPanel?:()=>void;
 onOpenSyncPanel?:()=>void;
 onOpenStoragePanel?:()=>void;
 onOpenHelp?:()=>void;
 onOpenWorkshop?:()=>void;
 onOpenWorkshopLibrary?:()=>void;
 onOpenDirectorNotes?:()=>void;
 sessionFilterSlot?:ReactNode;
 uiModePreference?:UiModePreference;
 effectiveUiMode?:EffectiveUiMode;
 onChangeUiMode?:(next:UiModePreference)=>void;
 mobileNavHidden?:boolean;
 mobileNavGuardUntil?:RefObject<number>;
 mobileCharacterDetailTick?:number;
 mobileBackHandlerRef?:MutableRefObject<(()=>boolean)|null>;
}

export function WorkspaceHome(props:Props){
 const [mobileViewport,MobileViewport]=useState(()=>window.matchMedia('(max-width:700px)').matches);
 useEffect(()=>{const media=window.matchMedia('(max-width:700px)'),change=()=>MobileViewport(media.matches);media.addEventListener('change',change);return()=>media.removeEventListener('change',change);},[]);
 const [query,Query]=useState('');
 const [contactFilter,ContactFilter]=useState<ContactFilter>('all');
 const [starredIds,StarredIds]=useState<string[]>(()=>{
  try{const raw=localStorage.getItem('workbench.starredCharacters');return raw?JSON.parse(raw):[];}catch{return [];}
 });
 const [internalLeftTab,InternalLeftTab]=useState<LeftNavTab>('contacts');
 const leftTab=props.leftTab??internalLeftTab;
 const setLeftTab=(next:LeftNavTab)=>{
  InternalLeftTab(next);
  props.onLeftTabChange?.(next);
 };

 const [rightTab,RightTab]=useState<RightTab>('sessions');
 const [listOpen,ListOpen]=useState(false);
 const [infoOpen,InfoOpen]=useState(false);
 const [leftCollapsed,LeftCollapsed]=useState(false);
 const [rightCollapsed,RightCollapsed]=useState(false);
 const [leftWidth,LeftWidth]=useState(296);
 const [rightWidth,RightWidth]=useState(296);
 const [mobilePage,MobilePage]=useState<'home'|'detail'>('home');
 const [mobileTab,MobileTab]=useState<'contacts'|'workshop'|'resources'|'memory'|'settings'>('contacts');
 const [workshopMounted,setWorkshopMounted]=useState(false);
 useEffect(()=>{if(mobileTab==='workshop')setWorkshopMounted(true);},[mobileTab]);
 const [exportDialog,ExportDialog]=useState(false);
 const [bindingDialog,BindingDialog]=useState<'preset'|'model'|null>(null);
 const [renamingChar,RenamingChar]=useState<string|null>(null);
 const [sessionMenuId,SessionMenuId]=useState<string|null>(null);
 const sessionMenuAnchorRef=useRef<HTMLButtonElement|null>(null);
 const sessionMenuPanelRef=useRef<HTMLDivElement|null>(null);
 const [sessionMenuStyle,setSessionMenuStyle]=useState<CSSProperties>({position:'fixed',top:12,left:12,zIndex:1600,maxHeight:320});
 useLayoutEffect(()=>{
  if(!sessionMenuId)return;
  const compute=()=>{
   const rect=sessionMenuAnchorRef.current?.getBoundingClientRect();
   if(!rect)return;
   const vv=window.visualViewport;
   const vw=vv?.width??window.innerWidth;
   const vh=vv?.height??window.innerHeight;
   const vTop=vv?.offsetTop??0;
   const bottomSafe=mobileViewport&&!props.mobileNavHidden?68:12;
   const margin=12;
   const panelEl=sessionMenuPanelRef.current;
   const menuWidth=Math.min(200,Math.max(168,panelEl?.offsetWidth||180),vw-margin*2);
   const measuredHeight=panelEl?.scrollHeight||panelEl?.getBoundingClientRect().height||220;
   const available=Math.max(120,Math.floor(vh-margin-bottomSafe));
   const height=Math.min(measuredHeight,available);
   const spaceBelow=vTop+vh-bottomSafe-rect.bottom-4;
   const spaceAbove=rect.top-vTop-margin-4;
   let top:number;
   let maxHeight=available;
   if(spaceBelow>=height||spaceBelow>=spaceAbove){
    top=Math.max(vTop+margin,Math.min(rect.bottom+4,vTop+vh-bottomSafe-height));
    maxHeight=Math.min(available,Math.max(120,Math.floor(vTop+vh-bottomSafe-top)));
   }else{
    top=Math.max(vTop+margin,rect.top-height-4);
    maxHeight=Math.min(available,Math.max(120,Math.floor(rect.top-top-4)));
   }
   const left=Math.max(margin,Math.min(rect.right-menuWidth,vw-menuWidth-margin));
   setSessionMenuStyle({position:'fixed',top,left,right:'auto',bottom:'auto',minWidth:menuWidth,maxHeight,overflowY:'auto',zIndex:1600});
  };
  compute();
  const raf=requestAnimationFrame(compute);
  const onScroll=(event:Event)=>{if(!sessionMenuPanelRef.current?.contains(event.target as Node))SessionMenuId(null);};
  window.addEventListener('resize',compute);
  window.visualViewport?.addEventListener('resize',compute);
  window.addEventListener('scroll',onScroll,true);
  return()=>{
   cancelAnimationFrame(raf);
   window.removeEventListener('resize',compute);
   window.visualViewport?.removeEventListener('resize',compute);
   window.removeEventListener('scroll',onScroll,true);
  };
 },[sessionMenuId,mobileViewport,props.mobileNavHidden]);
 useEffect(()=>{
  if(!sessionMenuId)return;
  const onPointerDown=(e:PointerEvent)=>{
   const target=e.target as Node;
   if(!sessionMenuAnchorRef.current?.contains(target)&&!sessionMenuPanelRef.current?.contains(target))SessionMenuId(null);
  };
  const onKey=(e:KeyboardEvent)=>{if(e.key==='Escape')SessionMenuId(null);};
  document.addEventListener('pointerdown',onPointerDown);
  document.addEventListener('keydown',onKey);
  return()=>{
   document.removeEventListener('pointerdown',onPointerDown);
   document.removeEventListener('keydown',onKey);
  };
 },[sessionMenuId]);
 const [plannedNotice,PlannedNotice]=useState('');
 const centerRef=useRef<HTMLElement>(null);
 const mobileHomeShellRef=useRef<HTMLDivElement>(null);

 useEffect(()=>{RenamingChar(null);ExportDialog(false);BindingDialog(null);},[props.characterId,props.active,props.mode,mobilePage,mobileTab,leftTab]);

 const hasMobileWorkshop=Boolean(props.mobileWorkshopContent||props.onOpenWorkshop);
 const mobileTabs=useMemo(()=>hasMobileWorkshop
  ?(['contacts','workshop','resources','memory','settings'] as const)
  :(['contacts','resources','memory','settings'] as const),
 [hasMobileWorkshop]);

 const mobileBackRef=props.mobileBackHandlerRef;
 useLayoutEffect(()=>{
  if(!mobileBackRef)return;
  mobileBackRef.current=()=>{
   if(sessionMenuId){
    SessionMenuId(null);
    return true;
   }
   if(props.active&&props.onLeaveSession){
    MobileTab('contacts');
    MobilePage('home');
    props.onLeaveSession(true);
    return true;
   }
   if(mobileViewport&&mobileTab==='contacts'&&mobilePage==='detail'){
    MobilePage('home');
    return true;
   }
   if(mobileViewport&&mobileTab!=='contacts'){
    MobileTab('contacts');
    MobilePage('home');
    return true;
   }
   if(!mobileViewport&&(listOpen||infoOpen)){
    ListOpen(false);
    InfoOpen(false);
    return true;
   }
   return false;
  };
  return()=>{
   mobileBackRef.current=null;
  };
 },[mobileBackRef,sessionMenuId,props.active,props.onLeaveSession,mobileViewport,mobileTab,mobilePage,listOpen,infoOpen]);

 const canEdgeBack=Boolean(props.active&&props.onLeaveSession)||(mobileViewport&&mobileTab==='contacts'&&mobilePage==='detail');
 const edgeBackCue=useEdgeBackSwipe({
  enabled:canEdgeBack,
  targetRef:centerRef,
  slideSelector:':scope > .conversation, :scope > .mobile-chat-shell > .mobile-detail-body',
  canTrigger:()=>!hasOpenModal()&&!props.disabled,
  onBack:()=>{
   if(hasOpenModal()||props.disabled)return;
   if(props.active&&props.onLeaveSession){
    MobileTab('contacts');
    MobilePage('home');
    props.onLeaveSession(true);
    return;
   }
   if(mobileViewport&&mobileTab==='contacts'&&mobilePage==='detail'){
    MobilePage('home');
   }
  },
 });

 useHomeTabSwipe({
  enabled:mobileViewport&&!props.active&&!(mobileTab==='contacts'&&mobilePage==='detail'),
  containerRef:mobileHomeShellRef,
  canStep:delta=>!hasOpenModal()&&!props.disabled&&Boolean(stepHomeTab(mobileTabs,mobileTab,delta)),
  onStep:delta=>{
   if(hasOpenModal()||props.disabled)return;
   const next=stepHomeTab(mobileTabs,mobileTab,delta);
   if(!next)return;
   if(next==='workshop'&&!props.mobileWorkshopContent&&props.onOpenWorkshop){
    props.onOpenWorkshop();
    return;
   }
   MobileTab(next);
  },
 });

 const longPressTimer=useRef<ReturnType<typeof setTimeout>|null>(null);
 useEffect(()=>()=>{if(longPressTimer.current)clearTimeout(longPressTimer.current);},[]);

 useEffect(()=>{
  try{localStorage.setItem('workbench.starredCharacters',JSON.stringify(starredIds));}catch{}
 },[starredIds]);

 useEffect(()=>{
  if(props.mode==='chat'&&props.active){
   ListOpen(false);InfoOpen(false);
  }
 },[props.mode,props.active,props.sessionId]);

 useEffect(()=>{
  if(props.mobileCharacterDetailTick&&props.mode==='chat'&&props.characterId){
   MobileTab('contacts');
   MobilePage('detail');
   RightTab('profile');
   ListOpen(false);
  }
 },[props.mobileCharacterDetailTick]);

 const character=props.characters.find(item=>item.id===props.characterId);
 const latest=useMemo(()=>{
  const result=new Map<string,Message>();
  for(const message of props.messages){
   const old=result.get(message.sessionId);
   if(!old||(message.createdAt??message.updatedAt)>(old.createdAt??old.updatedAt))result.set(message.sessionId,message);
  }
  return result;
 },[props.messages]);

 const sessions=useMemo(()=>{
  const effectiveTs=(s:Session)=>{
   const msg=latest.get(s.id);
   const msgTs=msg?(msg.createdAt??msg.updatedAt):'';
   return msgTs&&msgTs.localeCompare(s.updatedAt)>0?msgTs:s.updatedAt;
  };
  return props.sessions
   .filter(item=>!item.isGroup&&item.characterId===props.characterId)
   .sort((first,second)=>Number(!!second.pinned)-Number(!!first.pinned)||effectiveTs(second).localeCompare(effectiveTs(first)));
 },[props.sessions,props.characterId,latest]);

 const charById=useMemo(()=>new Map(props.characters.map(c=>[c.id,c])),[props.characters]);
 const generatingSession=useMemo(()=>props.generatingSessionId?props.sessions.find(s=>s.id===props.generatingSessionId):undefined,[props.sessions,props.generatingSessionId]);
 const generatingCharacterId=generatingSession&&!generatingSession.isGroup?generatingSession.characterId:undefined;

 const groupSessions=useMemo(()=>{
  const effectiveTs=(s:Session)=>{
   const msg=latest.get(s.id);
   const msgTs=msg?(msg.createdAt??msg.updatedAt):'';
   return msgTs&&msgTs.localeCompare(s.updatedAt)>0?msgTs:s.updatedAt;
  };
  const q=query.trim().toLowerCase();
  return props.sessions
   .filter(item=>Boolean(item.isGroup&&item.groupConfig?.members?.length))
   .filter(item=>{
    if(!q)return true;
    if(item.title.toLowerCase().includes(q))return true;
    return (item.groupConfig?.members??[]).some(m=>charById.get(m.characterId)?.name.toLowerCase().includes(q));
   })
   .sort((first,second)=>Number(!!second.pinned)-Number(!!first.pinned)||effectiveTs(second).localeCompare(effectiveTs(first)));
 },[props.sessions,latest,query,charById]);

 const characterSessionMeta=useMemo(()=>{
  const map=new Map<string,{count:number;latestMsg?:Message}>();
  for(const s of props.sessions){
   if(s.isGroup)continue;
   const prev=map.get(s.characterId)??{count:0};
   prev.count+=1;
   const msg=latest.get(s.id);
   if(msg&&(!prev.latestMsg||(msg.createdAt??msg.updatedAt).localeCompare(prev.latestMsg.createdAt??prev.latestMsg.updatedAt)>0)){
    prev.latestMsg=msg;
   }
   map.set(s.characterId,prev);
  }
  return map;
 },[props.sessions,latest]);

 const filteredCharacters=useMemo(()=>{
  if(contactFilter==='group')return [];
  const q=query.trim().toLowerCase();
  const list=props.characters.filter(item=>{
   if(contactFilter==='starred'&&!starredIds.includes(item.id))return false;
   if(q&&!item.name.toLowerCase().includes(q))return false;
   return true;
  });
  return [...list].sort((a,b)=>{
   const sa=starredIds.includes(a.id)?1:0,sb=starredIds.includes(b.id)?1:0;
   if(sa!==sb)return sb-sa;
   return a.name.localeCompare(b.name,'zh-Hans-CN');
  });
 },[props.characters,query,contactFilter,starredIds]);

 function toggleStar(id:string){
  StarredIds(prev=>prev.includes(id)?prev.filter(x=>x!==id):[...prev,id]);
 }

 function openSession(session:Session){
  if(props.onOpenSession(session)){
   ListOpen(false);InfoOpen(false);
  }
 }

 function startResize(side:'left'|'right',startX:number){
  const initial=side==='left'?leftWidth:rightWidth;
  function move(ev:PointerEvent){
   const delta=side==='left'?ev.clientX-startX:startX-ev.clientX;
   const next=Math.max(220,Math.min(460,initial+delta));
   if(side==='left')LeftWidth(next);else RightWidth(next);
  }
  function up(){
   window.removeEventListener('pointermove',move);
   window.removeEventListener('pointerup',up);
  }
  window.addEventListener('pointermove',move);
  window.addEventListener('pointerup',up);
 }

 const gridStyle=({
  ['--left-col-width' as string]:leftCollapsed?'0px':`${leftWidth}px`,
  ['--right-col-width' as string]:rightCollapsed?'0px':`${rightWidth}px`,
 } as React.CSSProperties);

 const rootClasses=[
  'workbench-home',
  'mode-'+props.mode,
  props.active?'is-chat-active':'is-chat-home',
  listOpen?'list-open':'',
  infoOpen?'info-open':'',
  leftCollapsed?'left-collapsed':'',
  rightCollapsed?'right-collapsed':'',
  'mobile-page-'+mobilePage,
  'mobile-tab-'+mobileTab,
 ].filter(Boolean).join(' ');

 const renderContactList=(opts?:{hideHeader?:boolean})=>(
  <div className="contacts-demo-shell">
   {!opts?.hideHeader&&(
    <div className="home-list-top contacts-pane-head">
     <div className="contacts-pane-title">
      <h2>联系人</h2>
      <span className="contacts-count-meta">{props.characters.length}</span>
     </div>
     <div className="list-top-actions">
      <button type="button" disabled={props.disabled} className="icon-button" title="导入人物卡" aria-label="导入人物卡" onClick={()=>props.onImportCharacter()}>
       <Icon name="upload"/>
      </button>
      <button type="button" disabled={props.disabled} className="icon-button is-primary-icon" title="新建人物卡" aria-label="新建人物卡" onClick={props.onNewCharacter}>
       <Icon name="plus"/>
      </button>
     </div>
    </div>
   )}

   <div className="contacts-search-field">
    <Icon name="search" className="contacts-search-icon"/>
    <input
     aria-label="搜索角色"
     value={query}
     onChange={event=>Query(event.target.value)}
     placeholder="搜索联系人…"
    />
    {query&&(
     <button type="button" className="contacts-search-clear" aria-label="清空搜索" onClick={()=>Query('')}>
      <Icon name="close"/>
     </button>
    )}
   </div>

   {props.sessionFilterSlot??(
    <div className="contacts-segmented-filter" role="tablist" aria-label="联系人分类">
     {([
      ['all','全部'],
      ['single','单人'],
      ['group','群聊'],
      ['starred','收藏'],
     ] as const).map(([key,label])=>(
      <button
       key={key}
       type="button"
       role="tab"
       aria-selected={contactFilter===key}
       className={contactFilter===key?'is-active':''}
       onClick={()=>ContactFilter(key)}
      >
       {label}
      </button>
     ))}
    </div>
   )}

   {contactFilter==='group'?(
    <div className="character-filter contacts-list group-contacts-list">
     <div className="group-list-toolbar">
      <button
       type="button"
       className="btn-primary group-new-cta"
       disabled={props.disabled||props.characters.length<2}
       title={props.characters.length<2?'至少需要 2 张人物卡才能创建群聊':'新建多角色群聊'}
       onClick={()=>props.onNewGroupSession?.()}
      >
       <Icon name="plus"/> 新建群聊
      </button>
     </div>
     {groupSessions.map(group=>{
      const memberConfigs=group.groupConfig?.members??[];
      const memberChars=memberConfigs.map(m=>charById.get(m.characterId)).filter((c):c is Character=>Boolean(c));
      const latestMsg=latest.get(group.id);
      const previewPrefix=latestMsg?.speakerName?`${latestMsg.speakerName}：`:latestMsg?.role==='user'?'你：':'';
      const previewText=latestMsg?`${previewPrefix}${latestMsg.text.replace(/\s+/g,' ')}`.slice(0,56):`${memberChars.map(c=>c.name).join('、')||'尚未开始对话'}`;

      return (
       <button
        type="button"
        disabled={props.disabled}
        className={'contact-row group-contact-row'+(group.id===props.sessionId?' selected is-selected':'')+(group.id===props.generatingSessionId?' is-bg-generating':'')}
        key={group.id}
        onClick={()=>openSession(group)}
       >
        <span className="group-avatar-collage" aria-hidden="true">
         {memberChars.slice(0,4).map(c=>{
          const url=getDisplayMediaUrl(c.avatar);
          return url
           ?<img key={c.id} src={url} alt="" referrerPolicy="no-referrer"/>
           :<span key={c.id} className="group-collage-fallback">{c.name.slice(0,1)}</span>;
         })}
        </span>
        <span className="contact-row-main">
         <span className="contact-row-top">
          <b className="contact-row-name">{group.title}</b>
          <span className="contact-row-meta">
           {group.id===props.generatingSessionId&&<span className="session-generating-badge">生成中</span>}
           {group.pinned&&<Icon name="star" className="inline-star is-filled"/>}
           {memberConfigs.length} 人
          </span>
         </span>
         <small className="contact-row-preview">{previewText}</small>
        </span>
       </button>
      );
     })}
     {!groupSessions.length&&(
      <div className="contacts-empty-state">
       <p className="empty-note">
        {query?'没有找到匹配的群聊。':props.characters.length<2?'请先创建或导入至少 2 张人物卡，即可开启多角色群聊。':'还没有群聊，点击上方「新建群聊」邀请多位人物同台接力。'}
       </p>
      </div>
     )}
    </div>
   ):(
    <div className="character-filter contacts-list">
     {contactFilter==='all'&&groupSessions.length>0&&(
      <>
       {groupSessions.map(group=>{
        const memberConfigs=group.groupConfig?.members??[];
        const memberChars=memberConfigs.map(m=>charById.get(m.characterId)).filter((c):c is Character=>Boolean(c));
        const latestMsg=latest.get(group.id);
        const previewPrefix=latestMsg?.speakerName?`${latestMsg.speakerName}：`:latestMsg?.role==='user'?'你：':'';
        const previewText=latestMsg?`${previewPrefix}${latestMsg.text.replace(/\s+/g,' ')}`.slice(0,56):`${memberChars.map(c=>c.name).join('、')||'尚未开始对话'}`;
        return (
         <button
          type="button"
          disabled={props.disabled}
          className={'contact-row group-contact-row'+(group.id===props.sessionId?' selected is-selected':'')+(group.id===props.generatingSessionId?' is-bg-generating':'')}
          key={group.id}
          onClick={()=>openSession(group)}
         >
          <span className="group-avatar-collage" aria-hidden="true">
           {memberChars.slice(0,4).map(c=>{
            const url=getDisplayMediaUrl(c.avatar);
            return url
             ?<img key={c.id} src={url} alt="" referrerPolicy="no-referrer"/>
             :<span key={c.id} className="group-collage-fallback">{c.name.slice(0,1)}</span>;
           })}
          </span>
          <span className="contact-row-main">
           <span className="contact-row-top">
            <b className="contact-row-name">{group.title}</b>
            <span className="contact-row-meta">
             {group.id===props.generatingSessionId&&<span className="session-generating-badge">生成中</span>}
             群聊 · {memberConfigs.length}人
            </span>
           </span>
           <small className="contact-row-preview">{previewText}</small>
          </span>
         </button>
        );
       })}
      </>
     )}
     {filteredCharacters.map(item=>{
      const isStar=starredIds.includes(item.id);
      const meta=characterSessionMeta.get(item.id);
      const count=meta?.count??0;
      const latestMsg=meta?.latestMsg;
      const avatarUrl=getDisplayMediaUrl(item.avatar);
      const isCharGenerating=item.id===generatingCharacterId;

      return (
       <button
        type="button"
        disabled={props.disabled}
        className={'contact-row'+(item.id===props.characterId?' selected is-selected':'')+(isCharGenerating?' is-bg-generating':'')}
        key={item.id}
        onPointerDown={e=>{
         if(e.pointerType!=='touch')return;
         longPressTimer.current=setTimeout(()=>toggleStar(item.id),520);
        }}
        onPointerUp={()=>{if(longPressTimer.current){clearTimeout(longPressTimer.current);longPressTimer.current=null;}}}
        onPointerCancel={()=>{if(longPressTimer.current){clearTimeout(longPressTimer.current);longPressTimer.current=null;}}}
        onClick={()=>{
         if(props.onSelectCharacter(item)){
          RightTab('sessions');
          MobilePage('detail');
          if(typeof window!=='undefined'&&window.matchMedia('(max-width: 1150px)').matches&&window.matchMedia('(min-width: 701px)').matches){
           ListOpen(false);InfoOpen(true);
          }
         }
        }}
       >
        {avatarUrl
         ?<img className="contact-avatar" src={avatarUrl} alt="" referrerPolicy="no-referrer"/>
         :<span className="avatar-fallback contact-avatar">{item.name.slice(0,1)}</span>}
        <span className="contact-row-main">
         <span className="contact-row-top">
          <b className="contact-row-name">
           {item.name}
           {item.cardRole==='bard'&&<span className="status-tag" style={{marginLeft:6,fontWeight:400}}>游吟诗人</span>}
           {item.cardRole==='director'&&<span className="status-tag" style={{marginLeft:6,fontWeight:400}}>导演卡</span>}
          </b>
          <span className="contact-row-meta">
           {isCharGenerating&&<span className="session-generating-badge">生成中</span>}
           {isStar&&<Icon name="star" className="inline-star is-filled"/>}
           {count>0?`${count} 对话`:'新角色'}
          </span>
         </span>
         <small className="contact-row-preview">{latestMsg?latestMsg.text.replace(/\s+/g,' ').slice(0,56):'尚未开始对话'}</small>
        </span>
       </button>
      );
     })}
     {!filteredCharacters.length&&(
      <div className="contacts-empty-state">
       <p className="empty-note">{query?'没有找到匹配的联系人。':contactFilter==='starred'?'还没有收藏的联系人，长按或点星标可置顶。':'还没有联系人，点击右上角新建或导入。'}</p>
      </div>
     )}
    </div>
   )}
   <DismissibleBanner kind="status" message={plannedNotice} onDismiss={()=>PlannedNotice('')}/>
  </div>
 );

 const renderRightDetail=()=>(
  <>
   <div className="info-content">
    {props.mode==='chat'?(
     character?(
      <div className="right-profile-shell">
       {/* Mobile back button from Detail -> Contacts Home */}
       <div className="mobile-detail-topbar">
        <button type="button" className="mobile-back-btn" onClick={()=>MobilePage('home')} aria-label="返回联系人列表" title="返回联系人">
         <Icon name="back"/>
        </button>
        <span className="mobile-detail-title">联系人详情</span>
        <span style={{width:36}} aria-hidden="true"/>
       </div>

       <div className="profile-card">
        <button
         type="button"
         className="profile-avatar-btn"
         title="点击更换头像或编辑人物"
         onClick={()=>{RenamingChar(null);props.onEditCharacter(character);}}
        >
         <div className="profile-avatar">
          {getDisplayMediaUrl(character.avatar)?<img src={getDisplayMediaUrl(character.avatar)} alt={character.name}/>:character.name.slice(0,1)}
         </div>
        </button>

        {renamingChar!==null?(
         <div className="inline-rename-row">
          <input
           autoFocus
           aria-label="修改人物姓名"
           value={renamingChar}
           onChange={e=>RenamingChar(e.target.value)}
          />
          <button
           type="button"
           aria-label="保存姓名"
           className="confirm-yes"
           disabled={!renamingChar.trim()||props.disabled}
           onClick={async()=>{
            if(props.onQuickSaveCharacter&&await props.onQuickSaveCharacter({...character,name:renamingChar.trim()})){
             RenamingChar(null);
            }else if(!props.onQuickSaveCharacter){
             props.onEditCharacter(character);
             RenamingChar(null);
            }
           }}
          >
           <Icon name="check"/>
          </button>
          <button type="button" aria-label="取消修改姓名" className="confirm-no" onClick={()=>RenamingChar(null)}>
           <Icon name="close"/>
          </button>
         </div>
        ):(
         <button type="button" className="profile-name-btn" title="点击修改人物姓名" onClick={()=>RenamingChar(character.name)}>
          <h2>{character.name}</h2>
          {character.cardRole==='bard'&&<span className="status-tag">游吟诗人</span>}
          {character.cardRole==='director'&&<span className="status-tag">导演卡</span>}
         </button>
        )}

        {/* Functional Icons Row */}
        <div className="profile-icon-bar" aria-label="人物快捷操作">
         <button
          type="button"
          title={starredIds.includes(character.id)?'取消收藏置顶':'收藏置顶'}
          aria-label="收藏置顶"
          aria-pressed={starredIds.includes(character.id)}
          onClick={()=>toggleStar(character.id)}
         >
          <Icon name="star"/>
         </button>
         <button type="button" title="编辑人物卡" aria-label="编辑人物卡" onClick={()=>{RenamingChar(null);props.onEditCharacter(character);}}>
          <Icon name="edit"/>
         </button>
         <button
          type="button"
          title={character.presetId?`已绑定预设：${props.presetOptions?.find(p=>p.id===character.presetId)?.name??'已失效（跟随全局）'}`:'绑定预设'}
          aria-label="绑定预设"
          aria-pressed={!!character.presetId}
          onClick={()=>{ExportDialog(false);BindingDialog(v=>v==='preset'?null:'preset');}}
         >
          <Icon name="preset"/>
         </button>
         <button
          type="button"
          title={character.modelProfileId?`已绑定模型：${props.modelProfileOptions?.find(m=>m.id===character.modelProfileId)?.name??'已失效（跟随全局）'}`:'绑定模型'}
          aria-label="绑定模型"
          aria-pressed={!!character.modelProfileId}
          onClick={()=>{ExportDialog(false);BindingDialog(v=>v==='model'?null:'model');}}
         >
          <Icon name="api"/>
         </button>
         <button type="button" title="导出人物卡" aria-label="导出人物卡" onClick={()=>{BindingDialog(null);ExportDialog(v=>!v);}}>
          <Icon name="download"/>
         </button>
         <button
          type="button"
          title="复制人物卡"
          aria-label="复制人物卡"
          disabled={props.disabled}
          onClick={()=>void props.onDuplicateCharacter?.(character)}
         >
          <Icon name="copy"/>
         </button>
         <button
          type="button"
          title="删除人物卡"
          aria-label="删除人物卡"
          disabled={props.disabled}
          onClick={()=>{ExportDialog(false);BindingDialog(null);void props.onDeleteCharacter?.(character);}}
         >
          <Icon name="trash"/>
         </button>
        </div>

        {bindingDialog==='preset'&&(
         <div className="inline-panel export-choice-box">
          <small>人物卡绑定预设</small>
          <select
           aria-label="选择人物卡绑定预设"
           disabled={props.disabled}
           value={character.presetId??''}
           onChange={e=>{
            const nextId=e.target.value||null;
            void props.onQuickSaveCharacter?.({...character,presetId:nextId});
           }}
          >
           <option value="">跟随全局当前预设</option>
           {(props.presetOptions??[]).map(item=>(
            <option key={item.id} value={item.id}>{item.name}</option>
           ))}
          </select>
         </div>
        )}

        {bindingDialog==='model'&&(
         <div className="inline-panel export-choice-box">
          <small>人物卡绑定模型连接</small>
          <select
           aria-label="选择人物卡绑定模型连接"
           disabled={props.disabled}
           value={character.modelProfileId??''}
           onChange={e=>{
            const nextId=e.target.value||null;
            void props.onQuickSaveCharacter?.({...character,modelProfileId:nextId});
           }}
          >
           <option value="">跟随全局当前模型</option>
           {(props.modelProfileOptions??[]).map(item=>(
            <option key={item.id} value={item.id}>{item.name}（{item.model}）</option>
           ))}
          </select>
         </div>
        )}

        {exportDialog&&(
         <div className="inline-panel export-choice-box">
          <small>导出人物卡格式</small>
          <div className="inline-actions-row">
           <button type="button" onClick={()=>{downloadCharacter(character,[],false);ExportDialog(false);}}>仅人物卡</button>
           <button type="button" onClick={()=>{downloadCharacter(character,props.records??props.worldBooks??[],true);ExportDialog(false);}}>含主世界书</button>
          </div>
         </div>
        )}

        {/* 2-State Navigation Tabs */}
        <div className="profile-tabs segmented-tabs" role="tablist" aria-label="人物详情视图">
         <button type="button" role="tab" aria-selected={rightTab==='sessions'} onClick={()=>RightTab('sessions')}>对话列表</button>
         <button type="button" role="tab" aria-selected={rightTab==='profile'} onClick={()=>RightTab('profile')}>角色资料</button>
        </div>
       </div>

       {/* Independent scrolling lower detail area */}
       <div className="right-detail-scroll">
        {rightTab==='sessions'&&(
         <section className="character-sessions" aria-label="当前人物对话列表">
          <div className="session-list-toolbar" aria-label="对话列表操作">
           <button
            type="button"
            className="session-new-btn"
            disabled={props.disabled}
            title="新建对话"
            aria-label="新建对话"
            onClick={()=>props.onNewSession(character)}
           >
            <Icon name="plus"/> 新建对话
           </button>
           {props.onImportSession&&(
            <button
             type="button"
             className="session-toolbar-icon-btn"
             disabled={props.disabled}
             title="导入对话"
             aria-label="导入对话"
             onClick={()=>props.onImportSession?.(character)}
            >
             <Icon name="upload"/>
            </button>
           )}
          </div>
          <div className="session-list">
           {sessions.map(session=>{
            const last=latest.get(session.id);
            const activeSession=session.id===props.sessionId;
            const sessionGenerating=session.id===props.generatingSessionId;
            const menuOpen=sessionMenuId===session.id;
            const metaLabels=[
             session.conversationType==='main'?'主线':null,
             session.branchState&&session.branchState!=='active'?(session.branchState==='ended'?'已结束':'已归档'):null,
            ].filter((x):x is string=>Boolean(x));
            return (
             <div className={'session-row-wrap'+(activeSession?' is-active':'')+(sessionGenerating?' is-bg-generating':'')} key={session.id}>
              <button
               type="button"
               disabled={props.disabled}
               className={'session-row'+(activeSession?' is-active':'')}
               onClick={()=>{SessionMenuId(null);openSession(session);}}
              >
               <span>
                <span className="session-row-head">
                 <b>
                  {session.pinned&&<Icon name="star" className="inline-star is-filled"/>}
                  <span>{session.title}</span>
                 </b>
                 {sessionGenerating&&<span className="session-generating-badge">生成中</span>}
                 {metaLabels.length>0&&<span className="session-meta-inline">{metaLabels.join(' · ')}</span>}
                </span>
                <small>{last?.text.replace(/\s+/g,' ').slice(0,80)||'尚未开始对话'}</small>
                <time>{new Date(last?.createdAt??session.updatedAt).toLocaleString()}</time>
               </span>
              </button>
              <button
               type="button"
               className="session-item-menu-btn"
               disabled={props.disabled}
               title="会话操作"
               aria-label={'会话操作 '+session.title}
               aria-expanded={menuOpen}
               onClick={e=>{
                e.stopPropagation();
                if(menuOpen){
                 sessionMenuAnchorRef.current=null;
                 SessionMenuId(null);
                }else{
                 sessionMenuAnchorRef.current=e.currentTarget;
                 SessionMenuId(session.id);
                }
               }}
              >
               <Icon name="more"/>
              </button>
              {menuOpen&&createPortal(
               <div ref={sessionMenuPanelRef} className="session-item-menu session-item-menu-portal" role="menu" aria-label="会话快捷菜单" style={sessionMenuStyle} onClick={e=>e.stopPropagation()}>
                {props.onEditSession&&(
                 <button type="button" role="menuitem" disabled={props.disabled||sessionGenerating} onClick={()=>{
                  SessionMenuId(null);
                  props.onEditSession?.(session);
                 }}>
                  <Icon name="settings"/> 会话设置
                 </button>
                )}
                {props.onForkSessionToGroup&&!session.isGroup&&(
                 <button type="button" role="menuitem" disabled={props.disabled||sessionGenerating} onClick={()=>{
                  SessionMenuId(null);
                  props.onForkSessionToGroup?.(session);
                 }}>
                  <Icon name="group"/> 拉人转群聊
                 </button>
                )}
                {props.onRenameSession&&(
                 <button type="button" role="menuitem" disabled={props.disabled||sessionGenerating} onClick={()=>{
                  SessionMenuId(null);
                  const next=prompt('重命名对话',session.title);
                  if(next&&next.trim()&&next.trim()!==session.title)void props.onRenameSession?.(session,next.trim());
                 }}>
                  <Icon name="edit"/> 重命名
                 </button>
                )}
                {props.onTogglePinSession&&(
                 <button type="button" role="menuitem" disabled={props.disabled||sessionGenerating} onClick={()=>{
                  SessionMenuId(null);
                  void props.onTogglePinSession?.(session);
                 }}>
                  <Icon name="star"/> {session.pinned?'取消置顶':'置顶收藏'}
                 </button>
                )}
                {props.onExportSessionJsonl&&(
                 <button type="button" role="menuitem" disabled={props.disabled} onClick={()=>{
                  SessionMenuId(null);
                  void props.onExportSessionJsonl?.(session);
                 }}>
                  <Icon name="download"/> 导出ST对话 (纯正文)
                 </button>
                )}
                {props.onExportSessionFullJsonl&&(
                 <button type="button" role="menuitem" disabled={props.disabled} onClick={()=>{
                  SessionMenuId(null);
                  void props.onExportSessionFullJsonl?.(session);
                 }}>
                  <Icon name="download"/> 导出完整对话 (含状态)
                 </button>
                )}
                {props.onDeleteSession&&(
                 <button type="button" role="menuitem" className="danger-item" disabled={props.disabled||sessionGenerating} onClick={()=>{
                  SessionMenuId(null);
                  if(confirm(`确定删除对话「${session.title}」？`))void props.onDeleteSession?.(session);
                 }}>
                  <Icon name="trash"/> 删除
                 </button>
                )}
               </div>,
               document.body
              )}
             </div>
            );
           })}
           {!sessions.length&&<p className="empty-note">还没有对话，点击左上角「＋」开始。</p>}
          </div>
         </section>
        )}

        {rightTab==='profile'&&(
         <section className="character-profile-fields" aria-label="角色资料">
          <p className="hint">点击任意资料条目进入独立编辑窗口，支持角色卡通用 JSON/PNG 格式并保留全部扩展字段。</p>
          {([
           ['人物描述',character.description],
           ['性格特征',character.personality],
           ['默认背景',character.scenario],
           ['对话示例',character.exampleDialogue],
          ] as const).map(([label,val])=>(
           <button type="button" key={label} className="profile-field-item" onClick={()=>{RenamingChar(null);props.onEditCharacter(character);}}>
            <b>{label}</b>
            <p>{val?.trim()||'（点击编辑填写）'}</p>
           </button>
          ))}
          {!!character.tags?.length&&(
           <p className="profile-tags-inline">
            {character.tags.join(' · ')}
           </p>
          )}
         </section>
        )}
       </div>
      </div>
     ):(
      <div className="info-placeholder">
       <div className="profile-avatar"><Icon name="user"/></div>
       <h2>请选择联系人</h2>
       <p className="hint">从左侧选择人物查看资料或对话列表。</p>
       <button type="button" disabled={props.disabled} className="primary-wide" onClick={props.onNewCharacter}>新建人物卡</button>
      </div>
     )
    ):props.info}
   </div>

  </>
 );

 return (
  <main className={rootClasses} style={gridStyle}>
   {/* Desktop Fixed 56px Left Navigation Rail */}
   <aside className="home-nav" aria-label="主导航">
    {/* A. User Persona Avatar at top-left */}
    <button
     type="button"
     className="rail-persona-btn"
     title={props.activePersona?`当前人设：${props.activePersona.name}`:'用户人设库'}
     aria-label="用户人设"
     onClick={props.onPersona}
    >
     {getDisplayMediaUrl(props.activePersona?.avatar)
      ?<img src={getDisplayMediaUrl(props.activePersona?.avatar)} alt={props.activePersona?.name??''}/>
      :<span className="rail-persona-fallback">{props.activePersona?.name?.slice(0,1)||<Icon name="user"/>}</span>}
    </button>

    <nav aria-label="工作台功能">
      <>
       <button type="button" className={leftTab==='contacts'?'is-active':''} title="联系人" aria-label="联系人" onClick={()=>{setLeftTab('contacts');LeftCollapsed(false);}}>
        <Icon name="user"/><span>联系人</span>
       </button>
       <button type="button" className={leftTab==='models'?'is-active':''} title="模型" aria-label="模型" onClick={()=>{setLeftTab('models');LeftCollapsed(false);}}>
        <Icon name="api"/><span>模型</span>
       </button>
       <button type="button" className={leftTab==='presets'?'is-active':''} title="预设" aria-label="预设" onClick={()=>{setLeftTab('presets');LeftCollapsed(false);}}>
        <Icon name="preset"/><span>预设</span>
       </button>
       <button type="button" title="世界书" aria-label="世界书" onClick={props.onWorld}>
        <Icon name="book"/><span>世界书</span>
       </button>
       {props.onOpenDirectorNotes&&<button type="button" title="导演小纸条（全局）" aria-label="导演小纸条" onClick={props.onOpenDirectorNotes}>
        <Icon name="note"/><span>纸条</span>
       </button>}
       {props.onOpenWorkshop&&<button type="button" title="剧场工坊" aria-label="剧场工坊" onClick={props.onOpenWorkshop}>
        <Icon name="assistant"/><span>工坊</span>
       </button>}
       <button type="button" className={leftTab==='memory'?'is-active':''} title="记忆与性格" aria-label="记忆与性格" onClick={()=>{setLeftTab('memory');LeftCollapsed(false);}}>
        <Icon name="brain"/><span>记忆</span>
       </button>
       <button type="button" className={leftTab==='settings'?'is-active':''} title="设置" aria-label="设置" onClick={()=>{setLeftTab('settings');LeftCollapsed(false);}}>
        <Icon name="settings"/><span>设置</span>
       </button>
      </>
    </nav>

    <div className="mobile-tools">
     <button
      type="button"
      className={infoOpen?'is-active':''}
      title={infoOpen?'收起人物详情':'展开人物详情'}
      aria-label="展开或收起人物详情"
      aria-pressed={infoOpen}
      onClick={()=>{const next=!infoOpen;InfoOpen(next);ListOpen(false);}}
     >
      <Icon name="panel-right"/>
      <span>详情</span>
     </button>
    </div>
   </aside>

   {/* Left Swappable Content Column */}
   <aside
    className="home-list"
    onDragOver={event=>{if(props.mode==='chat'&&leftTab==='contacts')event.preventDefault();}}
    onDrop={event=>{event.preventDefault();if(!props.disabled&&props.mode==='chat'&&leftTab==='contacts')props.onImportCharacter(event.dataTransfer.files[0]);}}
   >
    <button type="button" className="mobile-panel-close" aria-label="返回工作区" title="返回" onClick={()=>ListOpen(false)}><Icon name="back"/></button>
    {leftTab==='contacts'||!props.leftPanelContent
     ?renderContactList()
     :<div className="left-panel-scroll">{props.leftPanelContent}</div>}
    {!leftCollapsed&&(
     <div className="col-resizer resizer-left" role="separator" aria-orientation="vertical" onPointerDown={e=>startResize('left',e.clientX)} onDoubleClick={()=>LeftWidth(296)}/>
    )}
   </aside>

   {/* Center Main Workspace */}
   <section ref={centerRef} className="home-center">
    {edgeBackCue&&(()=>{
     const clamped=Math.min(1,edgeBackCue.progress);
     const ready=edgeBackCue.progress>=1;
     const tx=(edgeBackCue.edge==='left'?1:-1)*Math.round((1-clamped)*-14);
     return (
      <div
       className={'edge-back-indicator is-'+edgeBackCue.edge+(ready?' is-ready':'')}
       style={{opacity:Math.min(1,0.38+clamped*0.62),transform:`translate3d(${tx}px,-50%,0) scale(${0.88+clamped*0.16})`}}
       aria-hidden="true"
      >
       <Icon name={edgeBackCue.edge==='left'?'chevronRight':'chevronLeft'}/>
      </div>
     );
    })()}
    {props.active?props.children:(
      <>
       {/* Desktop empty center */}
       <div className="desktop-chat-empty">
        <div className="home-center-top">
         <div><h1>选择一个会话开始</h1><small>仅本机保存</small></div>
        </div>
        <div className="home-empty">
         <div className="empty-orb"><Icon name="message"/></div>
         <h2>选择一个会话开始</h2>
         <p>从左侧选择联系人，在右侧对话列表中打开或新建对话。</p>
         <button type="button" className="btn-primary" disabled={props.disabled} onClick={()=>props.onNewSession(character)}>新建对话</button>
        </div>
       </div>

       {/* Mobile Progressive Stack Home (Contacts / Workshop / Resources / Memory / Settings) */}
       <div ref={mobileHomeShellRef} className="mobile-chat-shell">
        {mobileTab==='contacts'&&mobilePage==='home'&&(
         <div className="mobile-page-body mobile-contacts-body">
          <div className="mobile-top-header mobile-contacts-header">
           <div className="mobile-header-brand">
            <button
             type="button"
             className="mobile-persona-chip"
             onClick={props.onPersona}
             aria-label={props.activePersona?`当前人设：${props.activePersona.name}`:'用户人设'}
             title={props.activePersona?`当前人设：${props.activePersona.name}`:'用户人设'}
            >
             {getDisplayMediaUrl(props.activePersona?.avatar)
              ?<img src={getDisplayMediaUrl(props.activePersona?.avatar)} alt="" referrerPolicy="no-referrer"/>
              :<span className="mobile-persona-initial">{props.activePersona?.name?.slice(0,1)||<Icon name="user"/>}</span>}
            </button>
            <h1 className="mobile-header-title">联系人</h1>
           </div>
           <div className="mobile-top-actions">
            <button type="button" disabled={props.disabled} onClick={()=>props.onImportCharacter()} title="导入人物卡" aria-label="导入人物卡">
             <Icon name="upload"/>
            </button>
            <button type="button" disabled={props.disabled} className="is-primary-icon" onClick={props.onNewCharacter} title="新建联系人" aria-label="新建联系人">
             <Icon name="plus"/>
            </button>
           </div>
          </div>
          {renderContactList({hideHeader:true})}
         </div>
        )}

        {mobileViewport&&mobileTab==='contacts'&&mobilePage==='detail'&&(
         <div className="mobile-page-body mobile-detail-body">
          {renderRightDetail()}
         </div>
        )}

        {props.mobileWorkshopContent&&(mobileTab==='workshop'||workshopMounted)&&(
         <div
          className="mobile-page-body"
          hidden={mobileTab!=='workshop'}
          style={mobileTab!=='workshop'?{display:'none'}:undefined}
         >
          {props.mobileWorkshopContent}
         </div>
        )}

        {mobileTab==='resources'&&(
         <div className="mobile-page-body">
          <div className="mobile-top-header"><h1>资料库</h1></div>
          <div className="hub-section">
           {props.onOpenWorkshopLibrary&&<button type="button" className="hub-item-btn" onClick={props.onOpenWorkshopLibrary}><Icon name="archive"/><span><b>工坊资料</b><small>集中管理工坊产出的人物卡、世界书、心理矩阵与风格包，支持导入、编辑与导出</small></span></button>}
           {props.onOpenDirectorNotes&&<button type="button" className="hub-item-btn" onClick={props.onOpenDirectorNotes}><Icon name="note"/><span><b>导演小纸条</b><small>全局管理自定义导演便签，在任意对话内按需勾选调用并记住选择</small></span></button>}
           <button type="button" className="hub-item-btn" onClick={props.onWorld}><Icon name="book"/><span><b>世界书管理</b><small>{props.effectiveUiMode==='lite'?'查看、启用或导入世界书':'查看、导入、编辑与分类筛选世界书'}</small></span></button>
           <button type="button" className="hub-item-btn" onClick={props.onPresets}><Icon name="preset"/><span><b>预设管理</b><small>{props.effectiveUiMode==='lite'?'切换或管理对话预设':'编辑 Prompt 段落、排序与参数模板'}</small></span></button>
           <button type="button" className="hub-item-btn" onClick={props.onPersona}><Icon name="mask"/><span><b>用户人设库</b><small>新增、编辑与切换用户扮演身份</small></span></button>
          </div>
         </div>
        )}

        {mobileTab==='memory'&&(
         <div className="mobile-page-body">
          {props.mobileMemoryContent??(
           <>
            <div className="mobile-top-header"><h1>记忆与性格</h1></div>
            <div className="hub-section">
             <button type="button" className="hub-item-btn" onClick={props.onOpenMemoryPanel}><Icon name="note"/><span><b>按楼层总结</b><small>请先进入会话或在下方管理记忆与检索</small></span></button>
             <button type="button" className="hub-item-btn" onClick={props.onOpenPsychologyPanel}><Icon name="brain"/><span><b>角色心境与成长</b><small>即时心理与属性、长期目标与成长</small></span></button>
            </div>
           </>
          )}
         </div>
        )}

        {mobileTab==='settings'&&(()=>{
         const effectiveMode=props.effectiveUiMode??(mobileViewport?'lite':'full');
         const isLite=effectiveMode==='lite';
         return (
          <div className="mobile-page-body">
           <div className="mobile-top-header">
            <h1>设置</h1>
            {props.onChangeUiMode&&(
             <button
              type="button"
              role="switch"
              aria-checked={isLite}
              aria-label="切换轻量模式或完整功能"
              className={'ui-mode-switch'+(isLite?' is-lite':'')}
              onClick={()=>props.onChangeUiMode!(isLite?'full':'lite')}
             >
              <span className="ui-mode-switch-label">{isLite?'轻量模式':'完整功能'}</span>
              <span className="ui-mode-switch-track" aria-hidden="true"><span className="ui-mode-switch-thumb"/></span>
             </button>
            )}
           </div>
           <div className="hub-section">
            <button type="button" className="hub-item-btn" onClick={props.onAppearance}><Icon name="typography"/><span><b>外观与主题配置</b><small>{isLite?'主题、字号与配色':'主题、对比度、字体、字号与自选配色'}</small></span></button>
            <button type="button" className="hub-item-btn" onClick={props.onSettings}><Icon name="api"/><span><b>模型连接</b><small>{isLite?'配置对话模型与 API Key':'管理对话与检索模型连接及 API Key'}</small></span></button>
            {props.onOpenStoragePanel&&<button type="button" className="hub-item-btn" onClick={props.onOpenStoragePanel}><Icon name="sliders"/><span><b>存储诊断与瘦身</b><small>查看本机与云端占用、无损瘦身、清理向量与离线缓存</small></span></button>}
            <button type="button" className="hub-item-btn" onClick={props.onOpenSyncPanel}><Icon name="refresh"/><span><b>云端同步</b><small>使用 Cloudflare 端到端加密跨端同步资料</small></span></button>
            <button type="button" className="hub-item-btn" onClick={props.onOpenDataPanel}><Icon name="download"/><span><b>数据备份与恢复</b><small>按分类选择性导出与恢复 JSON 备份（不含 API Key）</small></span></button>
            {!isLite&&<button type="button" className="hub-item-btn" onClick={props.onLogs}><Icon name="list"/><span><b>运行日志</b><small>查看请求、流式片段与运行异常记录</small></span></button>}
            {props.onOpenHelp&&<button type="button" className="hub-item-btn" onClick={props.onOpenHelp}><Icon name="book-open"/><span><b>使用说明与帮助</b><small>查看与搜索程序功能说明与排障指南</small></span></button>}
           </div>
          </div>
         );
        })()}

        {/* Mobile Home pages (bottom nav is now persistent below) */}
       </div>
      </>
    )}
    {props.mode==='chat'&&!props.mobileNavHidden&&(()=>{
     const guarded=(fn:()=>void)=>{if(props.mobileNavGuardUntil&&Date.now()<(props.mobileNavGuardUntil.current??0))return;fn();};
     const canReturnToChat=!props.active&&Boolean(props.sessionId&&props.onReturnToSession);
     const onContactsIcon=()=>{
      if(props.disabled)return;
      if(props.active){
       MobileTab('contacts');MobilePage('home');props.onLeaveSession?.(true);return;
      }
      if(canReturnToChat){
       MobileTab('contacts');props.onReturnToSession!();return;
      }
      MobileTab('contacts');MobilePage('home');
     };
     const onSectionTab=(next:'workshop'|'resources'|'memory'|'settings')=>{
      if(props.disabled)return;
      MobileTab(next);
      if(props.active)props.onLeaveSession?.(true);
     };
     return (
      <nav className="mobile-bottom-nav mobile-chat-bottom-nav" aria-label="移动端主导航">
       <button type="button" disabled={props.disabled} className={props.active||mobileTab==='contacts'?'is-active':''} title={canReturnToChat?'返回当前对话':'联系人'} aria-label={canReturnToChat?'返回当前对话':'联系人'} onClick={()=>guarded(onContactsIcon)}>
        <Icon name={canReturnToChat?'message':'user'}/><span>{canReturnToChat?'对话':'联系人'}</span>
       </button>
       {(props.mobileWorkshopContent||props.onOpenWorkshop)&&<button type="button" disabled={props.disabled} className={!props.active&&mobileTab==='workshop'?'is-active':''} title="剧场工坊" aria-label="剧场工坊" onClick={()=>guarded(()=>props.mobileWorkshopContent?onSectionTab('workshop'):props.onOpenWorkshop?.())}>
        <Icon name="assistant"/><span>工坊</span>
       </button>}
       <button type="button" disabled={props.disabled} className={!props.active&&mobileTab==='resources'?'is-active':''} title="资料库" aria-label="资料库" onClick={()=>guarded(()=>onSectionTab('resources'))}>
        <Icon name="notepad"/><span>资料</span>
       </button>
       <button type="button" disabled={props.disabled} className={!props.active&&mobileTab==='memory'?'is-active':''} title="记忆" aria-label="记忆" onClick={()=>guarded(()=>onSectionTab('memory'))}>
        <Icon name="brain"/><span>记忆</span>
       </button>
       <button type="button" disabled={props.disabled} className={!props.active&&mobileTab==='settings'?'is-active':''} title="设置" aria-label="设置" onClick={()=>guarded(()=>onSectionTab('settings'))}>
        <Icon name="settings"/><span>设置</span>
       </button>
      </nav>
     );
    })()}
   </section>

   {/* Right Contact Details & Session Management Column */}
   <aside className="home-info">
    {!rightCollapsed&&(
     <div className="col-resizer resizer-right" role="separator" aria-orientation="vertical" onPointerDown={e=>startResize('right',e.clientX)} onDoubleClick={()=>RightWidth(296)}/>
    )}
    <button type="button" className="mobile-panel-close" onClick={()=>InfoOpen(false)}>返回工作区</button>
    {!mobileViewport?renderRightDetail():null}
   </aside>
  </main>
 );
}
