import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import 'fake-indexeddb/auto';
import { stamp, type WorldBook, type WorldEntry } from '../src/core/models';
import { Repository } from '../src/data/repository';
import { createDefaultPreset } from '../src/services/preset';
import { buildContextualRetrievalQuery } from '../src/services/memory/retrieval';
import { prepareContext } from '../src/services/request-context';
import { Workspace } from '../src/services/workspace';

test('Wave 2 RP short/deictic turn contextualization enriches terse replies without diluting long detailed prompts', () => {
  const turns = [
    { role: 'user', text: '你还记得去年冬天在北码头找到的铜钥匙吗？' },
    { role: 'assistant', text: '他盯着你掌心的铜钥匙，呼吸微微一顿：“你从哪儿拿到它的？”' },
    { role: 'user', text: '真的？' },
  ];
  const shortQuery = buildContextualRetrievalQuery(turns);
  assert.ok(shortQuery.startsWith('真的？\n'));
  assert.ok(shortQuery.includes('铜钥匙'), 'Short RP reply should pull immediate prior turn context for retrieval');

  const deicticLongEnough = [
    { role: 'user', text: '昨晚在档案室暗格里找到的那封信，你打算怎么处理？' },
    { role: 'assistant', text: '我把它锁进了保险柜最底层，除了你没人知道密码。' },
    { role: 'user', text: '那个东西你真的确定没有被人动过吗，我总觉得哪里不对劲。' },
  ];
  const deicticQuery = buildContextualRetrievalQuery(deicticLongEnough);
  assert.ok(deicticQuery.includes('档案室') || deicticQuery.includes('保险柜'));

  const detailedTurn = [
    { role: 'user', text: '上一轮说过灯塔的事。' },
    {
      role: 'user',
      text: '今天天气晴朗，我们直接前往城南的旧图书馆查阅十九世纪航海日志与港口潮汐记录，不要再提北码头的事。',
    },
  ];
  assert.equal(buildContextualRetrievalQuery(detailedTurn), detailedTurn[1].text);
});

test('Wave 2 prepareContext recalls short RP subtext memories and deduplicates floor summaries fully inside recentIds', async () => {
  const repository = new Repository('wave2-rp-' + crypto.randomUUID());
  const workspace = new Workspace(repository);
  try {
    const actor = await workspace.character('陆沉', '习惯克制情绪的刑侦顾问');
    const session = await workspace.session(actor.id, '短句潜台词测试', '');
    const m1 = await workspace.message(session.id, '十年前北码头仓库那场大火，证物室的铜钥匙其实一直锁在你抽屉里。', 'assistant');
    const m2 = await workspace.message(session.id, '别提那场火了，我们只谈眼前的案子。', 'user');

    // Create a floor summary whose sources are 100% inside recentIds (keepRecent=10)
    const book: WorldBook = {
      ...stamp('worldBook'),
      kind: 'worldBook',
      title: '[主线记忆] 陆沉',
      enabled: true,
      binding: 'character',
      targetId: actor.id,
    };
    const recentFloorEntry: WorldEntry = {
      ...stamp('worldEntry'),
      kind: 'worldEntry',
      bookId: book.id,
      title: '第1—2楼总结',
      content: 'RECENT_OVERLAP_FLOOR_SUMMARY',
      category: 'memory',
      enabled: false,
      historyRange: { from: 1, to: 2 },
      historySources: [
        { id: m1.id, text: m1.text },
        { id: m2.id, text: m2.text },
      ],
    };
    const retrievedContainer: WorldEntry = {
      ...stamp('worldEntry'),
      kind: 'worldEntry',
      bookId: book.id,
      title: '检索总结注入',
      content: '',
      category: 'memory',
      enabled: true,
      mode: 'always',
      placement: 'before',
    };
    const recallMemory: WorldEntry = {
      ...stamp('worldEntry'),
      kind: 'worldEntry',
      bookId: book.id,
      title: '证物约定',
      content: '如果提及证物或火场遗物，陆沉会想起十年前失踪的线人。',
      category: 'setting',
      enabled: true,
      mode: 'semantic',
      placement: 'before',
    };
    await repository.putMany([book, recentFloorEntry, retrievedContainer, recallMemory]);
    const savedSess = await workspace.save({ ...session, historyBookId: book.id, worldBookIds: [book.id] });

    const records = await repository.list();
    const ctx = await prepareContext(repository, actor, savedSess, createDefaultPreset(), records, [
      { role: 'assistant', text: m1.text, messageId: m1.id },
      { role: 'user', text: m2.text, messageId: m2.id },
      { role: 'assistant', text: '你难道还信得过他交给你的那把钥匙？', },
      { role: 'user', text: '……你什么意思？' },
    ]);

    assert.ok(ctx.report.some(r => r.includes('简短对话增强')), 'Short RP reply triggers contextual retrieval note');
    const fullText = ctx.turns.map(t => t.text).join('\n');
    assert.equal(fullText.includes('RECENT_OVERLAP_FLOOR_SUMMARY'), false, 'Floor summary 100% covered by recentIds must not be redundantly injected');
  } finally {
    await repository.close();
  }
});

test('Mobile UI & UX regression contracts: SelectMenu no autoFocus, composer placeholder, two-line header, nav restoration, and swipe containment', () => {
  const root = process.cwd();

  const selectMenuSrc = fs.readFileSync(path.join(root, 'src/select-menu.tsx'), 'utf8');
  assert.equal(selectMenuSrc.includes('autoFocus'), false, 'Dropdown search input must never autoFocus and summon soft keyboard');
  assert.ok(selectMenuSrc.includes('el.blur()'), 'Opening SelectMenu blurs active editable inputs to keep keyboard dismissed');

  const composerSrc = fs.readFileSync(path.join(root, 'src/chat-composer.tsx'), 'utf8');
  assert.ok(composerSrc.includes("placeholder={props.placeholder??'输入正文 或 /指令'}"), 'Composer placeholder updated');

  const uiSrc = fs.readFileSync(path.join(root, 'src/ui.tsx'), 'utf8');
  assert.equal(uiSrc.includes('ConversationIdentity'), false, 'Verbose ConversationIdentity accordion removed from chat header');
  assert.ok(uiSrc.includes('chat-title-meta'), 'Compact two-line header renders chat-title-meta line');
  assert.ok(uiSrc.includes('activeModelLabel'), 'Chat header second line displays active model name');
  assert.ok(uiSrc.includes('mobileNavHidden={isNarrowScreen&&keyboardOpen}'), 'Mobile bottom nav visibility tracks actual keyboardOpen state cleanly');
  assert.ok(uiSrc.includes("active.matches('.composer textarea')"), 'Closing soft keyboard clears lingering textarea focus');

  const workbenchCss = fs.readFileSync(path.join(root, 'src/workbench.css'), 'utf8');
  assert.equal(workbenchCss.includes('#root>.workbench-home.mode-chat{\n  display:flex!important;flex-direction:column;width:100%;max-width:100vw;height:100dvh'), false);
  assert.ok(workbenchCss.includes('height:100%;overflow-x:hidden;'), 'Mobile workbench inherits #root height');

  const polishCss = fs.readFileSync(path.join(root, 'src/ui-polish.css'), 'utf8');
  assert.ok(polishCss.includes('touch-action:pan-y'), 'Swipe containers prevent horizontal browser overscroll hijacking');
  assert.ok(polishCss.includes('.edge-back-indicator.is-ready'), 'Edge back cue supports ready highlight');
});
