import {test} from 'node:test';
import assert from 'node:assert/strict';
import {
  APP_MANUAL_SECTIONS,
  buildManualContextForAssistant,
  isAppHelpQuestion,
  searchAppManual
} from '../src/services/app-manual';

test('isAppHelpQuestion distinguishes app/feature questions from fiction writing prompts', () => {
  assert.equal(isAppHelpQuestion('怎么给手机局域网同步？'), true);
  assert.equal(isAppHelpQuestion('总结太慢了，思考强度在哪里关闭？'), true);
  assert.equal(isAppHelpQuestion('世界书的次级关键词和@D深度怎么用？'), true);
  assert.equal(isAppHelpQuestion('这个程序的数据存在哪里？'), true);
  assert.equal(isAppHelpQuestion('废稿标签<cut>有什么用？'), true);

  assert.equal(isAppHelpQuestion('把当前这一段改得更有压迫感'), false);
  assert.equal(isAppHelpQuestion('主角为什么讨厌雨天？'), false);
  assert.equal(isAppHelpQuestion('帮我续写一下林舟推开门之后的对话'), false);
});

test('searchAppManual finds relevant sections by keyword and category', () => {
  const syncHits = searchAppManual('配对码 同步');
  assert.ok(syncHits.length > 0);
  assert.equal(syncHits[0].id, 'lan-sync-and-troubleshooting');

  const modelHits = searchAppManual('思考强度 提速', {category: 'models'});
  assert.ok(modelHits.length > 0);
  assert.equal(modelHits[0].id, 'model-hub-and-reasoning');

  assert.equal(searchAppManual('').length, APP_MANUAL_SECTIONS.length);
});

test('buildManualContextForAssistant returns manual prompt block only for app questions', () => {
  const help = buildManualContextForAssistant('怎么在写作助手里梳理伏笔？');
  assert.equal(help.matched, true);
  assert.ok(help.sections.length >= 1);
  assert.ok(help.promptBlock.includes('【程序内置使用说明（权威资料库）】'));

  const prose = buildManualContextForAssistant('请帮我润色这段描写，让节奏更紧凑');
  assert.equal(prose.matched, false);
  assert.equal(prose.sections.length, 0);
  assert.equal(prose.promptBlock, '');
});
