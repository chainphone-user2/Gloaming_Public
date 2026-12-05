import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Session } from '../src/core/models';
import { Repository } from '../src/data/repository';
import { Icon } from '../src/icon';
import { MemoryPanel } from '../src/memory-panel';
import { MemoryPsychologyHub } from '../src/memory-psychology-hub';
import { createConversation } from '../src/services/memory/conversations';
import { Workspace } from '../src/services/workspace';

test('M1+A11: MemoryPsychologyHub renders 5 peer entries, MemoryPanel removes old candidate UI & respects readOnly, and ui.tsx preserves Arc wiring', async () => {
  const repository = new Repository(crypto.randomUUID());
  const workspace = new Workspace(repository);
  try {
    const actor = await workspace.character('沈砚', '档案整理员');
    const session = await createConversation(repository, actor.id, '主线故事', '', { type: 'main' });

    // 1. MemoryPsychologyHub: exact 5 peer entries
    const hubHtml = renderToStaticMarkup(
      React.createElement(MemoryPsychologyHub, {
        session,
        onOpenMemory: () => {},
        onOpenMemoryBook: () => {},
        onOpenRetrieval: () => {},
        onOpenArc: () => {},
        onOpenRag: () => {},
        onOpenWorld: () => {},
        onOpenData: () => {},
      }),
    );
    const expectedEntries = [
      '记忆书',
      '按楼层总结',
      '检索与召回',
      '词典与世界书索引',
      '角色心境与成长',
    ];
    for (const label of expectedEntries) {
      assert.ok(hubHtml.includes(`<b>${label}</b>`), `Missing sidebar entry: ${label}`);
    }
    assert.equal((hubHtml.match(/class="hub-item-btn"/g) ?? []).length, 5);
    assert.ok(!hubHtml.includes('旧资料迁移与备份恢复'));
    assert.ok(!hubHtml.includes('原生记忆审核'));

    // 2. MemoryPanel: summary / book / retrieval tabs render cleanly without old candidate extraction UI
    const summaryHtml = renderToStaticMarkup(
      React.createElement(MemoryPanel, {
        session,
        messages: [],
        summaries: [],
        workspace,
        onChanged: async () => {},
        onClose: () => {},
        initialTab: 'summary',
      }),
    );
    assert.ok(summaryHtml.includes('按楼层总结'));
    assert.ok(summaryHtml.includes('连续总结任务（按段保存）'));
    assert.ok(summaryHtml.includes('手动与连续总结'));
    assert.ok(summaryHtml.includes('自动总结与连接设置'));
    assert.ok(!summaryHtml.includes('（上栏）') && !summaryHtml.includes('（下栏）'));
    assert.ok(!summaryHtml.includes('<h3>特别记忆</h3>'), 'Summary tab must not render duplicate 特别记忆 section');
    assert.ok(!summaryHtml.includes('aria-pressed='), 'Top tab switcher buttons must be removed from MemoryPanel');
    assert.ok(!summaryHtml.includes('回复保存后自动提炼候选'));
    assert.ok(!summaryHtml.includes('记忆连接ID'));

    const bookHtml = renderToStaticMarkup(
      React.createElement(MemoryPanel, {
        session,
        messages: [],
        summaries: [],
        workspace,
        onChanged: async () => {},
        onClose: () => {},
        initialTab: 'book',
      }),
    );
    assert.ok(bookHtml.includes('当前会话记忆书'));
    assert.ok(bookHtml.includes('特别记忆'));
    assert.ok(!bookHtml.includes('☆保存角色原话，无需模型。明确提醒可标记上一条角色消息。'), 'Explanatory hint under 特别记忆 must be removed');
    assert.ok(!bookHtml.includes('aria-pressed='), 'Top tab switcher buttons must be removed from MemoryPanel');

    const retrievalHtml = renderToStaticMarkup(
      React.createElement(MemoryPanel, {
        session,
        messages: [],
        summaries: [],
        workspace,
        onChanged: async () => {},
        onClose: () => {},
        initialTab: 'retrieval',
        onOpenRag: () => {},
      }),
    );
    assert.ok(retrievalHtml.includes('打开向量与重排设置'));

    // Ended session -> readOnly disables form controls
    const endedSession: Session = { ...session, branchState: 'ended' };
    const endedHtml = renderToStaticMarkup(
      React.createElement(MemoryPanel, {
        session: endedSession,
        messages: [],
        summaries: [],
        workspace,
        onChanged: async () => {},
        onClose: () => {},
        initialTab: 'summary',
      }),
    );
    assert.ok(endedHtml.includes('disabled=""'));

    // 3. A11 wiring check in ui.tsx: maybeExtractMemory removed, startArcTasks & shared callbacks & 场景状态 preserved
    const uiSource = readFileSync(new URL('../src/ui.tsx', import.meta.url), 'utf8');
    assert.ok(!uiSource.includes('maybeExtractMemory'), 'Old maybeExtractMemory auto-trigger must be removed from ui.tsx');
    assert.ok(uiSource.includes('startArcTasks('), 'startArcTasks must be preserved in ui.tsx');
    assert.ok(uiSource.includes("onOpenArc={()=>Utility('arc')}"), 'onOpenArc callback must be preserved');
    assert.ok(uiSource.includes("label:'场景状态'"), 'Chat header 资料 menu must include 场景状态');
    assert.ok(uiSource.includes("label:'按楼层总结'"), 'Chat header 资料 menu must include 按楼层总结');
    assert.ok(uiSource.includes("label:'角色心境与成长'"), 'Chat header 资料 menu must include 角色心境与成长');

    // Evidence access may now change for the read-frame performance repair.
    // Its permission/identity invariants are exercised in memory-evidence-access.test.ts
    // and evidence-read-frame.test.ts rather than freezing the source file bytes.

    // 5. Verify mobile memory tab in workspace-home.tsx uses mobileMemoryContent (MemoryPsychologyHub) without legacy 3-item menu
    const workspaceHomeSource = readFileSync(new URL('../src/workspace-home.tsx', import.meta.url), 'utf8');
    assert.ok(workspaceHomeSource.includes('props.mobileMemoryContent'), 'workspace-home.tsx must render mobileMemoryContent');
    assert.ok(!workspaceHomeSource.includes('人物性格与心理状态'), 'Legacy mobile 3-button memory menu must be removed');
    assert.ok(uiSource.includes('mobileMemoryContent={<MemoryPsychologyHub'), 'ui.tsx must pass 5-entry MemoryPsychologyHub to mobileMemoryContent');

    // 6. Verify import/export icons use expected SVG paths
    const importIconHtml = renderToStaticMarkup(React.createElement(Icon, { name: 'upload' }));
    const exportIconHtml = renderToStaticMarkup(React.createElement(Icon, { name: 'download' }));
    assert.ok(importIconHtml.includes('M6 8V3h9l4 4v14H6v-5M15 3v4h4M2 12h11m-3-3 3 3-3 3'), 'Upload/import icon must be arrow entering document');
    assert.ok(exportIconHtml.includes('M12 3v12m0 0-4-4m4 4 4-4M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2'), 'Download/export icon must use standard download tray arrow path');

    // 7. Verify PresetEditor cleanup: 6 icon buttons, direct contextTokens/maxTokens, hidden developer sections, and [drag | item | switch] row layout
    const presetEditorSource = readFileSync(new URL('../src/preset-editor.tsx', import.meta.url), 'utf8');
    for (const label of ['新建预设', '保存预设', '复制预设', '导入预设', '导出预设', '删除预设', '新增预设条目']) {
      assert.ok(presetEditorSource.includes(`aria-label="${label}"`), `PresetEditor missing icon button: ${label}`);
    }
    assert.ok(presetEditorSource.includes('上下文窗口 (Token)'), 'PresetEditor must display contextTokens directly');
    assert.ok(presetEditorSource.includes('最大回复 / 输入预算 (Token)'), 'PresetEditor must display maxTokens directly');
    for (const hiddenSection of ['固定ST版本宏兼容表', 'EJS 模板与资料来源', 'PresetAdaptersEditor', '导入说明（']) {
      assert.ok(!presetEditorSource.includes(hiddenSection), `PresetEditor must hide non-user section: ${hiddenSection}`);
    }
  } finally {
    await repository.close();
  }
});
