import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  SLASH_COMMANDS,
  formatFloorSelectionLabel,
  formatSlashHelpText,
  matchSlashCommands,
  parseFloorTargets,
} from '../src/services/slash-commands';

test('matchSlashCommands matches slash prefixes, aliases, and closes after space', () => {
  assert.equal(matchSlashCommands('').length, 0);
  assert.equal(matchSlashCommands('hello /find').length, 0);
  assert.equal(matchSlashCommands('/').length, SLASH_COMMANDS.length);

  const fMatches = matchSlashCommands('/f').map(c => c.name);
  assert.deepEqual(fMatches, ['find', 'jump']);

  const delMatches = matchSlashCommands('/del').map(c => c.name);
  assert.deepEqual(delMatches, ['delete']);

  const searchMatches = matchSlashCommands('/se').map(c => c.name);
  assert.deepEqual(searchMatches, ['find']);

  const jumpMatches = matchSlashCommands('/j').map(c => c.name);
  assert.deepEqual(jumpMatches, ['jump']);

  // Once space is entered after command token, autocomplete hides
  assert.equal(matchSlashCommands('/find 关键词').length, 0);
  assert.equal(matchSlashCommands('/delete ').length, 0);
});

test('parseFloorTargets supports single, ranges, comma lists, all, last N, and validates bounds', () => {
  assert.deepEqual(parseFloorTargets('4', 10), [4]);
  assert.deepEqual(parseFloorTargets('2-4, 7', 10), [2, 3, 4, 7]);
  assert.deepEqual(parseFloorTargets('1，3 5~6', 10), [1, 3, 5, 6]);
  assert.deepEqual(parseFloorTargets('all', 3, { allowAll: true }), [1, 2, 3]);
  assert.deepEqual(parseFloorTargets('last', 8, { allowLast: true, exampleCmd: '/delete' }), [8]);
  assert.deepEqual(parseFloorTargets('last 3', 8, { allowLast: true, exampleCmd: '/delete' }), [6, 7, 8]);
  assert.deepEqual(parseFloorTargets('last 99', 4, { allowLast: true, exampleCmd: '/delete' }), [1, 2, 3, 4]);
  assert.deepEqual(parseFloorTargets('末楼 2', 5, { allowLast: true, exampleCmd: '/delete' }), [4, 5]);

  assert.throws(() => parseFloorTargets('', 5, { allowLast: true, exampleCmd: '/delete' }), /请指定楼层号或范围/);
  assert.throws(() => parseFloorTargets('12', 5), /超出范围/);
  assert.throws(() => parseFloorTargets('6-3', 10), /楼层范围无效/);
  assert.throws(() => parseFloorTargets('abc', 10), /无法识别的楼层参数/);
  assert.throws(() => parseFloorTargets('1', 0), /尚无消息/);
});

test('formatFloorSelectionLabel and formatSlashHelpText format readable summaries', () => {
  assert.equal(formatFloorSelectionLabel([]), '');
  assert.equal(formatFloorSelectionLabel([3]), '第 3 楼');
  assert.equal(formatFloorSelectionLabel([2, 4]), '第 2、4 楼');
  assert.equal(formatFloorSelectionLabel([2, 3, 4, 5]), '第 2—5 楼（共 4 楼）');
  assert.equal(formatFloorSelectionLabel([1, 3, 5, 7, 9]), '第 1…9 楼（共 5 楼）');

  const help = formatSlashHelpText();
  assert.match(help, /\/find \[关键词\]/);
  assert.match(help, /\/delete <楼层\|last \[N\]>/);
  assert.match(help, /\/jump/);
  assert.match(help, /\/hide/);
  assert.match(help, /\/unhide/);
});

test('chat header cleanup, session settings relocation, slash autocomplete, and lite mode UI contracts', () => {
  const root = process.cwd();
  const uiTsx = fs.readFileSync(path.join(root, 'src/ui.tsx'), 'utf8');
  const workspaceHomeTsx = fs.readFileSync(path.join(root, 'src/workspace-home.tsx'), 'utf8');
  const composerTsx = fs.readFileSync(path.join(root, 'src/chat-composer.tsx'), 'utf8');
  const logPanelTsx = fs.readFileSync(path.join(root, 'src/log-panel.tsx'), 'utf8');
  const messageItemTsx = fs.readFileSync(path.join(root, 'src/message-item.tsx'), 'utf8');
  const memoryHubTsx = fs.readFileSync(path.join(root, 'src/memory-psychology-hub.tsx'), 'utf8');
  const polishCss = fs.readFileSync(path.join(root, 'src/ui-polish.css'), 'utf8');

  // 1. Top-right ConversationMenu & OneShotParameterDialog removed from chat header
  assert.ok(!uiTsx.includes('<ConversationMenu'), 'ConversationMenu should be removed from chat header');
  assert.ok(!uiTsx.includes('OneShotParameterDialog'), 'OneShotParameterDialog should be removed');

  // 2. Session settings relocated to session list menu
  assert.ok(workspaceHomeTsx.includes('onEditSession'), 'WorkspaceHome should accept onEditSession');
  assert.ok(workspaceHomeTsx.includes('会话设置'), 'WorkspaceHome menu should expose 会话设置');
  assert.ok(uiTsx.includes('onEditSession='), 'ui.tsx should pass onEditSession to WorkspaceHome');

  // 3. /find & /delete wired in executeSlashCommand + autocomplete popover in ChatComposer
  assert.match(uiTsx, /cmd\s*===\s*'\/find'/, 'ui.tsx should handle /find command');
  assert.match(uiTsx, /cmd\s*===\s*'\/delete'/, 'ui.tsx should handle /delete command');
  assert.ok(composerTsx.includes('composer-slash-menu'), 'ChatComposer should render slash autocomplete menu');
  assert.ok(composerTsx.includes('matchSlashCommands'), 'ChatComposer should use matchSlashCommands');

  // 4. Batch mode kept available in lite mode
  assert.ok(
    composerTsx.includes('批量处理（删/导/追）'),
    'ChatComposer should retain batch mode menu item',
  );
  assert.ok(
    !composerTsx.includes('{!props.isLiteMode && (\n                  <button\n                    type="button"\n                    className="composer-menu-item"\n                    onClick={() => { setMenuOpen(false); props.onEnterBatch(); }}'),
    'Batch mode should no longer be gated behind !props.isLiteMode',
  );

  // 5. Lite mode hides runtime logs tab in LogPanel, hides debug details in MessageItem, and removes footer hints
  assert.match(uiTsx, /document\.documentElement\.dataset\.uiMode\s*=\s*effectiveUiMode/, 'ui.tsx should sync dataset.uiMode');
  assert.ok(uiTsx.includes('isLiteMode={isLiteMode}'), 'ui.tsx should pass isLiteMode to LogPanel');
  assert.ok(uiTsx.includes('liteMode={isLiteMode}'), 'ui.tsx should pass liteMode to MessageItem');
  assert.ok(logPanelTsx.includes('{!isLiteMode && ('), 'LogPanel should hide runtime logs tab in lite mode');
  assert.ok((messageItemTsx.match(/!liteMode\s*&&/g) ?? []).length >= 3, 'MessageItem should hide all 3 debug details blocks in lite mode');
  assert.ok(!memoryHubTsx.includes('lite-mode-footer-hint'), 'MemoryPsychologyHub should not render lite-mode-footer-hint');

  // 6. Lite mode CSS hides explanatory hints while keeping workshop untouched
  assert.ok(polishCss.includes(':root[data-ui-mode="lite"]'), 'ui-polish.css should define lite mode rules');
  assert.ok(polishCss.includes('.hub-item-btn small'), 'ui-polish.css should hide hub item subtitles in lite mode');
  assert.ok(
    polishCss.includes(':not(:has(.workshop-wizard-shell)):not(:has(.workshop-head))'),
    'ui-polish.css should exclude workshop panels from lite mode hint stripping',
  );
});
