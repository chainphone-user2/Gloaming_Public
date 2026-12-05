import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {classifyGenerationInterruption} from '../src/services/generation-checkpoint';

const root = process.cwd();
const uiSrc = fs.readFileSync(path.join(root, 'src/ui.tsx'), 'utf8');
const homeSrc = fs.readFileSync(path.join(root, 'src/workspace-home.tsx'), 'utf8');
const bubbleSrc = fs.readFileSync(path.join(root, 'src/streaming-bubble.tsx'), 'utf8');
const cssSrc = fs.readFileSync(path.join(root, 'src/ui-polish.css'), 'utf8');

test('Option A: global workspace navigation is unlocked during background generation', () => {
 assert.equal(
  uiSrc.includes('disabled={busy||generating}'),
  false,
  'WorkspaceHome must not be globally locked by generating state',
 );
 assert.ok(
  uiSrc.includes('generatingSessionId={generatingSessionId??undefined}'),
  'WorkspaceHome receives generatingSessionId for per-session badges and guards',
 );
 assert.equal(
  uiSrc.includes("if(sending.current||busy&&!committed)"),
  false,
  'navigate() must not block switching views/sessions while generating in background',
 );
 assert.equal(
  uiSrc.includes("dirtyFields.add('generation')"),
  false,
  'Generation must not pollute dirtyFields and trigger SPA confirm dialogs on navigation',
 );
 assert.ok(
  uiSrc.includes('dirtyFields.size||generatingSessionIdRef.current'),
  'beforeunload still warns before closing browser tab while generating',
 );
});

test('Option A: streaming state and group relay are isolated by generatingSessionId', () => {
 assert.ok(
  bubbleSrc.includes('setTextImmediate:(text:string)=>void;'),
  'StreamingBubble exposes setTextImmediate for flicker-free re-attach',
 );
 assert.ok(
  uiSrc.includes('streamingBubbleRef.current?.setTextImmediate(liveStreamRef.current.text)'),
  'Returning to the actively generating session hydrates accumulated streamed text immediately',
 );
 assert.ok(
  uiSrc.includes('async function generateGroupSpeakerTurn(\n sessionId:string,'),
  'Group relay turns bind explicit sessionId instead of reading mutable current sid',
 );
 assert.ok(
  uiSrc.includes('const isCurrentSessionGenerating=Boolean(generatingSessionId&&generatingSessionId===sid);'),
  'Active chat controls derive lock state from current session only',
 );
 assert.ok(
  uiSrc.includes('const currentSessionBusy=busy||isCurrentSessionGenerating;'),
  'Chat header/message/composer actions use currentSessionBusy',
 );
 assert.ok(
  uiSrc.includes('clearSessionDraft(sessionId)'),
  'Clearing sent draft targets the originating sessionId without wiping another session draft',
 );
});

test('Option A: floating background bar, session badges, and conflict guards are wired', () => {
 assert.ok(
  uiSrc.includes("className={'bg-generation-bar'+(view==='chat'?' is-in-other-chat':'')}"),
  'Floating background generation bar renders with mobile other-chat modifier when viewing another chat',
 );
 assert.ok(
  uiSrc.includes('while(closeTopModal()){}navigate('),
  'Clicking jump-back on floating background bar closes open modals before switching to generating chat',
 );
 assert.ok(
  uiSrc.includes('warnOtherSessionGenerating()'),
  'Starting a second simultaneous generation shows a helpful background-task notice',
 );
 assert.ok(
  uiSrc.includes('isCharacterLockedByGeneration(target.id)') &&
   uiSrc.includes('deleteLocked={typeof cardEditor===\'object\'&&cardEditor!==null&&isCharacterLockedByGeneration(cardEditor.id)}'),
  'Deleting a character participating in an active background generation is prevented across both list and editor',
 );
 assert.ok(
  uiSrc.includes('previewMacroFrame.current=undefined;'),
  'navigate() clears stale previewMacroFrame when switching sessions',
 );
 assert.ok(
  homeSrc.includes('session-generating-badge'),
  'WorkspaceHome displays live generating badges on active session/contact rows',
 );
 assert.ok(
  homeSrc.includes('disabled={props.disabled||sessionGenerating}'),
  'Destructive session menu actions are disabled only on the generating session',
 );
 assert.ok(
  cssSrc.includes('.bg-generation-bar') &&
   cssSrc.includes('z-index:90;') &&
   cssSrc.includes('.bg-generation-bar.is-in-other-chat') &&
   cssSrc.includes('.session-generating-badge'),
  'CSS keeps background bar below modals (z-index:90) and moves it to top when inside another mobile chat',
 );
});

test('P1-1 runtime: classifyGenerationInterruption distinguishes user cancellation from timeout and preserves partial-save failures', () => {
 // 1. Timeout abort (userCancelled = false) MUST surface error, never swallow as "请求已停止"
 const timeoutRes = classifyGenerationInterruption({
  userCancelled: false,
  receivedText: '',
  persisted: false,
  away: false,
  sessionTitle: '旧书店夜谈',
  errorMessage: '模型长时间无响应（已超时），请重试。',
  isGroup: false,
 });
 assert.equal(timeoutRes.kind, 'error');
 assert.equal(timeoutRes.errorMessage, '模型长时间无响应（已超时），请重试。');
 assert.equal(timeoutRes.statusText, '请求未完成，未自动重试');

 // 2. Timeout while user navigated away prefixes the originating session title
 const awayTimeoutRes = classifyGenerationInterruption({
  userCancelled: false,
  receivedText: '半截回复',
  persisted: true,
  away: true,
  sessionTitle: '旧书店夜谈',
  errorMessage: '模型请求超时。已收到的文字已保存，并标记为未完成。',
  isGroup: false,
 });
 assert.equal(awayTimeoutRes.kind, 'error');
 assert.equal(awayTimeoutRes.errorMessage, '「旧书店夜谈」：模型请求超时。已收到的文字已保存，并标记为未完成。');

 // 3. User actively clicked stop AND partial text persisted cleanly -> user-cancelled
 const cleanStopAway = classifyGenerationInterruption({
  userCancelled: true,
  receivedText: '半截回复',
  persisted: true,
  away: true,
  sessionTitle: '旧书店夜谈',
  errorMessage: '请求已停止',
  isGroup: false,
 });
 assert.equal(cleanStopAway.kind, 'user-cancelled');
 assert.equal(cleanStopAway.statusText, '已停止「旧书店夜谈」的后台生成');
 assert.equal(cleanStopAway.toastTip, '已停止「旧书店夜谈」的后台生成');

 // 4. User clicked stop, had received text, BUT saving partial draft FAILED -> MUST surface error!
 const saveFailOnStop = classifyGenerationInterruption({
  userCancelled: true,
  receivedText: '重要半截草稿',
  persisted: false,
  away: false,
  sessionTitle: '三人小群',
  errorMessage: '请求已停止 文字暂未保存，请复制下方内容后再刷新。',
  isGroup: true,
 });
 assert.equal(saveFailOnStop.kind, 'error');
 assert.ok(saveFailOnStop.errorMessage?.includes('文字暂未保存'));

 // 5. Group user stop with no unsaved partial text -> clean user-cancelled message
 const cleanGroupStop = classifyGenerationInterruption({
  userCancelled: true,
  receivedText: '',
  persisted: false,
  away: false,
  sessionTitle: '三人小群',
  errorMessage: '请求已停止',
  isGroup: true,
 });
 assert.equal(cleanGroupStop.kind, 'user-cancelled');
 assert.equal(cleanGroupStop.statusText, '已停止本轮回复');

 // Verify ui.tsx wires userCancelledGenRef and classifyGenerationInterruption in both single and group paths
 assert.ok(uiSrc.includes('const userCancelledGenRef=useRef(false);'));
 assert.ok(uiSrc.includes('userCancelledGenRef.current=true;'));
 assert.ok(uiSrc.includes('classifyGenerationInterruption({userCancelled:userCancelledGenRef.current'));
 assert.ok(uiSrc.includes('classifyGenerationInterruption({userCancelled,receivedText:received,persisted,away,sessionTitle:groupTitle'));
});

