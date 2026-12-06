import {backfillCompletions} from './services/arc/archive';
import {Component,lazy,Suspense,useCallback,useEffect,useLayoutEffect,useMemo,useRef,useState,type ReactNode} from 'react';
import {CharacterDeleteModal} from './character-delete';
import {confirmAllRecoveryBaselines} from './services/recovery-actions';
import {logicalIdentity} from './services/state-identity';
import {ChatComposer,type ChatComposerHandle} from './chat-composer';
import {StreamingBubble,type StreamingBubbleHandle} from './streaming-bubble';
import {startArcTasks} from './services/arc/extraction';
import {stageUserSend} from './services/presend';
import {loadLibrary,loadLibraryEditor,loadPresetForCharacter,resolvePresetFromLibrary} from './services/preset';
import {loadModelForCharacter,profiles as loadModelProfiles} from './services/model-profiles';
import {expandMacros} from './services/macros';
import {markSpecialMemory,memorySpeaker} from './services/special-memory';
import {partialManuscript} from './services/auxiliary/wave';
import {useNativeRegexDisplay} from './use-native-regex-display';
import {resolveChatParameters} from './services/generation-parameters';
import {formatFloorSelectionLabel,formatSlashHelpText,parseFloorTargets} from './services/slash-commands';
import {SessionLifecyclePanel} from './session-lifecycle-panel';
import {ReplyCandidatePanel} from './reply-candidate-panel';
import {replyCandidates,selectReplyCandidate} from './services/reply-candidates';
import type {ConversationOptions} from './services/memory/conversations';
import {assertPsychologyReady} from './services/psychology/runtime';
import {setSessionIntimacyActive} from './services/psychology/core-adapter';
import {commitMacroChanges,type MacroFrame,type MacroChanges} from './services/preset-macro-state';
import {MessageContent} from './message-content';
import {DismissibleBanner,FloatingToast} from './dismissible-notice';
import {Icon} from './icon';
import {applyAppearanceToRoot,isValidTheme} from './theme';
import {collectMediaUris,getDisplayMediaUrl,isDataImageUri,migrateInlineMediaToBlobs,preloadMediaUrls} from './services/blob-store';
import {readChatReadingMode,readUiModePreference,resolveUiMode,writeChatReadingMode,writeUiModePreference,type UiModePreference} from './ui-mode';
import {MemoryPsychologyHub} from './memory-psychology-hub';
import {SettingsHub} from './settings-hub';
import {newId} from './core/id';
import {AppearancePanel,defaultAppearance,type Appearance} from './appearance';
import {type MessageBaseline,batchMessages,deleteSession} from './services/message-actions';
import {migrateWorldRules} from './services/world';
import {ensureStorageCompacted} from './services/storage-compaction';
import {ensureBuiltinCharacterPacksSeeded,restoreBuiltinCharacterPacks} from './services/builtin-packs';
import {saveCheckpointReply} from './services/reply-recovery';
import {withIdleTimeout,withPhaseTimeout} from './services/generation-timeout';
import {migrateCardWorlds} from './services/card-world';
import {autoUpdateScene} from './services/scene';
import {ConfirmButton} from './confirm-button';import {exportChat} from './services/st-chat';import {migrateWorldBooks} from './services/world-books';
import {startAutoSync} from './services/auto-sync';
import {CLOUD_SYNC_MODE_KEY,writeSyncTransportMode} from './services/cloud-sync';
import {WorkspaceHome,type LeftNavTab} from './workspace-home';
import {appendLog} from './services/app-log';
import type {MemoryPanelTab} from './memory-panel';
import {prepareContext} from './services/request-context';
import {reminderTarget,sessionMessages} from './services/continuity';
import {maybeSummarize} from './services/auto-summary';
import {SessionPersona} from './session-persona';
import {type PromptPreset} from './services/preset';
import {validateReplyLocally} from './core/modular-preset';
import {messageViews} from './services/message-views';
import {buildOpeningGenerationUserTurn,hasActiveGuide} from './core/guide';
import {loadCustomGuideTags} from './services/guide';
import {OpeningGuideCard} from './opening-guide-card';
import {MessageItem} from './message-item';
import {GroupCreateModal,GroupManageModal} from './group-modals';
import {GroupSpeakerBar,type GroupRelayProgress} from './group-speaker-bar';
import {createGroupSession,extractUserMentions,findGroupMemberConfig,findMessageSpeaker,forkSessionToGroup,getPresentGroupMembers,getRoundRobinGroupMembers,inspectForkableSessionSummary,isGroupSession,parseCharacterRelayMention,projectGroupTurnsForSpeaker,resolveGroupMemberModel,resolveGroupMemberPreset,stripHiddenRelayTags,updateGroupConfig} from './services/group-chat';
import {type CardDraft} from './services/character-card';
import {Modal,closeTopModal} from './modal';
import {installMobileBackGuard} from './services/mobile-back-guard';
import {formatPreview} from './services/context';
import type {TokenBreakdown} from './services/token-budget';
import {generate,GenerationInterrupted,type ChatTurn,type ModelConfig} from './services/provider';
import {classifyGenerationInterruption,clearGenerationCheckpoint,loadGenerationCheckpoints,createGenerationCheckpoint,heartbeatGeneration,releaseGenerationOwner,isGenerationActive,startCheckpointWriter,type GenerationCheckpoint} from './services/generation-checkpoint';
import {Repository} from './data/repository';import {Workspace,resolvePersona} from './services/workspace';
import type {RecordEntity,Character,Session,Message,Persona,WorldEntry,WorldBook,Summary} from './core/models';
const BranchPanel=lazy(()=>import('./branch-panel').then(m=>({default:m.BranchPanel})));
const ChatTransfer=lazy(()=>import('./chat-transfer').then(m=>({default:m.ChatTransfer})));
const WorldPanel=lazy(()=>import('./world-panel').then(m=>({default:m.WorldPanel})));
const ResourceLibrary=lazy(()=>import('./resource-library').then(m=>({default:m.ResourceLibrary})));
const SessionEditor=lazy(()=>import('./session-editor').then(m=>({default:m.SessionEditor})));
const CharacterEditor=lazy(()=>import('./character-editor').then(m=>({default:m.CharacterEditor})));
const AppHelpModal=lazy(()=>import('./app-help-modal').then(m=>({default:m.AppHelpModal})));
const ArcPanel=lazy(()=>import('./arc-panel').then(m=>({default:m.ArcPanel})));
const PsychologyPanel=lazy(()=>import('./psychology-panel').then(m=>({default:m.PsychologyPanel})));
const AuxiliaryPanel=lazy(()=>import('./auxiliary-panel').then(m=>({default:m.AuxiliaryPanel})));
const StringMacroPanel=lazy(()=>import('./string-macro-panel').then(m=>({default:m.StringMacroPanel})));
const WorldLibrary=lazy(()=>import('./world-library').then(m=>({default:m.WorldLibrary})));
const PromptReconcilePanel=lazy(()=>import('./prompt-reconcile-panel').then(m=>({default:m.PromptReconcilePanel})));
const LogPanel=lazy(()=>import('./log-panel').then(m=>({default:m.LogPanel})));
const MemoryPanel=lazy(()=>import('./memory-panel').then(m=>({default:m.MemoryPanel})));
const ScenePanel=lazy(()=>import('./scene-panel').then(m=>({default:m.ScenePanel})));
const RagPanel=lazy(()=>import('./rag-panel').then(m=>({default:m.RagPanel})));
const DataPanel=lazy(()=>import('./data-panel').then(m=>({default:m.DataPanel})));
const PresetEditor=lazy(()=>import('./preset-editor').then(m=>({default:m.PresetEditor})));
const ModelSettings=lazy(()=>import('./model-settings').then(m=>({default:m.ModelSettings})));
const WorkshopPanel=lazy(()=>import('./workshop-panel').then(m=>({default:m.WorkshopPanel})));
const WorkshopLibraryPanel=lazy(()=>import('./workshop-library-panel').then(m=>({default:m.WorkshopLibraryPanel})));
const DirectorNotesLibrary=lazy(()=>import('./director-notes-library').then(m=>({default:m.DirectorNotesLibrary})));
const w=new Workspace(new Repository());
const dirtyFields=new Set<string>();
function canLeave(){return dirtyFields.size===0||confirm('有尚未保存的修改。确定放弃这些修改并切换？');}
class LazyChunkBoundary extends Component<{children:ReactNode;fallback?:ReactNode},{hasError:boolean}>{
 state={hasError:false};
 static getDerivedStateFromError(){return {hasError:true};}
 render(){
  if(this.state.hasError){
   return <div className="empty" role="alert">模块加载失败（可能离线或资源已更新），请刷新页面后重试。<button type="button" onClick={()=>this.setState({hasError:false})}>重试</button></div>;
  }
  return <Suspense fallback={this.props.fallback===undefined?<div className="hint" style={{padding:12}}>正在加载模块…</div>:this.props.fallback}>{this.props.children}</Suspense>;
 }
}
export function App(){const [reading,Reading]=useState<boolean>(() => readChatReadingMode()),[contentQuery,ContentQuery]=useState(''),[visibleCount,VisibleCount]=useState(()=>typeof window!=='undefined'&&window.matchMedia('(max-width: 700px)').matches?30:50),[selectedMessages,SelectedMessages]=useState<MessageBaseline[]>([]);const [branch,Branch]=useState<Message|null>(null),[chatImport,ChatImport]=useState(false),[view,V0]=useState<'home'|'chat'>('home'),[all,A]=useState<RecordEntity[]>([]),[cid,C]=useState(''),[sid,S]=useState(''),[hasDraft,setHasDraft]=useState(false),[error,E]=useState(''),[busy,B]=useState(false),[status,T]=useState('正在读取…'),[utility,Utility]=useState<'world'|'memory'|'scene'|'rag'|'data'|'logs'|'auxiliary'|'macros'|'psychology'|'arc'|'lifecycle'|'help'|'reconcile'|null>(null),[memoryTab,MemoryTab]=useState<MemoryPanelTab>('summary'),[arcTab,ArcTab]=useState<'arc'|'attributes'>('attributes'),[resources,Resources]=useState<'persona'|'worldEntry'|null>(null),[sessionEditor,EditSession]=useState<Session|'new'|null>(null),[persona,Persona]=useState(false),[presets,showPresets]=useState(false),[settings,showSettings]=useState(false),[generatingSessionId,setGeneratingSessionId]=useState<string|null>(null),[generatingStatus,setGeneratingStatus]=useState(''),[preview,Preview]=useState<string|null>(null),[previewBreakdown,setPreviewBreakdown]=useState<TokenBreakdown|null>(null),[cardEditor,CardEditor]=useState<'new'|'import'|Character|null>(null);useEffect(()=>{VisibleCount(isNarrowScreen?30:50);SelectedMessages([]);ContentQuery('');},[sid]);const [appearance,AppearanceState]=useState<Appearance>(defaultAppearance),[appearanceOpen,AppearanceOpen]=useState(false),[mediaTick,setMediaTick]=useState(0),[uiModePreference,UiModePreferenceState]=useState<UiModePreference>(() => readUiModePreference()),[keyboardOpen,setKeyboardOpen]=useState(false),[manage,Manage]=useState(false),[workshopOpen,WorkshopOpen]=useState(false),[workshopLibraryOpen,WorkshopLibraryOpen]=useState(false),[directorNotesOpen,DirectorNotesOpen]=useState(false),[guideTagsRevision,setGuideTagsRevision]=useState(0),[searchOpen,SearchOpen]=useState(false),[batchMode,BatchMode]=useState(false),[importFile,ImportFile]=useState<File|undefined>(),[leftTab,LeftTab]=useState<LeftNavTab>('contacts'),[logTab,LogTab]=useState<'logs'|'storage'|'sync'>('logs'),[plannedTip,PlannedTip]=useState(''),[isNarrowScreen,setIsNarrowScreen]=useState(()=>typeof window!=='undefined'&&window.matchMedia('(max-width: 700px)').matches),[mobileCharacterDetailTick,setMobileCharacterDetailTick]=useState(0);
const excerptFileRef=useRef<HTMLInputElement>(null);
const attachFileRef=useRef<HTMLInputElement>(null);
const composerApiRef=useRef<ChatComposerHandle>(null);
const chatDraftsBySessionRef=useRef<Record<string,string>>({});
const streamingBubbleRef=useRef<StreamingBubbleHandle>(null);
const liveStreamRef=useRef<{sessionId:string;text:string}>({sessionId:'',text:''});
const generatingSessionIdRef=useRef<string|null>(null);
const currentViewRef=useRef<{sid:string;view:'home'|'chat'}>({sid,view});
currentViewRef.current={sid,view};
const generating=Boolean(generatingSessionId);
const isCurrentSessionGenerating=Boolean(generatingSessionId&&generatingSessionId===sid);
const currentSessionBusy=busy||isCurrentSessionGenerating;
const [groupCreateOpen,setGroupCreateOpen]=useState(false);
const [forkToGroupSource,setForkToGroupSource]=useState<Session|null>(null);
const [groupManageOpen,setGroupManageOpen]=useState(false);
const [groupRelayProgress,setGroupRelayProgress]=useState<(GroupRelayProgress&{sessionId:string})|null>(null);
const [previewSpeakerId,setPreviewSpeakerId]=useState('');
const groupRelayCancelRef=useRef(false);
const userCancelledGenRef=useRef(false);
const mobileNavGuardUntil=useRef<number>(0);
const getDraft=()=>composerApiRef.current?.getDraft()??(sid?chatDraftsBySessionRef.current[sid]??'':'');
const D=(next:string)=>{if(sid)chatDraftsBySessionRef.current[sid]=next;composerApiRef.current?.setDraft(next);setHasDraft(Boolean(next.trim()));};
const clearSessionDraft=(targetSessionId:string)=>{delete chatDraftsBySessionRef.current[targetSessionId];if(currentViewRef.current.sid===targetSessionId){composerApiRef.current?.clearDraft();setHasDraft(false);}};
const setLiveStream=(targetSessionId:string,next:string)=>{
 if(next){liveStreamRef.current={sessionId:targetSessionId,text:next};}
 else if(liveStreamRef.current.sessionId===targetSessionId){liveStreamRef.current={sessionId:'',text:''};}
 if(currentViewRef.current.view==='chat'&&currentViewRef.current.sid===targetSessionId){
  streamingBubbleRef.current?.setText(next);
 }
};
const beginSessionGeneration=(targetSessionId:string)=>{
 generatingSessionIdRef.current=targetSessionId;
 setGeneratingSessionId(targetSessionId);
 setGeneratingStatus('正在准备发送…');
};
const setGenStatus=(targetSessionId:string,text:string)=>{
 if(generatingSessionIdRef.current===targetSessionId)setGeneratingStatus(text);
 if(currentViewRef.current.sid===targetSessionId)T(text);
};
const endSessionGeneration=(targetSessionId:string)=>{
 if(generatingSessionIdRef.current===targetSessionId){
  generatingSessionIdRef.current=null;
  setGeneratingSessionId(null);
  setGeneratingStatus('');
 }
};
useEffect(()=>{
 if(view==='chat'&&sid&&liveStreamRef.current.sessionId===sid&&liveStreamRef.current.text){
  streamingBubbleRef.current?.setTextImmediate(liveStreamRef.current.text);
 }else{
  streamingBubbleRef.current?.clear();
 }
},[sid,view,generatingSessionId]);
useEffect(()=>{if(typeof window==='undefined')return;const mql=window.matchMedia('(max-width: 700px)');const update=()=>{setIsNarrowScreen(mql.matches);};update();mql.addEventListener('change',update);return()=>mql.removeEventListener('change',update);},[]);
useEffect(()=>{if(typeof window==='undefined')return;const vv=window.visualViewport;const rootEl=document.documentElement;let baselineHeight=Math.max(window.innerHeight,Math.round(vv?.height??window.innerHeight));let baselineWidth=Math.round(vv?.width??window.innerWidth);let wasOpen=false;const check=()=>{const vw=Math.round(vv?.width??window.innerWidth);const vh=Math.round(vv?.height??window.innerHeight);const active=document.activeElement;const editingActive=Boolean(active instanceof HTMLElement&&active.matches('input,textarea,[contenteditable="true"]'));if(Math.abs(vw-baselineWidth)>40){baselineWidth=vw;baselineHeight=Math.max(window.innerHeight,vh);}else if(vh>=baselineHeight||(!editingActive&&!wasOpen)){baselineHeight=vh;}const layoutInset=vv?Math.max(0,Math.round(window.innerHeight-vv.height-vv.offsetTop)):0;const baselineDrop=Math.max(0,baselineHeight-vh);const inset=Math.max(layoutInset,baselineDrop);const open=layoutInset>120||baselineDrop>140;if(wasOpen&&!open){if(active instanceof HTMLElement&&active.matches('.composer textarea'))active.blur();if(window.scrollY!==0)requestAnimationFrame(()=>window.scrollTo(0,0));}wasOpen=open;setKeyboardOpen(open);rootEl.classList.toggle('keyboard-open',open);rootEl.style.setProperty('--vv-height',`${vh}px`);rootEl.style.setProperty('--keyboard-inset',`${inset}px`);};check();vv?.addEventListener('resize',check);vv?.addEventListener('scroll',check);window.addEventListener('resize',check);return()=>{vv?.removeEventListener('resize',check);vv?.removeEventListener('scroll',check);window.removeEventListener('resize',check);rootEl.classList.remove('keyboard-open');rootEl.style.removeProperty('--vv-height');rootEl.style.removeProperty('--keyboard-inset');};},[]);
const effectiveUiMode=resolveUiMode(uiModePreference,isNarrowScreen);
const isLiteMode=effectiveUiMode==='lite';
useEffect(()=>{if(typeof document==='undefined')return;document.documentElement.dataset.uiMode=effectiveUiMode;return()=>{delete document.documentElement.dataset.uiMode;};},[effectiveUiMode]);
function changeUiMode(next:UiModePreference){UiModePreferenceState(next);writeUiModePreference(next);}
const openingGuideDrafts=useRef<Record<string,string>>({});
const [validGuideTagIds,setValidGuideTagIds]=useState<ReadonlySet<string>>(()=>new Set());
useEffect(()=>{let live=true;void loadCustomGuideTags(w.repository).then(tags=>{if(!live)return;const nextIds=tags.map(t=>t.id);setValidGuideTagIds(prev=>{if(prev.size===nextIds.length&&nextIds.every(id=>prev.has(id)))return prev;return new Set(nextIds);});}).catch(()=>{});return()=>{live=false;};},[w.repository,utility,directorNotesOpen,guideTagsRevision]);
const autoPause=useRef<()=>boolean>(()=>true);autoPause.current=()=>busy||generating||dirtyFields.size>0;useEffect(()=>{try{if(typeof localStorage!=='undefined'&&localStorage.getItem(CLOUD_SYNC_MODE_KEY)==='lan')writeSyncTransportMode('cloud');}catch{}return startAutoSync(w.repository,()=>autoPause.current());},[]);useEffect(()=>startArcTasks(w.repository,()=>autoPause.current(),async()=>A(await w.repository.list())),[]);
useEffect(()=>{applyAppearanceToRoot(appearance);},[appearance,mediaTick]);
useEffect(()=>{let live=true;void preloadMediaUrls(w.repository,collectMediaUris(all,appearance)).then(changed=>{if(live&&changed)setMediaTick(t=>t+1);});return()=>{live=false;};},[all,appearance]);
const generation=useRef<AbortController|null>(null);const sending=useRef(false);const lastRequest=useRef<string|null>(null);const previewMacroFrame=useRef<MacroFrame|undefined>(undefined);const messageList=useRef<HTMLDivElement>(null),followLatest=useRef(true),initialScrollUntil=useRef(0);const [newMessages,NewMessages]=useState(false);function jumpLatest(){followLatest.current=true;initialScrollUntil.current=Date.now()+400;const element=messageList.current;if(element)element.scrollTop=element.scrollHeight;NewMessages(false);}const scheduleScrollBottom=useCallback(()=>{if(!followLatest.current){NewMessages(true);return;}requestAnimationFrame(()=>{const element=messageList.current;if(element&&followLatest.current){element.scrollTop=element.scrollHeight;NewMessages(false);}});},[]);useLayoutEffect(()=>{if(view!=='chat')return;followLatest.current=true;initialScrollUntil.current=Date.now()+650;NewMessages(false);const element=messageList.current;if(element)element.scrollTop=element.scrollHeight;},[sid,view]);
const workspaceBackHandlerRef=useRef<(()=>boolean)|null>(null);
const backGuardRef=useRef({busy:false,view:'home' as 'home'|'chat',cid:'',navigate});
function navigate(target:{view:'home'|'chat';characterId?:string;sessionId?:string;mode?:'chat';preserveSession?:boolean},committed=false){
 if(busy&&!committed){T('请等待当前保存完成，再切换。');return false;}
 if(!canLeave())return false;
 dirtyFields.clear();
 const nextSession=target.sessionId!==undefined?target.sessionId:(target.preserveSession?sid:'');
 C(target.characterId??cid);S(nextSession);
 lastRequest.current=null;previewMacroFrame.current=undefined;SelectedMessages([]);BatchMode(false);ContentQuery('');SearchOpen(false);VisibleCount(isNarrowScreen?30:50);Preview(null);setPreviewBreakdown(null);setPreviewSpeakerId('');
 V0(target.view);return true;
}
backGuardRef.current={busy,view,cid,navigate};
useEffect(()=>{
 if(typeof window==='undefined')return;
 return installMobileBackGuard(window,{
  getContext:()=>{
   const snap=backGuardRef.current;
   return {
    closeTopModal,
    isBusy:()=>snap.busy,
    leaveActiveChat:()=>{
     if(snap.view!=='chat')return false;
     if(workspaceBackHandlerRef.current?.())return true;
     snap.navigate({view:'home',characterId:snap.cid,preserveSession:true});
     return true;
    },
    stepMobileWorkspaceBack:()=>Boolean(workspaceBackHandlerRef.current?.()),
   };
  },
  onOutcome:outcome=>{
   if(outcome.action==='busy-blocked'){
    T('请等待当前保存完成，再返回。');
   }
  },
 });
},[]);
function startSessionEditor(selected?:Character){if(busy||!canLeave())return;const actor=selected??character;if(!actor){CardEditor('new');return;}C(actor.id);EditSession('new');}
const [externalPending,ExternalPending]=useState(false);const refreshGuard=useRef<()=>boolean>(()=>false);refreshGuard.current=()=>busy||generating||dirtyFields.size>0||Boolean(document.querySelector('[role="dialog"]'))||Boolean(document.querySelector('.message-editing'))||Boolean(branch||utility||resources||sessionEditor||persona||presets||settings||workshopOpen||workshopLibraryOpen||directorNotesOpen||cardEditor||chatImport||specialMemoryDraft||groupCreateOpen||groupManageOpen||preview!==null);
const loadedRecords=useRef(all);loadedRecords.current=all;
useEffect(()=>{let live=true,loading=false,again=false;async function refresh(){if(!live)return;if(loading){again=true;return;}loading=true;try{const records=await w.repository.list();if(live){const same=records.length===loadedRecords.current.length&&records.every((record,index)=>record.id===loadedRecords.current[index].id&&record.revision===loadedRecords.current[index].revision);if(same)ExternalPending(false);else if(refreshGuard.current())ExternalPending(true);else {A(records);ExternalPending(false);}}}catch(error){if(live)E(String(error));}finally{loading=false;if(again){again=false;void refresh();}}}
 const unsubscribe=w.repository.onChange(external=>{if(external)void refresh();});const focus=()=>void refresh(),visible=()=>{if(document.visibilityState==='visible')void refresh();};window.addEventListener('focus',focus);document.addEventListener('visibilitychange',visible);return()=>{live=false;unsubscribe();window.removeEventListener('focus',focus);document.removeEventListener('visibilitychange',visible);};},[]);
useEffect(()=>{if(externalPending&&!refreshGuard.current())void w.repository.list().then(records=>{if(!refreshGuard.current()){A(records);ExternalPending(false);}}).catch(error=>E(String(error)));},[externalPending,view,busy,generating,branch,utility,resources,sessionEditor,persona,presets,settings,workshopOpen,workshopLibraryOpen,directorNotesOpen,cardEditor,chatImport,preview]);
async function refreshRecords(){A(await w.repository.list());}
const [focusArcId,FocusArcId]=useState<string>();
const [pendingJumpFloor,setPendingJumpFloor]=useState<number|null>(null);
const [specialMemoryDraft,setSpecialMemoryDraft]=useState<{message:Message;excerpt:string;keywords:string;injectMode:'recall'|'always'}|null>(null);
const jumpHighlightTimerRef=useRef<ReturnType<typeof setTimeout>|null>(null);
const jumpHighlightElRef=useRef<HTMLElement|null>(null);
useEffect(()=>()=>{if(jumpHighlightTimerRef.current)clearTimeout(jumpHighlightTimerRef.current);},[]);
useEffect(()=>{setPendingJumpFloor(null);},[sid]);
async function load(){
 const [bootRecords,restoredAppearance]=await Promise.all([w.repository.list(),w.repository.setting<Appearance>('uiSettings')]);
 if(restoredAppearance&&isValidTheme(restoredAppearance.theme))AppearanceState({...defaultAppearance,...restoredAppearance});
 else AppearanceState(restoredAppearance??defaultAppearance);
 let mutated=false;
 if(bootRecords.some(r=>r.kind==='worldEntry'&&!r.bookId&&!r.deletedAt)){await migrateWorldBooks(w.repository);mutated=true;}
 if(bootRecords.some(r=>r.kind==='session'&&!r.deletedAt&&r.arc?.events.some(e=>e.stage==='completed'&&e.status==='applied'))){await backfillCompletions(w.repository);mutated=true;}
 if(bootRecords.some(r=>r.kind==='character'&&!r.deletedAt&&r.worldBookIds===undefined)){await migrateCardWorlds(w.repository);mutated=true;}
 if(bootRecords.some(r=>r.kind==='worldEntry'&&!r.deletedAt&&!r.simpleRulesConfirmed&&Boolean(r.sourceData))){await migrateWorldRules(w.repository);mutated=true;}
 const hasInlineMedia=bootRecords.some(r=>!r.deletedAt&&((r.kind==='character'||r.kind==='persona')&&isDataImageUri(r.avatar)||r.kind==='session'&&isDataImageUri(r.userAvatar)))||Boolean(restoredAppearance&&isDataImageUri(restoredAppearance.background));
 if(hasInlineMedia){await migrateInlineMediaToBlobs(w.repository);mutated=true;}
 const compactRes=await ensureStorageCompacted(w.repository);
 if(compactRes.ran&&(compactRes.compactedRecords>0||compactRes.compactedChanges>0||compactRes.compactedConflicts>0))mutated=true;
 const seededPacks=await ensureBuiltinCharacterPacksSeeded(w.repository);
 if(seededPacks.installed.length>0||seededPacks.installedPersonas.length>0||seededPacks.updatedBindings.length>0||seededPacks.presetLibraryChanged||seededPacks.concurrentlySeeded){
  mutated=true;
  if(seededPacks.presetLibraryChanged||seededPacks.concurrentlySeeded)setPresetRevision(n=>n+1);
 }
 A(mutated?await w.repository.list():bootRecords);
 if(hasInlineMedia){
  const updatedAppearance=await w.repository.setting<Appearance>('uiSettings');
  if(updatedAppearance&&isValidTheme(updatedAppearance.theme))AppearanceState({...defaultAppearance,...updatedAppearance});
 }
}useEffect(()=>{load().then(()=>T('仅本机保存')).catch(e=>E(String(e)));},[]);

const [versionMessage,VersionMessage]=useState<Message>();
const [checkpoints,Checkpoints]=useState<GenerationCheckpoint[]>([]),[activeElsewhere,ActiveElsewhere]=useState(false);
const checkpointWriter=useRef<ReturnType<typeof startCheckpointWriter>|null>(null),activeTask=useRef<{sessionId:string;generationId:string}|null>(null);
useEffect(()=>{Checkpoints(prev=>prev.length?([]):prev);ActiveElsewhere(false);if(!sid||view!=='chat')return;
 let lastSig='';
 function refreshCheckpoints(){try{const tasks=loadGenerationCheckpoints(sid);const nextList=tasks.filter(task=>!!task.text&&!isGenerationActive(task));const nextElsewhere=tasks.some(isGenerationActive);const sig=nextElsewhere+'|'+nextList.map(t=>`${t.generationId}:${t.text.length}:${t.updatedAt??''}`).join(',');if(sig===lastSig)return;lastSig=sig;Checkpoints(nextList);ActiveElsewhere(nextElsewhere);}catch{E('无法读取生成草稿，请检查浏览器存储权限。');}}
 refreshCheckpoints();const timer=setInterval(refreshCheckpoints,3000);window.addEventListener('storage',refreshCheckpoints);
 return()=>{clearInterval(timer);window.removeEventListener('storage',refreshCheckpoints);};
},[sid,view]);
useEffect(()=>{const leave=()=>{generation.current?.abort();checkpointWriter.current?.draft();releaseGenerationOwner();const task=activeTask.current;if(task)void w.repository.endGeneration(task.sessionId,task.generationId);};window.addEventListener('pagehide',leave);return()=>window.removeEventListener('pagehide',leave);},[]);
async function recoverCheckpoint(checkpoint:GenerationCheckpoint){if(isGenerationActive(checkpoint)){E('此任务仍在其他窗口生成，请等待完成。');return;}await run(async()=>{await saveCheckpointReply(w,checkpoint,true);try{await commitMacroChanges(w.repository,checkpoint.macroChanges,checkpoint.generationId);}catch(error){E(error instanceof Error?error.message:'宏变量恢复失败，回复已保留');}clearGenerationCheckpoint(checkpoint);Checkpoints(loadGenerationCheckpoints(sid).filter(task=>!isGenerationActive(task)));setLiveStream(checkpoint.sessionId,'');T('已保存为未完成回复，可继续回复或重新生成。');});}
function discardCheckpoint(checkpoint:GenerationCheckpoint){if(isGenerationActive(checkpoint)||!confirm('丢弃这份未保存的生成草稿？'))return;clearGenerationCheckpoint(checkpoint);Checkpoints(loadGenerationCheckpoints(sid).filter(task=>!isGenerationActive(task)));setLiveStream(checkpoint.sessionId,'');}

useEffect(()=>{const warn=(e:BeforeUnloadEvent)=>{if(dirtyFields.size||generatingSessionIdRef.current){e.preventDefault();}};window.addEventListener('beforeunload',warn);return()=>window.removeEventListener('beforeunload',warn);},[]);
async function run(fn:()=>Promise<unknown>){B(true);E('');try{await fn();await refreshRecords();T('已保存到本机');return true;}catch(e){E(e instanceof Error?e.message:String(e));return false;}finally{B(false);}}
function applySavedRecord(saved:RecordEntity){A(list=>list.some(r=>r.id===saved.id)?list.map(r=>r.id===saved.id?saved:r):[...list,saved]);}
const {chars,sessions,messages,personas,worldEntries,worldBooks}=useMemo(()=>{
 const chars:Character[]=[],sessions:Session[]=[],messages:Message[]=[],personas:Persona[]=[],worldEntries:WorldEntry[]=[],worldBooks:WorldBook[]=[];
 for(const r of all){
  if(r.deletedAt)continue;
  if(r.kind==='character')chars.push(r);
  else if(r.kind==='session')sessions.push(r);
  else if(r.kind==='message')messages.push(r);
  else if(r.kind==='persona')personas.push(r);
  else if(r.kind==='worldEntry')worldEntries.push(r);
  else if(r.kind==='worldBook')worldBooks.push(r);
 }
 return {chars,sessions,messages,personas,worldEntries,worldBooks};
},[all]);
const character=useMemo(()=>chars.find(r=>r.id===cid),[chars,cid]);
const session=useMemo(()=>sessions.find(r=>r.id===sid),[sessions,sid]);
const generatingSession=useMemo(()=>generatingSessionId?sessions.find(r=>r.id===generatingSessionId):undefined,[sessions,generatingSessionId]);
const resolvedSessionPersona=useMemo(()=>session?resolvePersona(session,all):undefined,[session,all]);
const isGroup=isGroupSession(session);
const presentGroupMembers=useMemo(()=>isGroup&&session?getPresentGroupMembers(session,chars):[],[isGroup,session,chars]);
const roundRobinGroupMembers=useMemo(()=>isGroup&&session?getRoundRobinGroupMembers(session,chars):[],[isGroup,session,chars]);
const composerMentionMembers=useMemo(()=>isGroup?presentGroupMembers.map(m=>({id:m.characterId,name:m.displayName,avatar:m.character?.avatar,muted:m.muted,isBard:m.character?.cardRole==='bard'})):undefined,[isGroup,presentGroupMembers]);
const prevOrderedMessagesRef=useRef<Message[]>([]);
const orderedMessages=useMemo(()=>{
 const next=sessionMessages(messages,sid);
 const prev=prevOrderedMessagesRef.current;
 if(prev.length===next.length&&prev.every((m,i)=>m===next[i]))return prev;
 prevOrderedMessagesRef.current=next;
 return next;
},[messages,sid]);
const messageIndices=useMemo(()=>new Map(orderedMessages.map((message,index)=>[message.id,index])),[orderedMessages]);
const displayedMessages=useMemo(()=>contentQuery?orderedMessages.filter(message=>message.text.toLowerCase().includes(contentQuery.toLowerCase())):orderedMessages.slice(-visibleCount),[orderedMessages,contentQuery,visibleCount]);
useEffect(()=>{
 if(pendingJumpFloor===null||view!=='chat')return;
 const targetFloor=pendingJumpFloor;
 const el=messageList.current?.querySelector<HTMLElement>(`article[data-floor="${targetFloor}"]`);
 if(!el)return;
 setPendingJumpFloor(null);
 followLatest.current=false;
 initialScrollUntil.current=0;
 el.scrollIntoView({behavior:'smooth',block:'center'});
 if(jumpHighlightTimerRef.current)clearTimeout(jumpHighlightTimerRef.current);
 jumpHighlightElRef.current?.classList.remove('floor-jump-highlight');
 jumpHighlightElRef.current=el;
 el.classList.remove('floor-jump-highlight');
 void el.offsetWidth;
 el.classList.add('floor-jump-highlight');
 jumpHighlightTimerRef.current=setTimeout(()=>{
  el.classList.remove('floor-jump-highlight');
  if(jumpHighlightElRef.current===el)jumpHighlightElRef.current=null;
 },2200);
},[pendingJumpFloor,displayedMessages,view]);
useEffect(()=>{if(view!=='chat')return;if(!followLatest.current){NewMessages(true);return;}let raf1=0,raf2=0,timer:ReturnType<typeof setTimeout>|undefined;const pinBottom=()=>{const element=messageList.current;if(element&&followLatest.current){element.scrollTop=element.scrollHeight;NewMessages(false);}};pinBottom();raf1=requestAnimationFrame(()=>{pinBottom();raf2=requestAnimationFrame(pinBottom);});if(Date.now()<initialScrollUntil.current){timer=setTimeout(pinBottom,180);}return()=>{cancelAnimationFrame(raf1);cancelAnimationFrame(raf2);if(timer)clearTimeout(timer);};},[orderedMessages,sid,view]);
const messageRenderMeta=useMemo(()=>{
 const map=new Map<string,{choices:ReturnType<typeof replyCandidates>;activeChoiceIdx:number;prevAssistantText?:string}>();
 let lastAssistantId:string|undefined;
 let prevAssistantText:string|undefined;
 const lastMsg=orderedMessages.at(-1);
 if(lastMsg?.role==='assistant'){
  lastAssistantId=lastMsg.id;
  for(let i=orderedMessages.length-2;i>=0;i--){
   if(orderedMessages[i].role==='assistant'){
    prevAssistantText=messageViews(orderedMessages[i],session).display;
    break;
   }
  }
 }
 for(const m of displayedMessages){
  const sd=m.sourceData as {replyAttempts?:unknown[];st?:{swipes?:unknown[]}}|undefined;
  const mayHaveMultiple=m.role==='assistant'&&Boolean(session)&&(
   (Array.isArray(m.replyCandidates)&&m.replyCandidates.length>0)||
   (Array.isArray(sd?.replyAttempts)&&sd.replyAttempts.length>0)||
   (Array.isArray(sd?.st?.swipes)&&sd.st.swipes.length>1)
  );
  const choices=mayHaveMultiple&&session?replyCandidates(m,session,all):[];
  const activeChoiceIdx=choices.length>1?Math.max(0,choices.findIndex(c=>c.identity.candidateId===logicalIdentity(m).candidateId)):0;
  map.set(m.id,{choices,activeChoiceIdx,prevAssistantText:m.id===lastAssistantId?prevAssistantText:undefined});
 }
 return map;
},[displayedMessages,orderedMessages,session,all]);
const selectedMessageIds=useMemo(()=>new Set(selectedMessages.map(b=>b.id)),[selectedMessages]);
const lastActiveMessage=useMemo(()=>{for(let i=orderedMessages.length-1;i>=0;i--){if(!orderedMessages[i].contextExcluded)return orderedMessages[i];}return undefined;},[orderedMessages]);
const sessionSummaries=useMemo(()=>session?all.filter((r):r is Summary=>r.kind==='summary'&&r.sessionId===session.id&&!r.deletedAt):[],[all,session]);
const displayedRegexDepths=useMemo(()=>{
 const depths=new Map<string,number>();
 let count=0;
 for(let i=orderedMessages.length-1;i>=0;i--){
  const role=orderedMessages[i].role;
  if(role==='user'||role==='assistant'){
   depths.set(orderedMessages[i].id,count++);
  }
 }
 return depths;
},[orderedMessages]);
const chosenMessages=selectedMessages;
useEffect(()=>{SelectedMessages([]);BatchMode(false);},[contentQuery,visibleCount]);
async function applyBatch(operation:'delete'|'mark'){const ok=await run(()=>batchMessages(w.repository,sid,chosenMessages,operation));if(ok){SelectedMessages([]);BatchMode(false);}return ok;}
async function exportBatchExcerpt(){
 if(!session||!chosenMessages.length)return;
 const pickedIds=new Set(chosenMessages.map(m=>m.id));
 const picked=orderedMessages.filter(m=>pickedIds.has(m.id));
 const payload={format:'narrative-workbench-excerpt',version:1,exportedAt:new Date().toISOString(),sourceSessionId:session.id,sourceTitle:session.title,messages:picked};
 const jsonStr=JSON.stringify(payload,null,2);
 const url=URL.createObjectURL(new Blob([jsonStr],{type:'application/json'}));
 const link=document.createElement('a');
 link.href=url;
 link.download=(session.title||'对话')+'_摘录_'+picked.length+'条.json';
 link.click();
 setTimeout(()=>URL.revokeObjectURL(url),1000);
 T(`已导出 ${picked.length} 条消息摘录（保留完整结构与元数据）`);
}
async function importBatchExcerpt(file?:File){
 if(!file||!session)return;
 await run(async()=>{
  const parsed=JSON.parse((await file.text()).replace(/^\uFEFF/,''));
  const rawList:Partial<Message>[]=Array.isArray(parsed)?parsed:Array.isArray(parsed?.messages)?parsed.messages:[];
  if(!rawList.length)throw Error('摘录文件中没有可导入的消息。');
  const maxSeq=orderedMessages.reduce((acc,m)=>Math.max(acc,m.storySequence??0),orderedMessages.length);
  const baseTime=Date.now();
  const created:Message[]=rawList.map((m,i)=>{
   const stampTime=new Date(baseTime+i*10).toISOString();
   return {
    id:newId(),
    kind:'message',
    revision:newId(),
    parentRevision:null,
    updatedAt:stampTime,
    deletedAt:null,
    sessionId:session.id,
    role:(m.role==='user'||m.role==='assistant'||m.role==='system')?m.role:'assistant',
    text:String(m.text??''),
    createdAt:stampTime,
    storySequence:maxSeq+i+1,
    speakerName:m.speakerName,
    speakerCharacterId:m.speakerCharacterId,
    specialMemory:m.specialMemory,
    memoryText:m.memoryText,
    specialMemorySnapshot:m.specialMemorySnapshot,
    sourceData:m.sourceData,
    psychologyReport:m.psychologyReport,
    auxiliary:m.auxiliary,
    contextExcluded:m.contextExcluded,
   };
  });
  await w.repository.putMany(created);
  T(`已无损追加导入 ${created.length} 条消息到当前对话末尾`);
 });
}
async function quickDuplicateCharacter(target:Character){
 const clonedSourceData=target.sourceData!==undefined?structuredClone(target.sourceData):undefined;
 if(clonedSourceData&&typeof clonedSourceData==='object'&&!Array.isArray(clonedSourceData)){
  delete (clonedSourceData as Record<string,unknown>).builtinPackId;
 }
 return run(async()=>{
  await w.createCharacter({
   name:target.name+' 副本',
   description:target.description,
   personality:target.personality??'',
   scenario:target.scenario??'',
   firstMessage:target.firstMessage??'',
   exampleDialogue:target.exampleDialogue??'',
   creatorNotes:target.creatorNotes??'',
   tags:target.tags?[...target.tags]:[],
   avatar:target.avatar,
   worldBookIds:target.worldBookIds?[...target.worldBookIds]:[],
   auxiliaryWorldBookIds:target.auxiliaryWorldBookIds?[...target.auxiliaryWorldBookIds]:[],
   personaId:target.personaId??null,
   cardRole:target.cardRole,
   presetId:target.presetId??null,
   modelProfileId:target.modelProfileId??null,
   ...(target.defaultCoreConfig!==undefined?{defaultCoreConfig:structuredClone(target.defaultCoreConfig)}:{}),
   ...(target.defaultCoreTemplateId!==undefined?{defaultCoreTemplateId:target.defaultCoreTemplateId}:{}),
   ...(clonedSourceData!==undefined?{sourceData:clonedSourceData}:{}),
   ...(target.adapters!==undefined?{adapters:structuredClone(target.adapters)}:{}),
   ...(target.presetOverrides!==undefined?{presetOverrides:structuredClone(target.presetOverrides)}:{}),
   ...(target.generationParameters!==undefined?{generationParameters:structuredClone(target.generationParameters)}:{}),
  });
 });
}
const [deleteCharacterTarget,setDeleteCharacterTarget]=useState<Character|null>(null);
function warnOtherSessionGenerating(){
 const activeId=generatingSessionIdRef.current;
 const activeSession=activeId?sessions.find(s=>s.id===activeId):undefined;
 const title=activeSession?.title||'另一个对话';
 PlannedTip(`「${title}」正在后台生成回复，请等待完成或先停止后再发起新生成。`);
}
function isCharacterLockedByGeneration(characterId:string):boolean{
 const activeId=generatingSessionIdRef.current;
 if(!activeId)return false;
 const activeSession=sessions.find(s=>s.id===activeId);
 if(!activeSession)return false;
 if(activeSession.characterId===characterId)return true;
 return Boolean(activeSession.isGroup&&activeSession.groupConfig?.members?.some(m=>m.characterId===characterId));
}
function requestDeleteCharacter(target:Character){
 if(busy)return;
 if(isCharacterLockedByGeneration(target.id)){
  PlannedTip('该角色所在对话正在后台生成，请等待完成或先停止后再删除。');
  return;
 }
 setDeleteCharacterTarget(target);
}
async function removeSession(){if(!session||busy)return false;if(session.id===generatingSessionIdRef.current){E('当前对话正在生成回复，请先停止后再删除会话');return false;}if(loadGenerationCheckpoints(session.id).some(isGenerationActive)){E('其他窗口仍在生成，请停止后再删除会话');return false;}const target=session;const ok=await run(()=>deleteSession(w.repository,target));if(ok){for(const checkpoint of loadGenerationCheckpoints(target.id))clearGenerationCheckpoint(checkpoint);clearSessionDraft(target.id);if(currentViewRef.current.sid===target.id){S('');V0('home');}}return ok;}
async function reply(retry=false,recovery?:'continue'|'regenerate'|'opening',openingGuideText?:string,explicitDraft?:string){
 const currentDraft=explicitDraft??getDraft();
 if(busy||(!retry&&!currentDraft.trim()))return;
 if(sending.current||generatingSessionIdRef.current){warnOtherSessionGenerating();return;}
 const sessionId=sid,actor=character,story=session?resolvePersona(session,all):undefined;if(!actor||!story)return;
 const sessionTitle=session?.title||'对话';
 if((liveStreamRef.current.sessionId===sessionId&&liveStreamRef.current.text)||loadGenerationCheckpoints(sessionId).some(task=>!!task.text&&!isGenerationActive(task))){E('有未完成生成草稿，请先保存为未完成回复或丢弃。');return;}
 appendLog({level:'info',event:'generation.start',message:recovery==='opening'?'AI 自动生成开场开始':recovery?'继续或重新生成请求开始':'新回复请求开始',sessionId});
 sending.current=true;userCancelledGenRef.current=false;beginSessionGeneration(sessionId);E('');
 const controller=new AbortController();generation.current=controller;let received='',persisted=false,target:Message|undefined;setLiveStream(sessionId,'');let macroChanges:MacroChanges|undefined;let checkpoint:GenerationCheckpoint|undefined,writer:ReturnType<typeof startCheckpointWriter>|undefined,heartbeat:ReturnType<typeof setInterval>|undefined;
 try{
  const preSendT0=performance.now();let preSendCursor=preSendT0;const preSendStages:Record<string,number>={};const markPreSend=(stage:string,recCount:number)=>{const now=performance.now(),ms=Math.round(now-preSendCursor);preSendStages[stage]=ms;preSendCursor=now;if(ms>300)appendLog({level:'warn',event:'perf.slow',sessionId,message:`发送准备阶段偏慢：${stage} (${ms}ms)`,meta:{stage,ms,records:recCount,mode:recovery??'normal'}});};
  const requestRecords=await w.repository.list(),liveSession=requestRecords.find(r=>r.id===sessionId),requestActor=requestRecords.find(r=>r.id===actor.id);markPreSend('repository.list',requestRecords.length);if(liveSession?.kind!=='session'||liveSession.deletedAt||requestActor?.kind!=='character'||requestActor.deletedAt)throw Error('会话或人物已不存在');assertPsychologyReady(liveSession);const requestStory=resolvePersona(liveSession,requestRecords);
  checkpoint=createGenerationCheckpoint(sessionId,'');await w.repository.beginGeneration(sessionId,checkpoint.generationId);activeTask.current=checkpoint;heartbeatGeneration();heartbeat=setInterval(()=>{heartbeatGeneration();void w.repository.renewGeneration(sessionId,checkpoint!.generationId).catch(()=>controller.abort());},3000);
  const modelSelection=await loadModelForCharacter(w.repository,requestActor),config=modelSelection.config,key=modelSelection.key;
  if(modelSelection.fallbackReason==='missing_key'){
   throw Error(`人物卡绑定的模型连接「${modelSelection.boundProfileName??requestActor.modelProfileId}」缺少本机 API Key，请先在「模型连接」填写并保存 Key，或切换该人物卡的模型绑定。`);
  }
  if(modelSelection.fallbackReason==='missing_model'){
   throw Error(`人物卡绑定的模型连接「${modelSelection.boundProfileName??requestActor.modelProfileId}」尚未配置模型名称，请先在「模型连接」补全，或切换该人物卡的模型绑定。`);
  }
  if(!config||!key?.trim()||!config.model.trim())throw Error('请先打开“模型连接”，填写并保存地址、Key 和模型。');
  if(modelSelection.fallbackReason==='missing_profile'){
   appendLog({level:'warn',event:'model.binding_fallback',sessionId,message:'原绑定模型连接已不存在，本次已回退使用全局模型',meta:{characterId:requestActor.id,missingProfileId:requestActor.modelProfileId}});
   PlannedTip('原绑定模型连接已不存在，本次已回退使用全局模型');
  }
  const presetState=await loadLibraryEditor(w.repository),preset=resolvePresetFromLibrary(presetState.library,requestActor).preset;resolveChatParameters(config,requestActor,requestStory,preset,undefined);markPreSend('preSend.setup',requestRecords.length);
  const staged=await stageUserSend(w.repository,requestRecords,sessionId,retry?undefined:currentDraft,[...modelSelection.snapshot.guards,...presetState.snapshot.guards]);const stagedRecords=staged.records;markPreSend('stageUserSend',stagedRecords.length);
  if(currentViewRef.current.sid===sessionId)followLatest.current=true;let turns:ChatTurn[]=stagedRecords.filter((m):m is Message=>m.kind==='message'&&m.sessionId===sessionId&&!m.deletedAt&&!m.contextExcluded).sort((a,b)=>(a.createdAt??a.updatedAt).localeCompare(b.createdAt??b.updatedAt));
  let effectiveOpeningGuide:string|undefined=recovery==='opening'?(openingGuideText??''):undefined;
  if(recovery==='opening'){turns=[...turns,{role:'user',text:buildOpeningGenerationUserTurn(effectiveOpeningGuide??'')}];}
  else if(recovery){const last=sessionMessages(stagedRecords.filter((record):record is Message=>record.kind==='message'&&!record.contextExcluded),sessionId).at(-1);if(!last||last.role!=='assistant')throw Error('当前没有可以继续或重新生成的回复');target=last;if(recovery==='regenerate'){turns=turns.filter(turn=>turn.id!==last.id);if(turns.length===0){effectiveOpeningGuide=requestStory.openingGuide??'';turns=[{role:'user',text:buildOpeningGenerationUserTurn(effectiveOpeningGuide)}];}}else turns.push({role:'user',text:'请从上一条未完成回复的断点继续，只输出接续部分，不重复已经写出的文字。'});}if(turns.at(-1)?.role!=='user')throw Error('当前没有等待回复的用户消息。');
  const source=sessionMessages(stagedRecords.filter((record):record is Message=>record.kind==='message'&&!record.contextExcluded),sessionId).at(-1);
  const effectiveGenType=recovery==='opening'?'normal':(recovery??'normal');
  const checkpointRecovery=recovery==='opening'?undefined:recovery;
  setGenStatus(sessionId,'正在编译发送内容…');
  const context=await withPhaseTimeout(controller,120000,()=>prepareContext(w.repository,requestActor,requestStory,preset,stagedRecords,turns,controller.signal,effectiveGenType,{connectionConfig:config,macroFrame:previewMacroFrame.current}),()=>appendLog({level:'warn',event:'generation.timeout',sessionId,message:'发送准备超时',meta:{stage:'prepare'}}));markPreSend('prepareContext',stagedRecords.length);const requestConfig=context.modelConfig;if(!requestConfig)throw Error('有效模型配置缺失，未发送请求');controller.signal.throwIfAborted();await staged.commit();markPreSend('staged.commit',stagedRecords.length);if(!retry){clearSessionDraft(sessionId);await refreshRecords();markPreSend('refreshRecords',stagedRecords.length);}
  checkpoint={...createGenerationCheckpoint(sessionId,config.model,source,target,checkpointRecovery),generationId:checkpoint!.generationId};macroChanges=context.macroChanges;checkpoint.macroChanges=macroChanges;checkpoint.memoryPlan=context.memoryPlan;checkpoint.auxiliaryPlan=context.auxiliaryPlan;
  writer=startCheckpointWriter(checkpoint,()=>E('生成草稿自动保存失败，刷新可能丢失文字。请等待回复保存或先复制文字。'));checkpointWriter.current=writer;writer.flush();previewMacroFrame.current=undefined;setGenStatus(sessionId,'正在等待模型回复…');
  if(currentViewRef.current.sid===sessionId)lastRequest.current=formatPreview(requestConfig.model,requestConfig.kind,context)+'\n\n调用说明：\n'+context.report.join('\n');markPreSend('checkpoint_and_preview',stagedRecords.length);const preSendTotalMs=Math.round(performance.now()-preSendT0);if(preSendTotalMs>800)appendLog({level:'warn',event:'perf.slow',sessionId,message:`发送前准备总耗时偏长 (${preSendTotalMs}ms)`,meta:{stage:'preSend.total',ms:preSendTotalMs,records:stagedRecords.length,mode:recovery??'normal',stages:preSendStages}});
  const text=await withIdleTimeout(controller,120000,touch=>generate(requestConfig,key,context.system,context.turns,controller.signal,t=>{touch();if(!received){setGenStatus(sessionId,'正在生成…');PlannedTip('');}received=t;setLiveStream(sessionId,t);writer?.update(t);},receipt=>{touch();if(checkpoint)checkpoint.nativeDelivery=receipt;},msg=>{touch();setGenStatus(sessionId,msg);PlannedTip(msg);}),()=>appendLog({level:'warn',event:'generation.timeout',sessionId,message:'模型请求超时',meta:{stage:'model'}}));
  if(controller.signal.aborted)throw Error('请求已停止，未自动重试。');
  received=text;checkpoint!.text=text;writer?.flush();await saveCheckpointReply(w,checkpoint!,false);persisted=true;try{await commitMacroChanges(w.repository,macroChanges,checkpoint!.generationId);}catch(error){E(error instanceof Error?error.message:'宏变量提交失败，回复已保留');}if(recovery==='opening'||liveSession.guideState?.pacing==='transition'){try{const latestAfter=(await w.repository.list()).find((r):r is Session=>r.kind==='session'&&r.id===sessionId&&!r.deletedAt);if(latestAfter){const nextGuideState=latestAfter.guideState?.pacing==='transition'?{...latestAfter.guideState,pacing:'normal' as const}:latestAfter.guideState;const nextOpeningGuide=recovery==='opening'?(openingGuideText??''):latestAfter.openingGuide;if(nextGuideState!==latestAfter.guideState||nextOpeningGuide!==latestAfter.openingGuide){await w.save({...latestAfter,guideState:nextGuideState,openingGuide:nextOpeningGuide});}}}catch{}}appendLog({level:'success',event:'generation.end',message:'回复已保存',sessionId});writer?.stop();clearGenerationCheckpoint(checkpoint!);setLiveStream(sessionId,'');await refreshRecords();setGenStatus(sessionId,'回复已保存到本机');
  if(currentViewRef.current.view!=='chat'||currentViewRef.current.sid!==sessionId){PlannedTip(`「${liveSession.title||sessionTitle}」回复已生成并保存`);}
  try{if(story.autoSummary)setGenStatus(sessionId,'回复已保存；正在自动总结…');controller.signal.throwIfAborted();const note=await maybeSummarize(w.repository,story,config,key,controller.signal);if(note){await refreshRecords();setGenStatus(sessionId,note);PlannedTip(note);}else if(story.autoSummary){setGenStatus(sessionId,'回复已保存到本机');}}catch{E(controller.signal.aborted?'回复已保存；后续任务已停止，旧总结保留。':'回复已保存；自动总结失败，旧总结保留，可在按楼层总结中手动重试。');}try{controller.signal.throwIfAborted();const current=(await w.repository.list()).find(r=>r.id===sessionId);if(current?.kind==='session'){if(current.autoScene)setGenStatus(sessionId,'回复已保存；正在自动更新场景…');const note=await autoUpdateScene(w.repository,current,controller.signal);if(note){await refreshRecords();setGenStatus(sessionId,note);}}}catch{E(controller.signal.aborted?'回复已保存；后续任务已停止，原场景保留。':'回复已保存；自动场景更新失败，原状态保留，可手动重试。');}
 }catch(e){appendLog({level:'error',event:'generation.failed',message:userCancelledGenRef.current?'生成已停止':'生成未完成',sessionId,meta:{error:e instanceof Error?{message:e.message,stack:e.stack}:String(e)}});if(e instanceof GenerationInterrupted){received=e.text||received;if(e.nativeDelivery&&checkpoint)checkpoint.nativeDelivery=e.nativeDelivery;}let message=e instanceof Error?e.message:'请求失败';if(received.trim()&&!persisted){try{checkpoint!.text=received;writer?.draft();await saveCheckpointReply(w,checkpoint!,true);persisted=true;try{await commitMacroChanges(w.repository,macroChanges,checkpoint!.generationId);}catch(error){message+=' '+(error instanceof Error?error.message:'宏变量提交失败，回复已保留');}if(recovery==='opening'){try{const latestAfter=(await w.repository.list()).find((r):r is Session=>r.kind==='session'&&r.id===sessionId&&!r.deletedAt);if(latestAfter&&latestAfter.openingGuide!==(openingGuideText??'')){await w.save({...latestAfter,openingGuide:openingGuideText??''});}}catch{}}writer?.stop();clearGenerationCheckpoint(checkpoint!);setLiveStream(sessionId,'');await refreshRecords();message+=' 已收到的文字已保存，并标记为未完成。';}catch{message+=' 文字暂未保存，请复制下方内容后再刷新。';}}const away=currentViewRef.current.view!=='chat'||currentViewRef.current.sid!==sessionId;const outcome=classifyGenerationInterruption({userCancelled:userCancelledGenRef.current,receivedText:received,persisted,away,sessionTitle,errorMessage:message,isGroup:false});if(outcome.kind==='user-cancelled'){T(outcome.statusText);if(outcome.toastTip)PlannedTip(outcome.toastTip);}else{E(outcome.errorMessage??message);T(outcome.statusText);}}
 finally{activeTask.current=null;if(heartbeat)clearInterval(heartbeat);if(checkpoint)await w.repository.endGeneration(sessionId,checkpoint.generationId).catch(()=>E('活动任务关闭失败，将在租约过期后解除保护'));if(!persisted&&(checkpoint?.text||checkpoint?.nativeDelivery)){writer?.draft();if(currentViewRef.current.sid===sessionId){Checkpoints([...loadGenerationCheckpoints(sessionId).filter(task=>!isGenerationActive(task)&&task.generationId!==checkpoint!.generationId),{...checkpoint!}]);}setLiveStream(sessionId,'');}else {writer?.stop();if(checkpoint)clearGenerationCheckpoint(checkpoint);setLiveStream(sessionId,'');}checkpointWriter.current=null;releaseGenerationOwner();generation.current=null;userCancelledGenRef.current=false;sending.current=false;endSessionGeneration(sessionId);}
}
async function generateGroupSpeakerTurn(
 sessionId:string,
 speakerId:string,
 opts?:{recovery?:'continue'|'regenerate';targetMessage?:Message;groupBatchId?:string},
):Promise<{ok:boolean;aborted?:boolean;nextAutoRelayMember?:ReturnType<typeof parseCharacterRelayMention>['nextMember'];speakerName?:string}>{
 if(!sessionId)return {ok:false};
 const controller=new AbortController();
 generation.current=controller;
 let received='',persisted=false;
 setLiveStream(sessionId,'');
 let macroChanges:MacroChanges|undefined;
 let checkpoint:GenerationCheckpoint|undefined,writer:ReturnType<typeof startCheckpointWriter>|undefined,heartbeat:ReturnType<typeof setInterval>|undefined;
 try{
  const requestRecords=await w.repository.list();
  const liveSession=requestRecords.find(r=>r.id===sessionId);
  const requestActor=requestRecords.find(r=>r.id===speakerId);
  if(liveSession?.kind!=='session'||liveSession.deletedAt||!isGroupSession(liveSession))throw Error('群聊会话已不存在');
  if(requestActor?.kind!=='character'||requestActor.deletedAt)throw Error('所选发言角色已不存在');
  const memberConfig=findGroupMemberConfig(liveSession,requestActor.id);
  const requestStory=resolvePersona(liveSession,requestRecords);
  const liveChars=requestRecords.filter((r):r is Character=>r.kind==='character'&&!r.deletedAt);

  checkpoint=createGenerationCheckpoint(sessionId,'',undefined,opts?.targetMessage,opts?.recovery,{speakerCharacterId:requestActor.id,speakerName:requestActor.name,groupBatchId:opts?.groupBatchId});
  await w.repository.beginGeneration(sessionId,checkpoint.generationId);
  activeTask.current=checkpoint;
  heartbeatGeneration();
  heartbeat=setInterval(()=>{heartbeatGeneration();void w.repository.renewGeneration(sessionId,checkpoint!.generationId).catch(()=>controller.abort());},3000);

  const modelSelection=await resolveGroupMemberModel(w.repository,requestActor,memberConfig);
  const config=modelSelection.config,key=modelSelection.key;
  if(modelSelection.fallbackReason==='missing_key'){
   throw Error(`「${requestActor.name}」的模型连接「${modelSelection.boundProfileName??memberConfig?.overrideModelProfileId??requestActor.modelProfileId}」缺少本机 API Key，请先在「模型连接」填写并保存 Key。`);
  }
  if(modelSelection.fallbackReason==='missing_model'){
   throw Error(`「${requestActor.name}」的模型连接「${modelSelection.boundProfileName??memberConfig?.overrideModelProfileId??requestActor.modelProfileId}」尚未配置模型名称，请先补全。`);
  }
  if(!config||!key?.trim()||!config.model.trim())throw Error(`请先为「${requestActor.name}」或在全局「模型连接」填写地址、Key 和模型。`);
  if(modelSelection.overrideFallbackMissing){
   PlannedTip(`「${requestActor.name}」的群内临时模型覆盖已失效，本次已回退到人物卡/全局模型`);
  }else if(modelSelection.fallbackReason==='missing_profile'){
   PlannedTip(`「${requestActor.name}」原绑定模型连接已不存在，本次已回退使用全局模型`);
  }

  const presetState=await loadLibraryEditor(w.repository);
  const presetSelection=resolveGroupMemberPreset(presetState.library,requestActor,memberConfig);
  const preset=presetSelection.preset;
  if(presetSelection.overrideFallbackMissing){
   PlannedTip(`「${requestActor.name}」的群内临时预设覆盖已失效，本次已回退到人物卡/全局预设`);
  }
  resolveChatParameters(config,requestActor,requestStory,preset,undefined);

  if(currentViewRef.current.sid===sessionId)followLatest.current=true;
  const sessionMsgs=sessionMessages(requestRecords.filter((m):m is Message=>m.kind==='message'&&!m.contextExcluded),sessionId);
  let target=opts?.targetMessage;
  let turns:ChatTurn[]=sessionMsgs.map(m=>({role:m.role,text:m.text,id:m.id,messageId:m.id,speakerName:m.speakerName,speakerCharacterId:m.speakerCharacterId}));
  if(opts?.recovery==='regenerate'){
   const last=target??sessionMsgs.at(-1);
   if(!last||last.role!=='assistant')throw Error('当前没有可重新生成的角色发言');
   target=last;
   turns=turns.filter(t=>t.id!==last.id);
  }else if(opts?.recovery==='continue'){
   const last=target??sessionMsgs.at(-1);
   if(!last||last.role!=='assistant')throw Error('当前没有可继续的角色发言');
   target=last;
   turns.push({role:'user',text:`请作为「${requestActor.name}」从上一条未完成回复的断点继续，只输出接续部分，不重复已写出的文字。`});
  }
  const userLabel=requestStory.userName?.trim()||preset.userName||'User';
  const projectedCheck=projectGroupTurnsForSpeaker(turns,requestActor,userLabel,liveChars);
  if(!projectedCheck.length||projectedCheck.at(-1)?.role!=='user'){
   turns=[...turns,{role:'user',text:turns.length?`现在轮到「${requestActor.name}」发言，请自然接续当前场景与对话。`:`场景刚刚展开，请作为「${requestActor.name}」发表开场发言。`}];
  }

  const source=sessionMsgs.at(-1);
  const effectiveGenType=opts?.recovery??'normal';
  setGenStatus(sessionId,`${requestActor.name} 正在准备上下文…`);
  const context=await withPhaseTimeout(controller,120000,()=>prepareContext(w.repository,requestActor,requestStory,preset,requestRecords,turns,controller.signal,effectiveGenType,{connectionConfig:config}),()=>appendLog({level:'warn',event:'generation.timeout',sessionId,message:'群聊发送准备超时',meta:{stage:'prepare',speakerId:requestActor.id}}));
  const requestConfig=context.modelConfig;
  if(!requestConfig)throw Error(`「${requestActor.name}」的有效模型配置缺失，未发送请求`);
  controller.signal.throwIfAborted();

  checkpoint={...createGenerationCheckpoint(sessionId,config.model,source,target,opts?.recovery,{speakerCharacterId:requestActor.id,speakerName:requestActor.name,groupBatchId:opts?.groupBatchId}),generationId:checkpoint!.generationId};
  macroChanges=context.macroChanges;
  checkpoint.macroChanges=macroChanges;
  checkpoint.memoryPlan=context.memoryPlan;
  checkpoint.auxiliaryPlan=context.auxiliaryPlan;
  writer=startCheckpointWriter(checkpoint,()=>E('生成草稿自动保存失败，请等待回复保存或复制文字。'));
  checkpointWriter.current=writer;
  writer.flush();
  setGenStatus(sessionId,`${requestActor.name} 正在等待模型回复…`);
  if(currentViewRef.current.sid===sessionId)lastRequest.current=formatPreview(requestConfig.model,requestConfig.kind,context)+'\n\n调用说明：\n'+context.report.join('\n');

  const rawText=await withIdleTimeout(controller,120000,touch=>generate(requestConfig,key,context.system,context.turns,controller.signal,t=>{touch();if(!received){setGenStatus(sessionId,`${requestActor.name} 正在回复…`);}received=t;setLiveStream(sessionId,t);writer?.update(t);},receipt=>{touch();if(checkpoint)checkpoint.nativeDelivery=receipt;},msg=>{touch();setGenStatus(sessionId,`${requestActor.name}：${msg}`);}),()=>appendLog({level:'warn',event:'generation.timeout',sessionId,message:'群聊模型请求超时',meta:{stage:'model',speakerId:requestActor.id}}));
  if(controller.signal.aborted)throw Error('请求已停止，未自动重试。');

  const relayParsed=parseCharacterRelayMention(rawText,requestActor.id,liveSession,liveChars);
  const finalSavedText=relayParsed.cleanedText.trim()?relayParsed.cleanedText:rawText.trim();
  received=finalSavedText;
  checkpoint!.text=finalSavedText;
  writer?.flush();
  await saveCheckpointReply(w,checkpoint!,false);
  persisted=true;
  try{await commitMacroChanges(w.repository,macroChanges,checkpoint!.generationId);}catch(error){E(error instanceof Error?error.message:'宏变量提交失败，回复已保留');}
  writer?.stop();clearGenerationCheckpoint(checkpoint!);setLiveStream(sessionId,'');
  await refreshRecords();
  setGenStatus(sessionId,`${requestActor.name} 的发言已保存`);

  if(liveSession.autoSummary&&!controller.signal.aborted){
   try{
    const note=await maybeSummarize(w.repository,requestStory,config,key,controller.signal);
    if(note){await refreshRecords();setGenStatus(sessionId,note);}
   }catch{}
  }
  return {ok:true,nextAutoRelayMember:opts?.recovery?undefined:relayParsed.nextMember,speakerName:requestActor.name};
 }catch(e){
  if(e instanceof GenerationInterrupted){received=e.text||received;if(e.nativeDelivery&&checkpoint)checkpoint.nativeDelivery=e.nativeDelivery;}
  let message=e instanceof Error?e.message:'群聊回复请求失败';
  if(received.trim()&&!persisted&&checkpoint){
   try{
    checkpoint.text=stripHiddenRelayTags(received)||received;writer?.draft();
    await saveCheckpointReply(w,checkpoint,true);
    persisted=true;
    writer?.stop();clearGenerationCheckpoint(checkpoint);setLiveStream(sessionId,'');
    await refreshRecords();
    message+=' 已收到的文字已保存，并标记为未完成。';
   }catch{message+=' 文字暂未保存，请复制下方内容后再刷新。';}
  }
  const userCancelled=groupRelayCancelRef.current||userCancelledGenRef.current;
  const away=currentViewRef.current.view!=='chat'||currentViewRef.current.sid!==sessionId;
  const groupTitle=latestChatActionsRef.current.all.find((r):r is Session=>r.kind==='session'&&r.id===sessionId)?.title||'群聊';
  const outcome=classifyGenerationInterruption({userCancelled,receivedText:received,persisted,away,sessionTitle:groupTitle,errorMessage:message,isGroup:true});
  if(outcome.kind==='user-cancelled'){T(outcome.statusText);if(outcome.toastTip)PlannedTip(outcome.toastTip);}
  else{E(outcome.errorMessage??message);T(outcome.statusText);}
  return {ok:false,aborted:userCancelled};
 }finally{
  activeTask.current=null;
  if(heartbeat)clearInterval(heartbeat);
  if(checkpoint)await w.repository.endGeneration(sessionId,checkpoint.generationId).catch(()=>{});
  if(!persisted&&(checkpoint?.text||checkpoint?.nativeDelivery)){
   writer?.draft();
   if(currentViewRef.current.sid===sessionId){
    Checkpoints([...loadGenerationCheckpoints(sessionId).filter(task=>!isGenerationActive(task)&&task.generationId!==checkpoint!.generationId),{...checkpoint!}]);
   }
   setLiveStream(sessionId,'');
  }else{
   writer?.stop();
   if(checkpoint)clearGenerationCheckpoint(checkpoint);
   setLiveStream(sessionId,'');
  }
  checkpointWriter.current=null;
  releaseGenerationOwner();
  generation.current=null;
 }
}

async function runGroupRelayQueue(speakerIds:string[],mode:'single'|'round_robin'|'mention'){
 if(busy||!session||!isGroupSession(session)||!speakerIds.length)return;
 if(sending.current||generatingSessionIdRef.current){warnOtherSessionGenerating();return;}
 if((session.branchState??'active')!=='active'){E('当前群聊已结束或归档，无法继续发言。');return;}
 const sessionId=session.id;
 const groupTitle=session.title||'群聊';
 if((liveStreamRef.current.sessionId===sessionId&&liveStreamRef.current.text)||loadGenerationCheckpoints(sessionId).some(task=>!!task.text&&!isGenerationActive(task))){E('有未完成生成草稿，请先保存为未完成回复或丢弃。');return;}
 sending.current=true;
 beginSessionGeneration(sessionId);
 E('');
 groupRelayCancelRef.current=false;
 userCancelledGenRef.current=false;
 const queue=[...speakerIds];
 const batchId=newId();
 const maxHops=Math.min(4,Math.max(1,session.groupConfig.maxAutoRelayHops??2));
 let autoRelayHops=0;
 let step=0;
 let completedCount=0;
 let activeMode:GroupRelayProgress['mode']=mode;
 try{
  while(queue.length>0&&!groupRelayCancelRef.current){
   const nextId=queue.shift()!;
   step+=1;
   const liveChar=latestChatActionsRef.current.all.find((r):r is Character=>r.kind==='character'&&!r.deletedAt&&r.id===nextId);
   const totalPlanned=step+queue.length;
   setGroupRelayProgress({
    sessionId,
    activeSpeakerId:nextId,
    activeSpeakerName:liveChar?.name??'角色',
    step,
    total:totalPlanned,
    mode:activeMode,
   });
   const res=await generateGroupSpeakerTurn(sessionId,nextId,{groupBatchId:batchId});
   if(!res.ok||groupRelayCancelRef.current)break;
   completedCount+=1;
   // Allow optional character-to-character [[@Name]] auto-relay when queue completes (never expands round_robin)
   if(mode!=='round_robin'&&queue.length===0&&res.nextAutoRelayMember&&autoRelayHops<maxHops&&!groupRelayCancelRef.current){
    autoRelayHops+=1;
    activeMode='auto_relay';
    queue.push(res.nextAutoRelayMember.characterId);
    PlannedTip(`${res.speakerName??'角色'} 交棒给 @${res.nextAutoRelayMember.displayName}（自动接力 ${autoRelayHops}/${maxHops}）`);
   }
  }
  if(completedCount>0&&!groupRelayCancelRef.current&&(currentViewRef.current.view!=='chat'||currentViewRef.current.sid!==sessionId)){
   PlannedTip(`群聊「${groupTitle}」回复已生成并保存`);
  }
 }finally{
  groupRelayCancelRef.current=false;
  userCancelledGenRef.current=false;
  setGroupRelayProgress(null);
  sending.current=false;
  endSessionGeneration(sessionId);
 }
}

async function triggerGroupMessageRecovery(targetMessage:Message,mode:'regenerate'|'continue'){
 if(busy||!session||!isGroupSession(session))return;
 if(sending.current||generatingSessionIdRef.current){warnOtherSessionGenerating();return;}
 const sessionId=session.id;
 const groupTitle=session.title||'群聊';
 const speaker=findMessageSpeaker(targetMessage,session,chars);
 if(!speaker){E('原发言角色已不存在，无法重生成或续写此消息。');return;}
 sending.current=true;beginSessionGeneration(sessionId);E('');
 groupRelayCancelRef.current=false;
 userCancelledGenRef.current=false;
 setGroupRelayProgress({sessionId,activeSpeakerId:speaker.id,activeSpeakerName:speaker.name,step:1,total:1,mode:'single'});
 try{
  const res=await generateGroupSpeakerTurn(sessionId,speaker.id,{recovery:mode,targetMessage});
  if(res.ok&&!groupRelayCancelRef.current&&(currentViewRef.current.view!=='chat'||currentViewRef.current.sid!==sessionId)){
   PlannedTip(`群聊「${groupTitle}」回复已生成并保存`);
  }
 }finally{
  groupRelayCancelRef.current=false;
  userCancelledGenRef.current=false;
  setGroupRelayProgress(null);
  sending.current=false;
  endSessionGeneration(sessionId);
 }
}

function stopCurrentGeneration(){
 userCancelledGenRef.current=true;
 groupRelayCancelRef.current=true;
 generation.current?.abort();
}

const latestChatActionsRef=useRef({reply,triggerGroupMessageRecovery,session,all});
latestChatActionsRef.current={reply,triggerGroupMessageRecovery,session,all};
const [displayPreset,DisplayPreset]=useState<PromptPreset|null>(null);const [presetRevision,setPresetRevision]=useState(0);const [modelRevision,setModelRevision]=useState(0);const [presetOptions,setPresetOptions]=useState<Array<{id:string;name:string}>>([]);const [modelProfileOptions,setModelProfileOptions]=useState<Array<{id:string;name:string;model:string}>>([]);const [globalActiveModelLabel,setGlobalActiveModelLabel]=useState('');const displayPresetSigRef=useRef('');useEffect(()=>{let live=true;void loadPresetForCharacter(w.repository,character).then(({preset:p})=>{if(!live)return;const sig=JSON.stringify(p);if(sig===displayPresetSigRef.current)return;displayPresetSigRef.current=sig;DisplayPreset(p);}).catch(e=>{if(live)E(String(e));});return()=>{live=false;};},[w.repository,presets,presetRevision,character?.id,character?.presetId]);useEffect(()=>{let live=true;void Promise.all([loadLibrary(w.repository).then(lib=>lib.items.map(i=>({id:i.id,name:i.preset.name}))).catch(()=>[]),loadModelProfiles(w.repository).then(list=>list.map(p=>({id:p.id,name:p.name,model:p.config.model}))).catch(()=>[]),loadModelForCharacter(w.repository).then(sel=>sel.config?.model?.trim()||sel.profileName?.trim()||'').catch(()=>'')]).then(([pOpts,mOpts,gModel])=>{if(!live)return;setPresetOptions(pOpts);setModelProfileOptions(mOpts);setGlobalActiveModelLabel(gModel);});return()=>{live=false;};},[w.repository,presets,settings,presetRevision,modelRevision,leftTab]);const boundModelProfile=character?.modelProfileId?modelProfileOptions.find(m=>m.id===character.modelProfileId):undefined;const activeModelLabel=boundModelProfile?(boundModelProfile.model.trim()||boundModelProfile.name.trim()):(globalActiveModelLabel||'未配置模型');const branchStatusSuffix=session&&(session.branchState??'active')!=='active'?(session.branchState==='ended'?' · 已结束':' · 已归档'):'';const headerStatusText=isCurrentSessionGenerating?(generatingStatus||'正在生成…'):busy?(status||'正在处理…'):error?'上次请求未完成':hasDraft?'有未发送草稿':(status&&status!=='仅本机保存'?status:'就绪');const effectiveUserName=resolvedSessionPersona?.userName||displayPreset?.userName||'User';const nativeDisplay=useNativeRegexDisplay(displayedMessages,character,displayPreset,!isGroup&&!!session?.psychology?.enabled,effectiveUserName,displayedRegexDepths);const [dismissedNativeErr,setDismissedNativeErr]=useState('');useEffect(()=>{if(!nativeDisplay.error)setDismissedNativeErr('');},[nativeDisplay.error]);
async function showPreview(explicitSpeakerId?:string){
 if(busy||!session)return;
 const groupActive=isGroupSession(session);
 const targetSpeakerId=groupActive?(explicitSpeakerId||previewSpeakerId||presentGroupMembers[0]?.characterId||session.characterId):character?.id;
 const previewActor=chars.find(c=>c.id===targetSpeakerId)??character;
 if(!previewActor)return;
 B(true);
 try{
  if(groupActive)setPreviewSpeakerId(previewActor.id);
  const currentDraft=getDraft();
  const turns:ChatTurn[]=messages.filter(m=>m.sessionId===sid&&!m.contextExcluded).sort((a,b)=>(a.createdAt??a.updatedAt).localeCompare(b.createdAt??b.updatedAt)).map(m=>({role:m.role,text:m.text,messageId:m.id,speakerName:m.speakerName,speakerCharacterId:m.speakerCharacterId}));
  if(currentDraft.trim())turns.push({role:'user',text:currentDraft});
  const memberConfig=groupActive?findGroupMemberConfig(session,previewActor.id):undefined;
  const [presetLibrary,modelSel]=groupActive
   ?await Promise.all([loadLibrary(w.repository),resolveGroupMemberModel(w.repository,previewActor,memberConfig)])
   :await Promise.all([loadLibrary(w.repository),loadModelForCharacter(w.repository,previewActor)]);
  const presetSelection=groupActive?resolveGroupMemberPreset(presetLibrary,previewActor,memberConfig):resolvePresetFromLibrary(presetLibrary,previewActor);
  const resolvedPreset=presetSelection.preset;
  const resolvedSession=resolvePersona(session,all);
  if(groupActive){
   const userLabel=resolvedSession.userName?.trim()||resolvedPreset.userName||'User';
   const projectedCheck=projectGroupTurnsForSpeaker(turns,previewActor,userLabel,chars);
   if(!projectedCheck.length||projectedCheck.at(-1)?.role!=='user'){
    turns.push({role:'user',text:turns.length?`现在轮到「${previewActor.name}」发言，请自然接续当前场景与对话。`:`场景刚刚展开，请作为「${previewActor.name}」发表开场发言。`});
   }
  }
  const context=await prepareContext(w.repository,previewActor,resolvedSession,resolvedPreset,all,turns,undefined,'normal',{connectionConfig:modelSel.config,macroFrame:groupActive?undefined:previewMacroFrame.current});
  if(!groupActive)previewMacroFrame.current=context.macroFrame;
  const overrideFallbackNotes:string[]=[];
  if('overrideFallbackMissing'in modelSel&&modelSel.overrideFallbackMissing){
   overrideFallbackNotes.push(`「${previewActor.name}」的群内临时模型覆盖已失效，预览与发送将自动回退到人物卡/全局模型。`);
  }
  if('overrideFallbackMissing'in presetSelection&&presetSelection.overrideFallbackMissing){
   overrideFallbackNotes.push(`「${previewActor.name}」的群内临时预设覆盖已失效，预览与发送将自动回退到人物卡/全局预设。`);
  }
  const sourceNote=groupActive
   ?`\n\n群聊发言人配置：${previewActor.name} · 模型来源「${'source'in modelSel&&modelSel.source==='group_override'?'群内临时覆盖':modelSel.isCharacterBound?'人物卡绑定':'全局默认'}」 · 预设来源「${'source'in presetSelection&&presetSelection.source==='group_override'?'群内临时覆盖':presetSelection.isCharacterBound?'人物卡绑定':'全局默认'}（${resolvedPreset.name}）」`+(overrideFallbackNotes.length?`\n回退提示：${overrideFallbackNotes.join(' ')}`:'')
   :'';
  const modelFallbackNote=modelSel.fallbackReason==='missing_key'?`\n\n模型绑定提示：绑定的连接「${modelSel.boundProfileName??previewActor.modelProfileId}」缺少本机 API Key，实际发送前需先补全 Key 或切换绑定。`:modelSel.fallbackReason==='missing_model'?`\n\n模型绑定提示：绑定的连接「${modelSel.boundProfileName??previewActor.modelProfileId}」未填写模型名，实际发送前需先补全。`:modelSel.fallbackReason==='missing_profile'?'\n\n模型绑定提示：原绑定的模型连接已不存在，当前预览与发送将回退使用全局模型。':'';
  setPreviewBreakdown(context.tokenBreakdown??null);
  Preview(formatPreview(context.modelConfig?.model??'未配置',context.modelConfig?.kind??'未配置',context)+sourceNote+modelFallbackNote+'\n\n调用说明：\n'+context.report.join('\n'));
 }catch(e){E(String(e));}finally{B(false);}
}
async function executeSlashCommand(rawInput:string):Promise<boolean>{
 const trimmed=rawInput.trim();
 if(!trimmed.startsWith('/'))return false;
 const parts=trimmed.split(/\s+/),cmd=parts[0].toLowerCase(),arg=parts.slice(1).join(' ').trim();
 if(cmd==='/find'||cmd==='/search'){
  if(!session)throw Error('请先进入一个会话再执行搜索命令');
  D('');
  if(arg.toLowerCase()==='clear'){
   ContentQuery('');
   SearchOpen(false);
   PlannedTip('已清除搜索筛选');
   return true;
  }
  SearchOpen(true);
  ContentQuery(arg);
  if(arg)PlannedTip(`正在搜索「${arg}」`);
  return true;
 }
 if(cmd==='/hide'||cmd==='/unhide'){
  if(!session)throw Error('请先进入一个会话再执行楼层隐藏命令');
  if((session.branchState??'active')!=='active')throw Error('当前会话已结束或归档，不可修改楼层状态');
  const hide=cmd==='/hide';
  await run(async()=>{
   const currentRecords=await w.repository.list();
   const list=sessionMessages(currentRecords.filter((r):r is Message=>r.kind==='message'),session.id);
   if(!list.length)throw Error('当前会话尚无消息');
   const floors=parseFloorTargets(arg,list.length,{allowAll:true,exampleCmd:cmd});
   const updates=floors.map(f=>list[f-1]).filter(m=>Boolean(m)&&Boolean(m.contextExcluded)!==hide).map(m=>({...m,contextExcluded:hide,updatedAt:new Date().toISOString()}));
   if(updates.length)await w.repository.putMany(updates);
   D('');
   await refreshRecords();
   const label=formatFloorSelectionLabel(floors);
   T(hide?`已隐藏 ${label}（不进入 Prompt 上下文）`:`已取消隐藏 ${label}（恢复进入 Prompt 上下文）`);
   PlannedTip(hide?`已隐藏 ${label}`:`已取消隐藏 ${label}`);
  });
  return true;
 }
 if(cmd==='/delete'||cmd==='/del'){
  if(!session)throw Error('请先进入一个会话再执行楼层删除命令');
  if((session.branchState??'active')!=='active')throw Error('当前会话已结束或归档，不可删除消息');
  const currentRecords=await w.repository.list();
  const list=sessionMessages(currentRecords.filter((r):r is Message=>r.kind==='message'),session.id);
  if(!list.length)throw Error('当前会话尚无消息');
  const floors=parseFloorTargets(arg,list.length,{allowLast:true,exampleCmd:'/delete'});
  const targets=floors.map(f=>list[f-1]).filter((m):m is Message=>Boolean(m));
  if(!targets.length)throw Error('未找到可删除的消息');
  const label=formatFloorSelectionLabel(floors);
  if(!confirm(`确定删除 ${label}？删除后不可撤销。`))return true;
  const ok=await run(()=>batchMessages(w.repository,session.id,targets.map(({id,revision})=>({id,revision})),'delete'));
  if(ok){
   D('');
   T(`已删除 ${label}`);
   PlannedTip(`已删除 ${label}`);
  }
  return true;
 }
 if(cmd==='/jump'||cmd==='/goto'||cmd==='/f'){
  if(!session)throw Error('请先进入一个会话再执行楼层跳转命令');
  const total=orderedMessages.length;
  if(!total)throw Error('当前会话尚无消息');
  const token=arg.toLowerCase();
  if(!token)throw Error(`请指定目标楼层，例如：/jump 12、/goto 1 或 /jump bottom（当前共 ${total} 楼）`);
  let targetFloor:number;
  if(['top','first','start','顶部','首楼'].includes(token))targetFloor=1;
  else if(['bottom','last','end','底部','末楼'].includes(token))targetFloor=total;
  else if(/^\d+$/.test(token)){
   targetFloor=Number(token);
   if(targetFloor<1||targetFloor>total)throw Error(`第 ${targetFloor} 楼超出范围（当前共 ${total} 楼）`);
  }else{
   throw Error(`无法识别的楼层参数：${arg}（请输入 1～${total} 的数字，或 top / bottom）`);
  }
  D('');
  if(contentQuery)ContentQuery('');
  followLatest.current=false;
  initialScrollUntil.current=0;
  const needed=total-targetFloor+10;
  if(visibleCount<needed)VisibleCount(needed);
  setPendingJumpFloor(targetFloor);
  PlannedTip(`已跳转至第 ${targetFloor} 楼（共 ${total} 楼）`);
  return true;
 }
 if(cmd==='/summary'){
  if(!session)throw Error('请先进入一个会话');
  D('');MemoryTab('summary');Utility('memory');return true;
 }
 if(cmd==='/book'){
  if(!session)throw Error('请先进入一个会话');
  D('');MemoryTab('book');Utility('memory');return true;
 }
 if(cmd==='/help'||cmd==='/?'){
  D('');
  PlannedTip(formatSlashHelpText());
  return true;
 }
 return false;
}
async function sendGroupUserMessage(rawText:string){
 const trimmed=rawText.trim();
 if(!trimmed||!session||!isGroupSession(session)||busy)return;
 if(session.id===generatingSessionIdRef.current){PlannedTip('当前群聊正在生成中，请稍候或先停止生成。');return;}
 if((session.branchState??'active')!=='active'){E('当前群聊已结束或归档，无法发送消息。');return;}
 const targetId=session.id;
 const ok=await run(async()=>{
  await w.message(targetId,trimmed,'user');
  clearSessionDraft(targetId);
 });
 if(!ok)return;
 const mentioned=extractUserMentions(trimmed,session,chars);
 if(mentioned.length>0){
  void runGroupRelayQueue(mentioned.map(m=>m.characterId),'mention');
 }else{
  T('消息已保存 · 点下方头像或「全员一轮」触发回复');
 }
}
function send(explicitDraft?:string){
 const currentDraft=explicitDraft??getDraft();
 if(currentDraft.trim().startsWith('/')){
  void executeSlashCommand(currentDraft).then(handled=>{
   if(!handled){
    if(isGroup)void sendGroupUserMessage(currentDraft);
    else void reply(false,undefined,undefined,currentDraft);
   }
  }).catch(e=>E(e instanceof Error?e.message:String(e)));
  return;
 }
 if(isGroup){
  void sendGroupUserMessage(currentDraft);
  return;
 }
 void reply(false,undefined,undefined,currentDraft);
}
async function saveCard(draft:CardDraft){const saved=cardEditor&&typeof cardEditor==='object'?await w.updateCharacter(cardEditor,draft):await w.createCharacter(draft);await refreshRecords();T(['人物卡已保存到本机',...(saved.importNotes??[])].join('；'));}
async function saveSession(title:string,background:string,options:ConversationOptions={type:'main'}){return run(async()=>{if(sessionEditor&&sessionEditor!=='new')await w.save({...sessionEditor,title,background,generationParameters:options.generationParameters});else {if(!character)throw Error('请先选择人物');const existing=all.find((r):r is Session=>r.kind==='session'&&!r.deletedAt&&r.id===character.mainSessionId);const created=options.type==='main'&&existing&&!options.replaceMain?existing:await w.startSession(character,title,background,options);navigate({view:'chat',characterId:created.characterId,sessionId:created.id,mode:'chat'},true);}});}
async function exportSession(s:Session,format='jsonl',pureTextOnly=true){await run(async()=>{const records=await w.repository.list(),actor=records.find(r=>r.id===s.characterId);if(actor?.kind!=='character')throw Error('人物不存在');const data=exportChat(s,actor,sessionMessages(records.filter((r):r is Message=>r.kind==='message'),s.id),format==='jsonl',{pureTextOnly});const url=URL.createObjectURL(new Blob([data],{type:format==='jsonl'?'application/x-ndjson':'application/json'}));const link=document.createElement('a');link.href=url;link.download=s.title.replace(/[<>:"/\\|?*]/g,'_')+(pureTextOnly?'':'_含状态')+'.'+format;link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);});}
return <><LazyChunkBoundary fallback={null}>{nativeDisplay.error&&nativeDisplay.error!==dismissedNativeErr&&<DismissibleBanner kind="error" message={`原生显示适配失败，保留原文字视图：${nativeDisplay.error}`} onDismiss={()=>setDismissedNativeErr(nativeDisplay.error??'')}/>}{appearanceOpen&&<AppearancePanel value={appearance} repository={w.repository} onChange={AppearanceState} onClose={()=>AppearanceOpen(false)}/>}{manage&&<Modal label="更多选项" onClose={()=>Manage(false)}><div className="heading"><h2>更多选项</h2><button onClick={()=>Manage(false)}>关闭</button></div><div className="management-list">{(isLiteMode?[
 {label:'预设',run:()=>showPresets(true)},
 {label:'备份恢复',run:()=>Utility('data')},
 {label:'按楼层总结',disabled:!session||isCurrentSessionGenerating,run:()=>{MemoryTab('summary');Utility('memory');}},
 ...(!isGroup?[{label:'角色心境与成长',disabled:!session||isCurrentSessionGenerating,run:()=>Utility('arc')}]:[]),
 ...(!isGroup&&session?[{label:'拉人转群聊',disabled:isCurrentSessionGenerating,run:()=>setForkToGroupSource(session)}]:[]),
 {label:isGroup?'群聊管理':'会话设置',disabled:!session||isCurrentSessionGenerating,run:()=>session&&(isGroup?setGroupManageOpen(true):EditSession(session))},
 {label:'绑定用户人设',disabled:!session||isCurrentSessionGenerating,run:()=>Persona(true)},
 {label:'绑定世界书',disabled:!session||isCurrentSessionGenerating,run:()=>Utility('world')},
 {label:'搜索当前对话',disabled:!session,run:()=>SearchOpen(true)},
 {label:session?.pinned?'取消置顶对话':'置顶当前对话',disabled:!session||isCurrentSessionGenerating,run:()=>session&&void run(()=>w.save({...session,favorite:!session.pinned,pinned:!session.pinned}))},
 ...(!isGroup?[{label:'导入ST对话',disabled:!character,run:()=>ChatImport(true)}]:[]),
 {label:'导出ST JSONL（纯正文）',disabled:!session,run:()=>session&&void exportSession(session,'jsonl',true)},
 {label:'导出完整对话（含状态）',disabled:!session,run:()=>session&&void exportSession(session,'jsonl',false)},
 {label:'删除当前对话',disabled:!session||isCurrentSessionGenerating,run:()=>{if(session&&confirm('软删除当前对话及其消息、总结和会话专属资料？共享人物卡、世界书和人设保留。'))void removeSession();}},
]:[
 {label:'预设',run:()=>showPresets(true)},
 {label:'本地检索',run:()=>Utility('rag')},
 {label:'备份恢复',run:()=>Utility('data')},
 {label:'按楼层总结',disabled:!session||isCurrentSessionGenerating,run:()=>{MemoryTab('summary');Utility('memory');}},
 ...(!isGroup?[{label:'角色心境与成长',disabled:!session||isCurrentSessionGenerating,run:()=>Utility('arc')}]:[]),
 ...(!isGroup?[{label:'场景状态',disabled:!session||isCurrentSessionGenerating,run:()=>Utility('scene')}]:[]),
 ...(!isGroup&&session?[{label:'拉人转群聊',disabled:isCurrentSessionGenerating,run:()=>setForkToGroupSource(session)}]:[]),
 {label:'会话生命周期',disabled:!session||isCurrentSessionGenerating,run:()=>Utility('lifecycle')},
 {label:isGroup?'群聊管理':'会话设置',disabled:!session||isCurrentSessionGenerating,run:()=>session&&(isGroup?setGroupManageOpen(true):EditSession(session))},
 {label:'绑定用户人设',disabled:!session||isCurrentSessionGenerating,run:()=>Persona(true)},
 {label:'绑定世界书',disabled:!session||isCurrentSessionGenerating,run:()=>Utility('world')},
 {label:'搜索当前对话',disabled:!session,run:()=>SearchOpen(true)},
 {label:session?.pinned?'取消置顶对话':'置顶当前对话',disabled:!session||isCurrentSessionGenerating,run:()=>session&&void run(()=>w.save({...session,favorite:!session.pinned,pinned:!session.pinned}))},
 ...(!isGroup?[{label:'导入ST对话',disabled:!character,run:()=>ChatImport(true)}]:[]),
 {label:'导出ST JSONL（纯正文）',disabled:!session,run:()=>session&&void exportSession(session,'jsonl',true)},
 {label:'导出完整对话（含状态）',disabled:!session,run:()=>session&&void exportSession(session,'jsonl',false)},
 {label:'导出消息JSON数组（纯正文）',disabled:!session,run:()=>session&&void exportSession(session,'json',true)},
 {label:'删除当前对话',disabled:!session||isCurrentSessionGenerating,run:()=>{if(session&&confirm('软删除当前对话及其消息、总结和会话专属资料？共享人物卡、世界书和人设保留。'))void removeSession();}},
]).map(action=><button key={action.label} disabled={action.disabled||busy} onClick={()=>{Manage(false);action.run();}}>{action.label}</button>)}</div>{!session&&<p className="hint">总结和会话设置需要先选择会话。</p>}</Modal>}{branch&&session&&<BranchPanel records={all} session={session} message={branch} repository={w.repository} onClose={()=>Branch(null)} onCreated={async s=>{await refreshRecords();navigate({view:'chat',characterId:s.characterId,sessionId:s.id,mode:'chat'});}}/>}{utility==='rag'&&<RagPanel repository={w.repository} onClose={()=>{Utility(null);void refreshRecords();}}/>} {utility==='logs'&&<LogPanel initialTab={logTab} isLiteMode={isLiteMode} repository={w.repository} onClose={()=>Utility(null)}/>} {utility==='data'&&<DataPanel repository={w.repository} onChanged={load} onClose={()=>Utility(null)}/>} {utility==='help'&&<AppHelpModal initialCategory="all" onClose={()=>Utility(null)}/>} {utility==='world'&&session&&<WorldPanel session={session} entries={worldEntries} records={all} workspace={w} onChanged={refreshRecords} onClose={()=>Utility(null)}/>} {utility==='reconcile'&&session&&(character||isGroup)&&(()=>{const reconcileChar=character??presentGroupMembers[0]?.character??chars.find(c=>c.id===session.characterId);if(!reconcileChar)return null;return <PromptReconcilePanel session={session} character={reconcileChar} records={all} messages={messages} draftText={getDraft()} workspace={w} canRegenerate={orderedMessages.at(-1)?.role==='assistant'} tagsRevision={guideTagsRevision} onOpenScene={isGroup?undefined:()=>Utility('scene')} onOpenGlobalLibrary={()=>DirectorNotesOpen(true)} onTagsChanged={()=>setGuideTagsRevision(n=>n+1)} onRegenerate={()=>{if(isGroup&&lastActiveMessage?.role==='assistant')void triggerGroupMessageRecovery(lastActiveMessage,'regenerate');else void reply(true,'regenerate');}} onSaved={saved=>{if(saved)applySavedRecord(saved);else return refreshRecords();}} onClose={()=>Utility(null)}/>;})()} {utility==='memory'&&session&&<MemoryPanel focusArcId={focusArcId} initialTab={memoryTab} onOpenRag={()=>Utility('rag')} session={session} messages={messages} summaries={sessionSummaries} workspace={w} onChanged={refreshRecords} onClose={()=>{FocusArcId(undefined);Utility(null);}}/>} {utility==='lifecycle'&&session&&<SessionLifecyclePanel session={session} records={all} repository={w.repository} onChanged={refreshRecords} onClose={()=>Utility(null)}/>} {utility==='arc'&&session&&!isGroup&&<ArcPanel onOpenResult={id=>{FocusArcId(id);MemoryTab('book');Utility('memory');}} key={session.id+':'+arcTab} initialTab={arcTab} onOpenLegacy={()=>Utility('psychology')} session={session} records={all} repository={w.repository} onChanged={refreshRecords} onClose={()=>{ArcTab('attributes');Utility(null);}} onOpenAdvanced={()=>Utility('auxiliary')}/>} {utility==='psychology'&&session&&!isGroup&&<PsychologyPanel onOpenArc={()=>{ArcTab('attributes');Utility('arc');}} onOpenAdvanced={()=>Utility('auxiliary')} key={session.id} session={session} records={all} repository={w.repository} onChanged={refreshRecords} onClose={()=>Utility(null)}/>} {utility==='auxiliary'&&session&&!isGroup&&<AuxiliaryPanel key={session.id} session={session} records={all} repository={w.repository} onChanged={refreshRecords} onClose={()=>Utility(null)}/>} {utility==='macros'&&session&&<StringMacroPanel key={session.id} session={session} records={all} repository={w.repository} onChanged={refreshRecords} onClose={()=>Utility(null)}/>} {utility==='scene'&&session&&!isGroup&&<ScenePanel session={session} messages={messages} workspace={w} onChanged={refreshRecords} onClose={()=>Utility(null)}/>} {chatImport&&character&&<ChatTransfer repository={w.repository} character={character} books={worldBooks} onClose={()=>ChatImport(false)} onImported={async s=>{await refreshRecords();navigate({view:'chat',characterId:s.characterId,sessionId:s.id,mode:'chat'});}}/>}{resources==='worldEntry'&&<WorldLibrary records={all} workspace={w} onChanged={refreshRecords} onClose={()=>Resources(null)}/>} {resources==='persona'&&<ResourceLibrary mode={resources} items={resources==='persona'?personas:worldEntries} workspace={w} onChanged={refreshRecords} onClose={()=>Resources(null)}/>} {sessionEditor&&<SessionEditor records={all} sessions={sessions.filter(s=>s.characterId===cid)} mainSessionId={character?.mainSessionId} session={sessionEditor==='new'?undefined:sessionEditor} onClose={()=>EditSession(null)} save={saveSession}/>} {persona&&session&&<SessionPersona key={session.id} session={resolvePersona(session,all)} personas={personas} onClose={()=>Persona(false)} save={s=>run(()=>w.save(s))}/>} {presets&&<PresetEditor repository={w.repository} onSaved={()=>setPresetRevision(n=>n+1)} onClose={()=>showPresets(false)}/>} {cardEditor&&<CharacterEditor character={typeof cardEditor==='object'?cardEditor:undefined} deleteLocked={typeof cardEditor==='object'&&cardEditor!==null&&isCharacterLockedByGeneration(cardEditor.id)} records={all} workspace={w} onChanged={refreshRecords} onDeleted={()=>{if(typeof cardEditor==='object'&&cardEditor!==null&&isCharacterLockedByGeneration(cardEditor.id)){PlannedTip('该角色所在对话正在后台生成，请等待完成或先停止后再删除。');return;}CardEditor(null);C('');S('');D('');V0('home');}} initialFile={importFile} importMode={cardEditor==='import'} onClose={()=>{CardEditor(null);ImportFile(undefined);}} onSave={saveCard}/>} {preview!==null&&<Modal label="发送内容预览" onClose={()=>{Preview(null);setPreviewBreakdown(null);}}><h2>发送内容预览</h2>{isGroup&&presentGroupMembers.length>0&&<div className="group-preview-switcher" role="tablist" aria-label="切换群成员预览"><span>切换发言人视角：</span>{presentGroupMembers.map(member=><button key={member.characterId} type="button" role="tab" aria-selected={previewSpeakerId===member.characterId} className={previewSpeakerId===member.characterId?'is-active':''} disabled={busy} onClick={()=>void showPreview(member.characterId)}>{member.displayName}</button>)}</div>}<p className="hint">预览包含本次使用的预设、人设、世界书、记忆与场景记录及调用原因，不含 Key。启用检索时会调用本地模型，不会调用聊天模型。历史消息已用有效摘要替换覆盖的早期消息，按会话的“总结后保留最近楼层”设置保留原文；可在模型连接设置上下文窗口，使用保守估算和输出预留控制请求；不等同于厂商精确计数。</p>{previewBreakdown&&<div className="token-breakdown-card" aria-label="Token 构成透视"><div className="token-breakdown-summary"><strong>本次发送估算约 {previewBreakdown.totalEstimatedTokens} Token</strong><span>可缓存前缀 {previewBreakdown.cacheablePrefixTokens}（{Math.round(previewBreakdown.cacheableRatio*100)}%）· 本轮动态 {previewBreakdown.dynamicTokens}</span></div><div className="token-breakdown-list">{previewBreakdown.items.map(item=><div className="token-breakdown-row" key={item.category}><span className="token-breakdown-label">{item.label}</span><span className="token-breakdown-bar"><i style={{width:`${Math.min(100,Math.max(2,item.percent))}%`}} data-cacheable={item.cacheable?'true':'false'}/></span><span className="token-breakdown-val">{item.tokens} ({item.percent}%)</span></div>)}</div>{previewBreakdown.hints.length>0&&<ul className="token-breakdown-hints">{previewBreakdown.hints.map(hint=><li key={hint}>{hint}</li>)}</ul>}</div>}<pre className="history-preview">{preview}</pre><button onClick={()=>{Preview(null);setPreviewBreakdown(null);}}>关闭</button></Modal>}{groupCreateOpen&&<GroupCreateModal characters={chars} worldBooks={worldBooks} presetOptions={presetOptions} modelProfileOptions={modelProfileOptions} globalModelLabel={globalActiveModelLabel} busy={busy} onClose={()=>setGroupCreateOpen(false)} onCreate={async input=>run(async()=>{const created=await createGroupSession(w,input);navigate({view:'chat',characterId:created.characterId,sessionId:created.id,mode:'chat'},true);})}/>}{forkToGroupSource&&(()=>{const previewInfo=inspectForkableSessionSummary(all,forkToGroupSource);if(!previewInfo.sourceCharacter)return null;return <GroupCreateModal key={'fork:'+forkToGroupSource.id} characters={chars} worldBooks={worldBooks} presetOptions={presetOptions} modelProfileOptions={modelProfileOptions} globalModelLabel={globalActiveModelLabel} forkSource={{session:forkToGroupSource,sourceCharacter:previewInfo.sourceCharacter,messageCount:previewInfo.messageCount,summaryCount:previewInfo.summaryCount}} busy={busy} onClose={()=>setForkToGroupSource(null)} onCreate={async input=>run(async()=>{const result=await forkSessionToGroup(w,{sourceSessionId:forkToGroupSource.id,...input});setForkToGroupSource(null);navigate({view:'chat',characterId:result.session.characterId,sessionId:result.session.id,mode:'chat'},true);T(`已派生新群聊，继承 ${result.copiedMessages} 条纯对话`+(result.copiedSummaries>0?`与 ${result.copiedSummaries} 段纯总结`:''));})}/>;})()}{groupManageOpen&&session&&isGroup&&<GroupManageModal session={session} characters={chars} worldBooks={worldBooks} presetOptions={presetOptions} modelProfileOptions={modelProfileOptions} globalModelLabel={globalActiveModelLabel} busy={busy} onClose={()=>setGroupManageOpen(false)} onSave={async patch=>run(async()=>{const updated=updateGroupConfig({...session,title:patch.title,background:patch.background,worldBookIds:patch.worldBookIds},patch.groupConfig);await w.save(updated);})}/>}{settings&&<ModelSettings repository={w.repository} onClose={()=>showSettings(false)} onSaved={()=>{setModelRevision(n=>n+1);T('模型配置已保存');}}/>}{deleteCharacterTarget&&<CharacterDeleteModal character={deleteCharacterTarget} records={all} repository={w.repository} onClose={()=>setDeleteCharacterTarget(null)} onDeleted={async()=>{const removedId=deleteCharacterTarget.id;setDeleteCharacterTarget(null);await refreshRecords();setPresetRevision(n=>n+1);if(cid===removedId){C('');S('');D('');V0('home');}T('已删除人物卡及所选关联资源');}}/>}{workshopOpen&&<WorkshopPanel repository={w.repository} workspace={w} characters={chars} sessions={sessions} activeCharacterId={cid} activeSessionId={sid} onOpenLibrary={()=>{WorkshopOpen(false);WorkshopLibraryOpen(true);}} onChanged={async()=>{await refreshRecords();setPresetRevision(n=>n+1);}} onClose={()=>WorkshopOpen(false)}/>}{workshopLibraryOpen&&<WorkshopLibraryPanel repository={w.repository} workspace={w} characters={chars} sessions={sessions} activeCharacterId={cid} activeSessionId={sid} onChanged={async()=>{await refreshRecords();setPresetRevision(n=>n+1);}} onClose={()=>WorkshopLibraryOpen(false)}/>}{directorNotesOpen&&<DirectorNotesLibrary repository={w.repository} activeSessionTitle={session&&character?session.title:undefined} activeSessionTagIds={session?.guideState?.activeTagIds} onOpenSessionReconcile={session&&character&&utility!=='reconcile'?()=>{DirectorNotesOpen(false);Utility('reconcile');}:undefined} onChanged={()=>setGuideTagsRevision(n=>n+1)} onClose={()=>DirectorNotesOpen(false)}/>}</LazyChunkBoundary>{specialMemoryDraft&&<Modal label="标记特别记忆 / 记入人物自设" onClose={()=>setSpecialMemoryDraft(null)}>
 <div className="heading">
  <h2>标记特别记忆 / 记入人物自设</h2>
  <button type="button" onClick={()=>setSpecialMemoryDraft(null)}>关闭</button>
 </div>
 <p className="hint">默认「按需召回」平时 0 Token 占用，仅在聊到相关内容时把原话注入上下文；整楼原始引文校验数据保留不变。</p>
 <div style={{display:'flex',gap:12,flexWrap:'wrap',marginBottom:8}}>
  <label style={{display:'inline-flex',alignItems:'center',gap:6}}>
   <input type="radio" name="sm-inject-mode" checked={specialMemoryDraft.injectMode==='recall'} onChange={()=>setSpecialMemoryDraft(d=>d?{...d,injectMode:'recall'}:d)}/>
   按需召回（推荐，平时 0 Token）
  </label>
  <label style={{display:'inline-flex',alignItems:'center',gap:6}}>
   <input type="radio" name="sm-inject-mode" checked={specialMemoryDraft.injectMode==='always'} onChange={()=>setSpecialMemoryDraft(d=>d?{...d,injectMode:'always'}:d)}/>
   始终常驻（每轮注入）
  </label>
 </div>
 <label>
  可选：仅摘录关键几句（留空则保留整楼原文）
  <textarea rows={4} value={specialMemoryDraft.excerpt} placeholder={specialMemoryDraft.message.text.slice(0,180)} onChange={e=>setSpecialMemoryDraft(d=>d?{...d,excerpt:e.target.value}:d)}/>
 </label>
 <label>
  按需触发词（逗号分隔，选填）
  <input value={specialMemoryDraft.keywords} placeholder="例如：过敏, 左肩旧伤, 誓约" onChange={e=>setSpecialMemoryDraft(d=>d?{...d,keywords:e.target.value}:d)}/>
 </label>
 <div className="inline-actions-row">
  <button type="button" className="btn-primary" disabled={busy} onClick={()=>{
   const draft=specialMemoryDraft;
   setSpecialMemoryDraft(null);
   void run(()=>w.save(markSpecialMemory(draft.message,memorySpeaker(draft.message,latestChatActionsRef.current.all),{
    injectMode:draft.injectMode,
    excerpt:draft.excerpt,
    keywords:draft.keywords.split(/[,，、\s]+/).map(s=>s.trim()).filter(Boolean),
   })));
  }}>保存特别记忆</button>
  <button type="button" onClick={()=>setSpecialMemoryDraft(null)}>取消</button>
 </div>
</Modal>}
{externalPending&&<p className="hint" role="status">其他窗口的资料已更新。当前编辑内容保留原版；保存或关闭编辑后，返回列表即可刷新。旧版保存仍会检查冲突。</p>}
<FloatingToast
 kind="error"
 message={error}
 onDismiss={()=>E('')}
 actions={
  <>
   {session&&(error.includes('预设宏来源消息已变化')||error.includes('宏状态待恢复'))&&(
    <button type="button" className="btn-primary" onClick={e=>{e.stopPropagation();E('');Utility('macros');}}>核对ST宏基线</button>
   )}
   {session&&(error.includes('核对并保存新基线')||error.includes('确认新基线'))&&(
    <button type="button" className="btn-primary" disabled={busy} onClick={e=>{e.stopPropagation();E('');void run(async()=>{await confirmAllRecoveryBaselines(w.repository,session.id,'用户一键确认沿用当前状态基线',{forceAuxiliary:true});T('已确认当前状态基线，可继续对话');PlannedTip('已确认当前状态基线，现在可继续发送或重新生成');});}}>一键沿用当前变量继续</button>
   )}
  </>
 }
/>
<FloatingToast kind="status" message={plannedTip} onDismiss={()=>PlannedTip('')}/>
{generatingSessionId&&!(view==='chat'&&sid===generatingSessionId)&&(
 <div className={'bg-generation-bar'+(view==='chat'?' is-in-other-chat':'')} role="status" aria-live="polite" aria-label="后台生成状态">
  <span className="bg-generation-dot" aria-hidden="true"/>
  <span className="bg-generation-info">
   <b>后台生成中 · {generatingSession?.title||'对话'}</b>
   <small>{groupRelayProgress?.sessionId===generatingSessionId?`${groupRelayProgress.activeSpeakerName} 发言中（${groupRelayProgress.step}/${groupRelayProgress.total}）`:(generatingStatus||'正在生成回复…')}</small>
  </span>
  <div className="bg-generation-actions">
   {generatingSession&&(
    <button
     type="button"
     className="bg-generation-jump"
     disabled={busy}
     onClick={()=>{while(closeTopModal()){}navigate({view:'chat',characterId:generatingSession.characterId,sessionId:generatingSession.id,mode:'chat'});}}
    >
     返回查看
    </button>
   )}
   <button type="button" className="bg-generation-stop" onClick={stopCurrentGeneration}>
    停止
   </button>
  </div>
 </div>
)}
 <WorkspaceHome
  sessionId={sid}
  generatingSessionId={generatingSessionId??undefined}
  active={view!=='home'}
  mode="chat"
  characterId={cid}
  disabled={busy}
  activePersona={session?personas.find(p=>p.id===session.personaId):personas[0]}
  leftTab={leftTab}
  onLeftTabChange={LeftTab}
  uiModePreference={uiModePreference}
  effectiveUiMode={effectiveUiMode}
  onChangeUiMode={changeUiMode}
  mobileMemoryContent={<MemoryPsychologyHub liteMode={isLiteMode} onSwitchToFullMode={()=>changeUiMode('full')} onOpenArc={()=>Utility('arc')} session={session} onOpenMemoryBook={()=>{if(!session){E('请先选择一个对话以查看记忆书');return;}FocusArcId(undefined);MemoryTab('book');Utility('memory');}} onOpenMemory={()=>{if(!session){E('请先选择一个对话以查看按楼层总结');return;}MemoryTab('summary');Utility('memory');}} onOpenRetrieval={()=>{if(session){MemoryTab('retrieval');Utility('memory');}else{Utility('rag');}}} onOpenRag={()=>Utility('rag')} onOpenWorld={()=>Resources('worldEntry')} onOpenData={()=>Utility('data')}/>}
  mobileWorkshopContent={<LazyChunkBoundary><WorkshopPanel inline repository={w.repository} workspace={w} characters={chars} sessions={sessions} activeCharacterId={cid} activeSessionId={sid} onOpenLibrary={()=>WorkshopLibraryOpen(true)} onChanged={async()=>{await refreshRecords();setPresetRevision(n=>n+1);}}/></LazyChunkBoundary>}
  leftPanelContent={
   leftTab==='models'?<LazyChunkBoundary><ModelSettings inline repository={w.repository} onClose={()=>LeftTab('contacts')} onSaved={()=>{setModelRevision(n=>n+1);T('模型配置已保存');}}/></LazyChunkBoundary>:
  leftTab==='presets'?<LazyChunkBoundary><PresetEditor inline repository={w.repository} onSaved={()=>setPresetRevision(n=>n+1)} onClose={()=>LeftTab('contacts')}/></LazyChunkBoundary>:
  leftTab==='memory'?<MemoryPsychologyHub liteMode={isLiteMode} onSwitchToFullMode={()=>changeUiMode('full')} onOpenArc={()=>Utility('arc')} session={session} onOpenMemoryBook={()=>{if(!session){E('请先选择一个对话以查看记忆书');return;}FocusArcId(undefined);MemoryTab('book');Utility('memory');}} onOpenMemory={()=>{if(!session){E('请先选择一个对话以查看按楼层总结');return;}MemoryTab('summary');Utility('memory');}} onOpenRetrieval={()=>{if(session){MemoryTab('retrieval');Utility('memory');}else{Utility('rag');}}} onOpenRag={()=>Utility('rag')} onOpenWorld={()=>Resources('worldEntry')} onOpenData={()=>Utility('data')}/>:
  leftTab==='settings'?<SettingsHub appearance={appearance} repository={w.repository} onChangeAppearance={AppearanceState} uiModePreference={uiModePreference} effectiveUiMode={effectiveUiMode} onChangeUiMode={changeUiMode} onOpenStorage={()=>{LogTab('storage');Utility('logs');}} onOpenLogs={()=>{LogTab('logs');Utility('logs');}} onOpenSync={()=>{LogTab('sync');Utility('logs');}} onOpenData={()=>Utility('data')} onRestoreBuiltinPacks={()=>{if(busy)return;void (async()=>{let outcome:Awaited<ReturnType<typeof restoreBuiltinCharacterPacks>>|undefined;const ok=await run(async()=>{outcome=await restoreBuiltinCharacterPacks(w.repository);if(outcome.presetLibraryChanged)setPresetRevision(n=>n+1);});if(!ok||!outcome)return;const parts:string[]=[];if(outcome.restored.length)parts.push(`人物卡：${outcome.restored.join('、')}`);if(outcome.restoredPersonas.length)parts.push(`用户人设：${outcome.restoredPersonas.join('、')}`);if(outcome.updatedBindings.length)parts.push(`已补全绑定：${outcome.updatedBindings.join('、')}`);if(outcome.restoredLibraryCount>0)parts.push(`工坊资料 ${outcome.restoredLibraryCount} 项`);if(parts.length>0){const msg=`已恢复内置资料（${parts.join('；')}）`;T(msg);PlannedTip(msg);}else{T('内置人物卡包、人设与工坊资料均已完整');PlannedTip('于连·索黑尔、托尔金、玛蒂尔德人设与工坊资料库均已存在，无需重复导入。');}})();}} onOpenHelp={()=>Utility('help')}/>:
  undefined
 }
 worldBooks={worldBooks}
 records={all}
 personas={personas}
 presetOptions={presetOptions}
 modelProfileOptions={modelProfileOptions}
 onQuickSaveCharacter={async c=>run(()=>w.save(c))}
 onDuplicateCharacter={quickDuplicateCharacter}
 onDeleteCharacter={requestDeleteCharacter}
 onSelectCharacter={selected=>{
  const latestMsgBySession=new Map<string,string>();
  for(const m of messages){
   const ts=m.createdAt??m.updatedAt;
   const prev=latestMsgBySession.get(m.sessionId);
   if(!prev||ts.localeCompare(prev)>0)latestMsgBySession.set(m.sessionId,ts);
  }
  const latestTimestamp=(sessionItem:Session)=>{
   const msgTs=latestMsgBySession.get(sessionItem.id);
   return msgTs&&msgTs.localeCompare(sessionItem.updatedAt)>0?msgTs:sessionItem.updatedAt;
  };
  const charSessions=sessions
   .filter(s=>!s.isGroup&&s.characterId===selected.id)
   .sort((a,b)=>{
    const pinDiff=Number(Boolean(b.pinned))-Number(Boolean(a.pinned));
    if(pinDiff!==0)return pinDiff;
    return latestTimestamp(b).localeCompare(latestTimestamp(a));
   });
  if(charSessions.length>0){
   return navigate({view:'chat',characterId:selected.id,sessionId:charSessions[0].id,mode:'chat'});
  }
  return navigate({view:'home',characterId:selected.id,mode:'chat'});
 }}
 onLeaveSession={preserve=>navigate({view:'home',characterId:cid,mode:'chat',preserveSession:preserve})}
 onReturnToSession={()=>{if(sid)navigate({view:'chat',characterId:cid,sessionId:sid,mode:'chat'});}}
 mobileNavHidden={isNarrowScreen&&keyboardOpen}
 mobileNavGuardUntil={mobileNavGuardUntil}
 mobileCharacterDetailTick={mobileCharacterDetailTick}
 mobileBackHandlerRef={workspaceBackHandlerRef}
 messages={messages}
 characters={chars}
 sessions={sessions}
 onOpenSession={selected=>navigate({view:'chat',characterId:selected.characterId,sessionId:selected.id,mode:'chat'})}
 onNewCharacter={()=>{if(!busy)CardEditor('new');}}
 onImportCharacter={file=>{if(busy)return;ImportFile(file);CardEditor('import');}}
 onNewSession={startSessionEditor}
 onNewGroupSession={()=>{if(!busy)setGroupCreateOpen(true);}}
 onForkSessionToGroup={target=>{if(busy||target.isGroup)return;if(target.id===generatingSessionIdRef.current){PlannedTip('该对话正在后台生成中，请等待完成或先停止后再转群聊。');return;}setForkToGroupSource(target);}}
 onImportSession={selected=>{if(busy)return;C(selected.id);ChatImport(true);}}
 onEditSession={target=>{if(busy)return;if(target.id===generatingSessionIdRef.current){PlannedTip('该对话正在后台生成中，请等待完成或先停止后再编辑。');return;}EditSession(target);}}
 onRenameSession={async(target,title)=>run(()=>w.save({...target,title}))}
 onTogglePinSession={async target=>run(()=>w.save({...target,pinned:!target.pinned}))}
 onExportSessionJsonl={async target=>exportSession(target,'jsonl',true)}
 onExportSessionFullJsonl={async target=>exportSession(target,'jsonl',false)}
 onDeleteSession={async target=>{
  if(busy)return false;
  if(target.id===generatingSessionIdRef.current){E('该对话正在后台生成中，请停止后再删除会话');return false;}
  if(loadGenerationCheckpoints(target.id).some(isGenerationActive)){E('其他窗口仍在生成，请停止后再删除会话');return false;}
  const ok=await run(()=>deleteSession(w.repository,target));
  if(ok){for(const checkpoint of loadGenerationCheckpoints(target.id))clearGenerationCheckpoint(checkpoint);clearSessionDraft(target.id);if(currentViewRef.current.sid===target.id){S('');V0('home');}}
  return ok;
 }}
 onEditCharacter={selected=>{if(!busy)CardEditor(selected);}}
 onSettings={()=>showSettings(true)}
 onAppearance={()=>AppearanceOpen(true)}
 onPresets={()=>showPresets(true)}
 onWorld={()=>Resources('worldEntry')}
 onPersona={()=>Resources('persona')}
 onLogs={()=>{LogTab('logs');Utility('logs');}}
 onOpenStoragePanel={()=>{LogTab('storage');Utility('logs');}}
 onOpenMemoryPanel={()=>{if(!session){E('请先选择一个对话以查看按楼层总结');return;}MemoryTab('summary');Utility('memory');}}
 onOpenPsychologyPanel={()=>{if(!session){E('请先选择一个对话以查看心理状态');return;}if(isGroup){T('群聊为轻量剧场模式，不启用弧光与心理/属性状态');return;}Utility('arc');}}
 onOpenSyncPanel={()=>{LogTab('sync');Utility('logs');}}
 onOpenDataPanel={()=>Utility('data')}
 onOpenHelp={()=>Utility('help')}
 onOpenWorkshop={()=>WorkshopOpen(true)}
 onOpenWorkshopLibrary={()=>WorkshopLibraryOpen(true)}
 onOpenDirectorNotes={()=>DirectorNotesOpen(true)}
 onManage={()=>Manage(true)}
 infoActions={view==='chat'&&session&&(character||isGroup)?<>
{isGroup?<button disabled={currentSessionBusy} title="群聊成员、临时覆盖与接力管理" aria-label="群聊管理" onClick={()=>setGroupManageOpen(true)}><Icon name="group"/></button>:<button disabled={currentSessionBusy} title="拉人转群聊（保留原单聊，仅继承纯对话与纯总结）" aria-label="拉人转群聊" onClick={()=>setForkToGroupSource(session)}><Icon name="group"/></button>}
<button disabled={currentSessionBusy} title="收藏/置顶当前对话" aria-label="收藏/置顶当前对话" aria-pressed={!!session.favorite} onClick={()=>void run(()=>w.save({...session,favorite:!session.favorite,pinned:!session.favorite}))}><Icon name="star"/></button>
<button disabled={currentSessionBusy} title={isGroup?'群聊名称、成员与临时覆盖':'编辑对话名称、备注'} aria-label={isGroup?'编辑群聊':'编辑对话名称、备注'} onClick={()=>isGroup?setGroupManageOpen(true):EditSession(session)}><Icon name="edit"/></button>
<button disabled={currentSessionBusy} title="查看/绑定/解绑世界书" aria-label="查看/绑定/解绑世界书" aria-pressed={!!session.worldBookIds?.length} onClick={()=>Utility('world')}><Icon name="book"/></button>
<button disabled={currentSessionBusy} title="绑定用户人设" aria-label="绑定用户人设" aria-pressed={!!session.personaId} onClick={()=>Persona(true)}><Icon name="mask"/></button>
<button title="搜索对话" aria-label="搜索对话" aria-expanded={searchOpen} onClick={()=>SearchOpen(!searchOpen)}><Icon name="search"/></button>
<button disabled={currentSessionBusy} title="删除当前对话" aria-label="删除当前对话" onClick={()=>{if(confirm('软删除当前对话及其消息、总结和会话专属资料？共享人物卡、世界书和人设保留。'))void removeSession();}}><Icon name="trash"/></button>
</> :undefined}>
{view==='chat'&&<section className={'conversation '+(reading?'reading-mode':'bubble-mode')}><div className="chat-title"><button type="button" className="chat-back-btn" disabled={busy} aria-label="返回" title="返回" onClick={()=>navigate({view:'home',characterId:cid,preserveSession:true})}><Icon name="back"/></button>{isGroup?<button type="button" className="chat-title-avatar-btn" disabled={currentSessionBusy} aria-label="打开群聊管理" title="群聊成员与临时覆盖管理" onClick={()=>setGroupManageOpen(true)}><span className="group-avatar-collage group-header-collage" aria-hidden="true">{presentGroupMembers.slice(0,4).map(m=>{const u=getDisplayMediaUrl(m.character?.avatar);return u?<img key={m.characterId} src={u} alt="" referrerPolicy="no-referrer"/>:<span key={m.characterId} className="group-collage-fallback">{m.displayName.slice(0,1)}</span>;})}</span></button>:(character&&<button type="button" className="chat-title-avatar-btn" disabled={busy} aria-label={`打开「${character.name}」人物卡页面`} title="打开人物卡页面" onClick={()=>{if(navigate({view:'home',characterId:character.id,preserveSession:true}))setMobileCharacterDetailTick(t=>t+1);}}>{getDisplayMediaUrl(character.avatar)?<img className="chat-title-avatar" src={getDisplayMediaUrl(character.avatar)} alt={character.name}/>:<span className="chat-title-avatar-fallback">{character.name.slice(0,1)}</span>}</button>)}<div className="chat-title-main"><h2 title={session?.title}>{session?.title||'未命名对话'}{branchStatusSuffix}</h2><small className={'chat-title-meta'+(isCurrentSessionGenerating?' is-generating':'')} title={isGroup?`${presentGroupMembers.length} 人在场 · ${headerStatusText}`:`${activeModelLabel} · ${headerStatusText}`}>{isGroup?`${presentGroupMembers.length} 人在场${session?.groupConfig?.allowCharacterMentions?' · 角色@接力已开':''} · ${isCurrentSessionGenerating&&groupRelayProgress?.sessionId===sid?`${groupRelayProgress.activeSpeakerName} 发言中`:headerStatusText}`:`${activeModelLabel} · ${headerStatusText}`}</small></div>{isGroup&&<button type="button" className="group-header-manage-btn" disabled={currentSessionBusy} title="群聊管理（成员、临时模型/预设、@接力）" aria-label="群聊管理" onClick={()=>setGroupManageOpen(true)}><Icon name="group"/><span>群管理</span></button>}<button type="button" className="reading-toggle-btn" aria-label="更多会话操作" title="更多选项（人设、搜索、转群、导出、删除）" disabled={busy} onClick={()=>Manage(true)}><Icon name="more"/></button><button type="button" className="reading-toggle-btn" aria-label={reading?'切换气泡模式':'切换连续阅读模式'} aria-pressed={reading} onClick={()=>Reading(prev=>{const next=!prev;writeChatReadingMode(next);return next;})} title={reading?'切换气泡模式':'切换连续阅读模式'}><Icon name="book-open"/><span aria-hidden="true">/</span><Icon name="message"/></button><button type="button" className="chat-leave-btn" aria-label="离开对话" title="返回" disabled={busy} onClick={()=>navigate({view:'home',characterId:cid})}><Icon name="back"/></button></div>
{searchOpen&&session&&<div className="conversation-search-bar" role="search"><input autoFocus aria-label="搜索当前对话" placeholder="搜索当前对话消息…" value={contentQuery} onChange={event=>ContentQuery(event.target.value)}/>{contentQuery&&<small className="search-match-count">匹配 {displayedMessages.length} / {orderedMessages.length} 条</small>}<button type="button" onClick={()=>{SearchOpen(false);ContentQuery('');}}>关闭搜索</button></div>}
<div className="messages" ref={messageList} onWheel={()=>{initialScrollUntil.current=0;}} onTouchStart={()=>{initialScrollUntil.current=0;}} onPointerDown={()=>{initialScrollUntil.current=0;}} onScroll={event=>{const element=event.currentTarget;const nearBottom=element.scrollHeight-element.scrollTop-element.clientHeight<48;if(!nearBottom&&followLatest.current&&Date.now()<initialScrollUntil.current){element.scrollTop=element.scrollHeight;return;}followLatest.current=nearBottom;if(followLatest.current)NewMessages(false);}}>{!contentQuery&&orderedMessages.length>visibleCount&&<button onClick={()=>{followLatest.current=false;initialScrollUntil.current=0;VisibleCount(v=>v+(isNarrowScreen?30:50));}}>加载更早消息</button>}
{batchMode&&<div className="batch-bar"><span>已选 {chosenMessages.length} 条 / {contentQuery?'搜索结果':'当前已加载消息'} {displayedMessages.length} 条</span><button disabled={currentSessionBusy} onClick={()=>SelectedMessages(displayedMessages.map(({id,revision})=>({id,revision})))}>全选</button><button disabled={currentSessionBusy} onClick={()=>SelectedMessages([])}>全不选</button>{!isGroup&&<button disabled={currentSessionBusy||!chosenMessages.length} onClick={()=>void applyBatch('mark')}>批量标记</button>}<button disabled={currentSessionBusy||!chosenMessages.length} onClick={()=>void exportBatchExcerpt()}><Icon name="download"/> 导出摘录</button><button disabled={currentSessionBusy} onClick={()=>excerptFileRef.current?.click()}><Icon name="upload"/> 导入追加</button><ConfirmButton disabled={currentSessionBusy||!chosenMessages.length} question={'删除当前'+(contentQuery?'搜索结果':'已加载消息')+'中选中的 '+chosenMessages.length+' 条消息？'} onConfirm={()=>applyBatch('delete')}/><button onClick={()=>{BatchMode(false);SelectedMessages([]);}}>退出批量</button></div>}
<input hidden ref={excerptFileRef} type="file" accept=".json,application/json" onChange={e=>{const f=e.target.files?.[0];e.target.value='';if(f)void importBatchExcerpt(f);}}/>
<input hidden ref={attachFileRef} type="file" accept=".txt,.md,.json,text/*" onChange={async e=>{const f=e.target.files?.[0];e.target.value='';if(!f)return;try{const content=await f.text();composerApiRef.current?.appendDraft(`[附件: ${f.name}]\n`+content.slice(0,8000));T(`已附加文件 ${f.name}`);}catch(err){E(String(err));}}}/>
{versionMessage&&session&&<ReplyCandidatePanel message={versionMessage} session={session} records={all} repository={w.repository} onChanged={refreshRecords} onClose={()=>VersionMessage(undefined)}/>}
{displayedMessages.map(message=>{const isLastAssistant=orderedMessages.at(-1)?.id===message.id&&message.role==='assistant';const meta=messageRenderMeta.get(message.id);const choices=meta?.choices??[];const activeChoiceIdx=meta?.activeChoiceIdx??0;const swipe=choices.length>1&&session?{index:activeChoiceIdx,total:choices.length,activeId:choices[activeChoiceIdx]?.identity.candidateId,prev:()=>{const liveSession=latestChatActionsRef.current.session;if(!liveSession)return;const prevId=choices[(activeChoiceIdx-1+choices.length)%choices.length].identity.candidateId;void run(()=>selectReplyCandidate(w.repository,liveSession,message,prevId));},next:()=>{const liveSession=latestChatActionsRef.current.session;if(!liveSession)return;const nextId=choices[(activeChoiceIdx+1)%choices.length].identity.candidateId;void run(()=>selectReplyCandidate(w.repository,liveSession,message,nextId));}}:undefined;const prevAssistantText=meta?.prevAssistantText;const isImportedOrManual=Boolean((message.sourceData as {st?:unknown;manualOpening?:boolean}|undefined)?.st||(message.sourceData as {manualOpening?:boolean}|undefined)?.manualOpening||message.importWarning);const validationTargetText=nativeDisplay.text(message)??messageViews(message,session).display;const validationIssues=!isGroup&&isLastAssistant&&!isImportedOrManual&&displayPreset?.modularConfig?.localValidationEnabled?validateReplyLocally(validationTargetText,prevAssistantText,displayPreset.modularConfig):undefined;const speakerChar=isGroup&&message.role==='assistant'?findMessageSpeaker(message,session,chars):character;const resolvedAvatar=message.role==='user'?resolvedSessionPersona?.userAvatar:speakerChar?.avatar;const resolvedSpeakerName=message.speakerName??(message.role==='user'?(resolvedSessionPersona?.userName||'你'):message.role==='system'?'系统':speakerChar?.name??'角色');return <MessageItem displayText={nativeDisplay.text(message)} displayKinds={nativeDisplay.kinds(message)} validationIssues={validationIssues} onChoose={text=>{if(!getDraft().trim()||confirm('用该选项替换未发送的输入草稿？'))D(text);}} key={message.id} message={message} liteMode={isLiteMode} psychologyEnabled={!isGroup&&!!session?.psychology?.enabled} readOnly={!!session&&(session.branchState??'active')!=='active'} avatar={resolvedAvatar} selected={selectedMessageIds.has(message.id)} onSelect={batchMode?()=>{BatchMode(true);SelectedMessages(prev=>prev.some(baseline=>baseline.id===message.id)?prev.filter(baseline=>baseline.id!==message.id):[...prev,{id:message.id,revision:message.revision}]);}:undefined} index={messageIndices.get(message.id)??0} name={resolvedSpeakerName} charName={speakerChar?.name??character?.name} userName={effectiveUserName} busy={currentSessionBusy} save={text=>run(()=>w.editMessage(message,text))} remove={()=>run(()=>w.deleteMessage(message))} onVersions={()=>VersionMessage(message)} onBranch={()=>Branch(message)} onRegenerate={isLastAssistant?()=>void (isGroup?latestChatActionsRef.current.triggerGroupMessageRecovery(message,'regenerate'):latestChatActionsRef.current.reply(true,'regenerate')):undefined} onContinue={isLastAssistant?()=>void (isGroup?latestChatActionsRef.current.triggerGroupMessageRecovery(message,'continue'):latestChatActionsRef.current.reply(true,'continue')):undefined} swipe={swipe} onMemory={isGroup?undefined:()=>{if(message.specialMemory)return run(()=>w.save({...message,specialMemory:false}));setSpecialMemoryDraft({message,excerpt:'',keywords:'',injectMode:'recall'});return Promise.resolve(true);}}/>;})}{activeElsewhere&&!isCurrentSessionGenerating&&<p role="status">其他窗口正在生成，活动文字不会作为恢复草稿导入。</p>}{!isCurrentSessionGenerating&&checkpoints.map(checkpoint=><article key={checkpoint.generationId}><small>发现未完成生成草稿{checkpoint.speakerName?` · ${checkpoint.speakerName}`:''} · {checkpoint.model} · {checkpoint.mode}</small><MessageContent text={checkpoint.text} psychology={!isGroup&&!!session?.psychology?.enabled}/>{typeof checkpoint.nativeDelivery?.rawArguments==='string'&&<details><summary>原始正文参数（仅数据，未作为剧情执行）</summary><p className="hint">容器未完整验证时，只供查看和复制，不会自动保存为角色回复或执行更新。</p>{partialManuscript(checkpoint.nativeDelivery.rawArguments)&&<><p>可验证的文本前缀：</p><pre className="card-text">{partialManuscript(checkpoint.nativeDelivery.rawArguments)}</pre></>}<pre className="card-text">{checkpoint.nativeDelivery.rawArguments}</pre></details>}<button disabled={currentSessionBusy||!checkpoint.text.trim()} onClick={()=>void recoverCheckpoint(checkpoint)}>保存为未完成回复</button><button disabled={currentSessionBusy} onClick={()=>void navigator.clipboard.writeText(checkpoint.text).catch(()=>E('复制失败，请选中文字复制。'))}>复制草稿</button><button disabled={currentSessionBusy} onClick={()=>discardCheckpoint(checkpoint)}>丢弃草稿</button></article>)}<StreamingBubble ref={streamingBubbleRef} generating={isCurrentSessionGenerating} psychology={!isGroup&&!!session?.psychology?.enabled} speakerName={isCurrentSessionGenerating&&groupRelayProgress?.sessionId===sid?groupRelayProgress.activeSpeakerName:undefined} onStreamTick={scheduleScrollBottom}/>{orderedMessages.length===0&&!isCurrentSessionGenerating&&!checkpoints.length&&session&&isGroup?<div className="group-welcome-card"><h3>{session.title}</h3><p className="group-welcome-members">在场成员：{presentGroupMembers.map(m=>m.displayName).join('、')||'暂无'}</p>{session.background&&<p>{session.background}</p>}<p>发送普通消息后仅保存不抢答，随时点击下方成员头像、在消息里输入 <code>@角色名</code> 或点击「全员一轮」接力发言。</p></div>:(orderedMessages.length===0&&!isCurrentSessionGenerating&&!checkpoints.length&&session&&character?<OpeningGuideCard sessionId={session.id} characterName={character.name} userName={resolvedSessionPersona?.userName||displayPreset?.userName||'你'} macroUserName={effectiveUserName} originalFirstMessage={character.firstMessage} initialGuideText={openingGuideDrafts.current[session.id]} onGuideTextChange={text=>{openingGuideDrafts.current[session.id]=text;}} busy={currentSessionBusy} readOnly={(session.branchState??'active')!=='active'} onGenerateOpening={guideText=>{openingGuideDrafts.current[session.id]=guideText;void reply(true,'opening',guideText);}} onUseManualOpening={async fullText=>{await run(async()=>{const resolvedOpening=expandMacros(fullText,character,resolvedSessionPersona??session,displayPreset?.userName||'User');const created=await w.message(session.id,resolvedOpening,'assistant');await w.save({...created,sourceData:{...(created.sourceData as object??{}),manualOpening:true}});delete openingGuideDrafts.current[session.id];});}}/>:(orderedMessages.length===0&&!isCurrentSessionGenerating&&<Empty text="这段故事尚未开始。"/>))}</div>{newMessages&&<button className="jump-latest" onClick={jumpLatest}>回到最新消息 ↓</button>}
{session?.candidateRecovery&&(
 <div className="attr-chat-banner" role="alert">
  <span>
   <strong>状态基线待恢复：</strong>{session.candidateRecovery.reason}
  </span>
  <button
   type="button"
   className="btn-primary"
   disabled={currentSessionBusy}
   onClick={()=>void run(async()=>{
    await confirmAllRecoveryBaselines(w.repository,session.id);
    T('已确认当前状态基线，可继续对话');
   })}
  >
   一键确认基线
  </button>
  {session.candidateRecovery.macros&&(
   <button type="button" disabled={currentSessionBusy} onClick={()=>Utility('macros')}>
    核对变量宏
   </button>
  )}
  {session.candidateRecovery.auxiliary&&(
   <button type="button" disabled={currentSessionBusy} onClick={()=>Utility('auxiliary')}>
    核对辅助变量
   </button>
  )}
 </div>
)}
{!isGroup&&session?.arc && (session.arc.enabled && session.arc.lastError || session.arc.events.some(e=>e.status==='pending')) && <button className="attr-chat-banner" onClick={()=>{ArcTab('arc');Utility('arc');}}>{session.arc.enabled && session.arc.lastError ? '⚠ 成长分析已暂停' : '● 成长建议待确认'} · 查看</button>}
{!isGroup&&session?.characterStateConfig?.enabled&&((session.characterState?.pending?.length??0)>0||session.characterState?.intimacySuggested&&!session.characterState?.intimacyActive||session.characterState?.intimacyCloseSuggested&&session.characterState?.intimacyActive)&&(
 <div className="attr-chat-banner" role="status">
  {(session.characterState?.pending?.length??0)>0&&(
   <span>
    <strong>人物属性待审核（{session.characterState!.pending.length}）</strong>
    <button type="button" disabled={currentSessionBusy} onClick={()=>{ArcTab('attributes');Utility('arc');}}>前往审核</button>
   </span>
  )}
  {session.characterState?.intimacySuggested&&!session.characterState?.intimacyActive&&(
   <span>
    检测到亲密剧情升温
    <button type="button" disabled={currentSessionBusy} onClick={()=>void run(()=>setSessionIntimacyActive(w.repository,session.id,true))}>开启亲密扩展</button>
    <button type="button" disabled={currentSessionBusy} onClick={()=>void run(()=>setSessionIntimacyActive(w.repository,session.id,'dismiss'))}>忽略</button>
   </span>
  )}
  {session.characterState?.intimacyCloseSuggested&&session.characterState?.intimacyActive&&(
   <span>
    亲密状态已连续平稳，是否收起扩展？
    <button type="button" disabled={currentSessionBusy} onClick={()=>void run(()=>setSessionIntimacyActive(w.repository,session.id,false))}>收起</button>
    <button type="button" disabled={currentSessionBusy} onClick={()=>void run(()=>setSessionIntimacyActive(w.repository,session.id,'dismiss'))}>保持开启</button>
   </span>
  )}
 </div>
)}
{isGroup&&session&&(
 <GroupSpeakerBar
  presentMembers={presentGroupMembers}
  unmutedCount={roundRobinGroupMembers.length}
  busy={currentSessionBusy}
  generating={isCurrentSessionGenerating}
  readOnly={(session.branchState??'active')!=='active'}
  relayProgress={isCurrentSessionGenerating&&groupRelayProgress?.sessionId===sid?groupRelayProgress:null}
  onTriggerSpeaker={member=>void runGroupRelayQueue([member.characterId],'single')}
  onTriggerRoundRobin={()=>void runGroupRelayQueue(roundRobinGroupMembers.map(m=>m.characterId),'round_robin')}
  onStop={stopCurrentGeneration}
  onOpenManage={()=>setGroupManageOpen(true)}
 />
)}
<ChatComposer
 ref={composerApiRef}
 sessionId={sid}
 view={view}
 draftsBySessionRef={chatDraftsBySessionRef}
 personaName={resolvedSessionPersona?.userName||'User'}
 hasActiveGuide={hasActiveGuide(session?.guideState,session?.temporaryPreset?.enabled,validGuideTagIds)}
 busy={currentSessionBusy}
 generating={isCurrentSessionGenerating}
 isLiteMode={isLiteMode}
 canContinueOrRegen={lastActiveMessage?.role==='assistant'}
 canRetryPendingUser={!isGroup&&lastActiveMessage?.role==='user'}
 mentionMembers={composerMentionMembers}
 placeholder={isGroup?'输入台词（可 @角色名 直接点名，或发送后点上方头像）':character?.cardRole==='director'?'输入导演指令、下一幕剧情走向或发送“继续”…':'输入正文 或 /指令'}
 onSend={draftText=>send(draftText)}
 onStop={stopCurrentGeneration}
 onFocusChange={()=>{}}
 onMobileNavGuard={()=>{mobileNavGuardUntil.current=Date.now()+350;}}
 onOpenGuide={()=>Utility('reconcile')}
 onContinue={()=>{
  if(isGroup&&lastActiveMessage?.role==='assistant')void triggerGroupMessageRecovery(lastActiveMessage,'continue');
  else void reply(true,'continue');
 }}
 onRegenerate={()=>{
  if(isGroup&&lastActiveMessage?.role==='assistant')void triggerGroupMessageRecovery(lastActiveMessage,'regenerate');
  else void reply(true,'regenerate');
 }}
 onRetryPendingUser={()=>void reply(true)}
 onBatchMode={()=>{BatchMode(true);SelectedMessages([]);}}
 onPreview={()=>void showPreview()}
 onAttachFile={()=>attachFileRef.current?.click()}
 onPlannedTip={tip=>PlannedTip(tip)}
 onHasDraftChange={setHasDraft}
/></section>}

</WorkspaceHome>
</>;}
function Empty({text}:{text:string}){return <div className="empty">{text}</div>;}

