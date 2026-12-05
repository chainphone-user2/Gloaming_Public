import { test } from 'node:test';
import assert from 'node:assert/strict';
import 'fake-indexeddb/auto';
import { formatDateTime, humanizeDurationMs, parseDateInput } from '../src/services/date-format';
import { renderCompletionStory, serializeCompletion } from '../src/services/completion-templates';
import { defaultCompletionTemplates } from '../src/core/completion-templates';
import { compileContext } from '../src/services/context';
import { createMacroRuntime } from '../src/services/preset-macros';
import { parsePreset } from '../src/services/preset';
import { readPath } from '../src/services/auxiliary/read-path';
import { Repository } from '../src/data/repository';
import { Workspace } from '../src/services/workspace';
import { prepareContext } from '../src/services/request-context';
import { savePsychologyConfig, demoPsychologyConfig } from '../src/services/psychology';
import { validSources } from '../src/services/auxiliary/state';

test('date-format formats local, UTC-offset, and composite Moment tokens (LTS/LLL/LLLL) accurately', () => {
  const utcDate = new Date(Date.UTC(2026, 10, 27, 15, 5, 9)); // 2026-11-27 15:05:09 UTC (Friday)
  assert.equal(formatDateTime(utcDate, 'YYYY-MM-DD HH:mm:ss', 0), '2026-11-27 15:05:09');
  assert.equal(formatDateTime(utcDate, 'YYYY/M/D hh:mm a [at] dddd (ddd)', 0), '2026/11/27 03:05 pm at Friday (Fri)');
  assert.equal(formatDateTime(utcDate, 'LT | LL | L', 8), '11:05 PM | November 27, 2026 | 11/27/2026');
  assert.equal(formatDateTime(utcDate, 'LTS', 8), '11:05:09 PM');
  assert.equal(formatDateTime(utcDate, 'LLL', 8), 'November 27, 2026 11:05 PM');
  assert.equal(formatDateTime(utcDate, 'LLLL', 8), 'Friday, November 27, 2026 11:05 PM');
  assert.equal(formatDateTime(utcDate, 'YYYY-MM-DD', -8), '2026-11-27');
  assert.equal(formatDateTime(new Date(Date.UTC(2026, 0, 1, 1, 0, 0)), 'YY-MM-DD HH:mm', -2), '25-12-31 23:00');
  assert.throws(() => formatDateTime(new Date('invalid'), 'YYYY'), RangeError);
  assert.throws(() => formatDateTime(utcDate, 'LT', 99), RangeError);
});

test('date-format parses ISO/local date strings, rejects clock/calendar rollover, and humanizes finite durations', () => {
  assert.equal(parseDateInput(''), null);
  assert.equal(parseDateInput('not-a-date'), null);
  assert.equal(parseDateInput('2026-02-30'), null);
  assert.equal(parseDateInput('2026-11-27 00:60:00'), null);
  assert.equal(parseDateInput('2026-11-27 01:90:00'), null);
  assert.equal(parseDateInput('2026-11-27 24:00:00'), null);
  assert.equal(parseDateInput('2026-02-30T12:00:00Z'), null);
  const parsed = parseDateInput('2026-11-27 08:30:15');
  assert.ok(parsed instanceof Date);
  assert.equal(parsed.getFullYear(), 2026);
  assert.equal(parsed.getMonth(), 10);
  assert.equal(parsed.getDate(), 27);
  assert.equal(parsed.getHours(), 8);
  assert.equal(parsed.getMinutes(), 30);
  assert.equal(parsed.getSeconds(), 15);

  assert.equal(humanizeDurationMs(NaN), 'a few seconds');
  assert.equal(humanizeDurationMs(Infinity), 'a few seconds');
  assert.equal(humanizeDurationMs(10_000), 'a few seconds');
  assert.equal(humanizeDurationMs(60_000), 'a minute');
  assert.equal(humanizeDurationMs(5 * 60_000, true), 'in 5 minutes');
  assert.equal(humanizeDurationMs(-3_600_000, true), 'an hour ago');
  assert.equal(humanizeDurationMs(2 * 86_400_000), '2 days');
  assert.equal(humanizeDurationMs(40 * 86_400_000), 'a month');
  assert.equal(humanizeDurationMs(90 * 86_400_000), '3 months');
  assert.equal(humanizeDurationMs(400 * 86_400_000), 'a year');
  assert.equal(humanizeDurationMs(800 * 86_400_000), '2 years');
});

test('preset-macros rejects extreme UTC offsets with MacroError and readPath handles malformed escapes safely', () => {
  const runtime = createMacroRuntime({ now: Date.UTC(2026, 10, 27, 12, 0, 0) });
  assert.throws(() => runtime.expand('{{time::UTC+9999999999}}'), /UTC偏移必须在-14到\+14之间/);
  assert.throws(() => runtime.expand('{{time::UTC-15}}'), /UTC偏移必须在-14到\+14之间/);
  assert.equal(readPath({ a: { b: 1 } }, 'a["\\q"]'), undefined);
});

test('completion-templates supports whitespace control {{~ ~}}, allows exact 16 nesting levels, and blocks triple-stash blocks', () => {
  const tpl = '{{!-- comment --}}{{#if system}}SYS:{{system}}\n{{#unless trim}}NO-TRIM{{/unless}}{{else}}FALLBACK{{/if}}|{{{char}}}';
  assert.equal(renderCompletionStory(tpl, { system: '<tag>&', trim: '', char: 'Julian' }), 'SYS:<tag>&\nNO-TRIM|Julian');
  assert.equal(renderCompletionStory(tpl, { system: '', trim: '', char: 'Julian' }), 'FALLBACK|Julian');
  assert.equal(renderCompletionStory('{{#if user}}U={{user}}{{/if}}', { user: '{{#if char}}raw{{/if}}' }), 'U={{#if char}}raw{{/if}}');

  const trimmed = renderCompletionStory('A  \n  {{~#if system~}}  \n  {{system~}}  \n{{~/if~}}  B', { system: 'OK' });
  assert.equal(trimmed, 'AOKB');

  const exact16 = '{{#if system}}'.repeat(16) + 'OK' + '{{/if}}'.repeat(16);
  assert.equal(renderCompletionStory(exact16, { system: '1' }), 'OK');

  for (const bad of [
    '{{#if system}}unclosed',
    '{{else}}',
    '{{/if}}',
    '{{#if system}}x{{/unless}}',
    '{{{#if system}}}x{{{/if}}}',
    '{{@root}}',
    '{{../system}}',
    '{{system.length}}',
    '{{helper arg}}',
    '{{#if system hash=1}}x{{/if}}',
    '{{',
  ]) {
    assert.throws(() => renderCompletionStory(bad, { system: 'a' }), /Context/);
  }
  const deep17 = '{{#if system}}'.repeat(17) + 'x' + '{{/if}}'.repeat(17);
  assert.throws(() => renderCompletionStory(deep17, { system: '1' }), /16层/);
});

test('EJS tags remain inert; trailing user regenerate preserves user source; actor presetOverrides triggers messageReads', async () => {
  const actor = { id: 'a', kind: 'character', name: '朱利安', description: 'desc' } as any;
  const session = { id: 's', kind: 'session', characterId: 'a', background: '' } as any;
  const preset = parsePreset({
    prompts: [
      { identifier: 'main', content: '<% globalThis.__ejsShouldNotRun = true; %>你好 {{char}}，{{incvar::turns}}' },
      { identifier: 'chatHistory', marker: true },
    ],
  });
  preset.blocks[0].template = true;

  const compiled = compileContext(actor, session, preset, [{ role: 'user', text: 'hi' }]);
  assert.equal((globalThis as any).__ejsShouldNotRun, undefined);
  assert.equal(compiled.turns[0].text, '<% globalThis.__ejsShouldNotRun = true; %>你好 朱利安，1');
  assert.equal(compiled.macroVariables?.local.turns, '1');

  const r = new Repository('ejs-inert-' + crypto.randomUUID());
  try {
    const w = new Workspace(r);
    const char = await w.character('朱利安', 'desc');
    const sess = await w.session(char.id, '主线', '');
    await savePsychologyConfig(r, sess, { ...demoPsychologyConfig(), enabled: true });
    const u = await w.message(sess.id, 'hi', 'user');
    const liveSession = (await r.list()).find(x => x.id === sess.id) as any;

    // 1. Regenerate when last message is 'user' (no assistant tail): user message MUST remain in plan.after.sources
    const regenCtx = await prepareContext(r, char, liveSession, preset, await r.list(), [u], undefined, 'regenerate');
    assert.equal((globalThis as any).__ejsShouldNotRun, undefined);
    assert.ok(regenCtx.auxiliaryPlan);
    assert.equal(validSources(regenCtx.auxiliaryPlan.after.sources, await r.list(), sess.id), true);
    assert.equal(regenCtx.auxiliaryPlan.after.sources[0].variant, 1);

    // 2. actor.presetOverrides using get_message_variable without main preset using it still loads templateSnapshot
    const sessNoPsych = await w.session(char.id, '纯覆盖读变量', '');
    const importedUser = await w.message(sessNoPsych.id, '导入开场', 'user');
    const importedAstRaw = await w.message(sessNoPsych.id, '导入回复', 'assistant');
    const importedAst = await w.save({
      ...importedAstRaw,
      sourceData: { st: { swipe_id: 0, swipes: ['导入回复'], variables: [{ stat_data: { mood: 'steady' } }] } },
    });
    const actorWithOverride = await w.save({
      ...char,
      presetOverrides: { version: 1, enabled: true, values: { main: '心情={{get_message_variable::stat_data.mood}}' } },
    });
    const plainPreset = parsePreset({
      prompts: [
        { identifier: 'main', sourceIdentifier: 'main', content: '基础正文' },
        { identifier: 'chatHistory', marker: true },
      ],
    });
    const ovCtx = await prepareContext(
      r,
      actorWithOverride,
      (await r.list()).find(x => x.id === sessNoPsych.id) as any,
      plainPreset,
      await r.list(),
      [importedUser, importedAst],
    );
    assert.ok(ovCtx.turns.some(t => t.text === '心情=steady'));
  } finally {
    await r.close();
  }
});

test('serializeCompletion detects {{~#if mesExamples}} whitespace-trimmed template refs and avoids duplicate injection', () => {
  const templates = defaultCompletionTemplates();
  templates.context.story_string = '{{~#if mesExamples~}}STORY_EX:{{mesExamples}}{{~/if~}}';
  const result = serializeCompletion(
    '',
    [
      {
        role: 'system',
        text: 'EXAMPLE_UNIQUE_MARKER',
        completionParts: [{ slot: 'dialogueExamples', text: 'EXAMPLE_UNIQUE_MARKER' }],
      },
      { role: 'user', text: '你好' },
    ],
    templates,
    { char: '朱利安', user: '访客', generationType: 'normal' },
  );
  assert.equal(result.prompt.match(/EXAMPLE_UNIQUE_MARKER/g)?.length, 1);
  assert.ok(!result.report.some(r => r.includes('未引用已启用资料 mesExamples')));
});
