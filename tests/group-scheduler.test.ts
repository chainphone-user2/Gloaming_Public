import assert from 'node:assert/strict';
import test from 'node:test';
import {assertGroupConfig, groupMemberIds, type GroupConfig} from '../src/core/group';
import {planGroupTurnQueue, resolveGroupMentions, type GroupSchedulingMessage} from '../src/services/group-scheduler';

const characters = [{id: 'a', name: 'Elias'}, {id: 'b', name: 'Shane'}, {id: 'c', name: '卢平'}];
const config = (): GroupConfig => ({
  version: 1, activationStrategy: 'manual', generationMode: 'swap',
  members: characters.map(c => ({characterId: c.id, knownFromSequence: 1, talkativeness: 0}))
});
const plan = (options: Partial<Parameters<typeof planGroupTurnQueue>[0]> = {}) =>
  planGroupTurnQueue({config: config(), characters, ...options});

test('group configuration rejects invalid identities, knowledge boundaries and probability values', () => {
  const valid = config();
  assertGroupConfig(valid);
  assert.deepEqual(groupMemberIds(valid), ['a', 'b', 'c']);
  for (const invalid of [null, {}, {...valid, version: 2}, {...valid, members: []}, {...valid, activationStrategy: 'unknown'},
    {...valid, members: [valid.members[0], valid.members[0]]},
    ...['narrator', '', ' a'].map(characterId => ({...valid, members: [{characterId, knownFromSequence: 1}]})),
    ...[0, -1, 1.1, NaN, Infinity, '1'].map(knownFromSequence => ({...valid, members: [{characterId: 'a', knownFromSequence}]})),
    ...[-.1, 1.1, NaN, Infinity, '0.5'].map(talkativeness => ({...valid, members: [{characterId: 'a', knownFromSequence: 1, talkativeness}]}))
  ]) assert.throws(() => assertGroupConfig(invalid));
});

test('manual defaults to user message only and empty explicit selection never triggers fallback', () => {
  assert.deepEqual(plan(), []);
  assert.deepEqual(plan({trigger: 'continue', random: () => 0}), ['a']);
  assert.deepEqual(plan({requestedMemberIds: [], trigger: 'continue'}), []);
  assert.deepEqual(plan({config: {...config(), manualFallback: 'random_one'}, random: () => .99}), ['c']);
});

test('explicit stable IDs preserve requested order and deduplicate; disabled, absent and unknown IDs reject', () => {
  assert.deepEqual(plan({requestedMemberIds: ['b', 'a', 'b']}), ['b', 'a']);
  const c = config();
  c.members[1].muted = true;
  c.members[2].present = false;
  for (const id of ['b', 'c', 'missing', 'narrator']) assert.throws(() => plan({config: c, requestedMemberIds: [id]}));
});

test('manual @mentions follow text order, require full Latin names and support Chinese labels', () => {
  assert.deepEqual(plan({userText: '@卢平，随后 @Elias'}), ['c', 'a']);
  assert.deepEqual(plan({userText: '@EliasLong @Shane_more'}), []);
  assert.deepEqual(plan({userText: 'Elias 没有被点名'}), []);
  assert.deepEqual(resolveGroupMentions('@甲乙', [{id: 'x', name: '甲'}, {id: 'y', name: '甲乙'}]).characterIds, ['y']);
});

test('same-name cards require explicit ID selection, including case-insensitive collisions', () => {
  const duplicates = [{id: 'a', name: 'Elias'}, {id: 'b', name: 'Elias'}, {id: 'c', name: 'ELIAS'}];
  assert.throws(() => plan({characters: duplicates, userText: '@Elias'}), /同名/);
  assert.deepEqual(plan({characters: duplicates, requestedMemberIds: ['b']}), ['b']);
});

test('round robin uses configured member order, each selected present unmuted member exactly once', () => {
  const c = config();
  c.activationStrategy = 'round_robin';
  assert.deepEqual(plan({config: c, selectedMemberIds: ['c', 'a', 'c']}), ['a', 'c']);
  assert.deepEqual(plan({config: c, selectedMemberIds: []}), []);
  c.members[1].muted = true;
  assert.deepEqual(plan({config: c}), ['a', 'c']);
  c.members[0].present = false;
  c.members[2].muted = true;
  assert.deepEqual(plan({config: c}), []);
});

test('natural mentions precede probability activation, including zero-talkativeness mentioned characters', () => {
  const c = config();
  c.activationStrategy = 'natural';
  c.members[1].talkativeness = 1;
  assert.deepEqual(plan({config: c, userText: '想问卢平一个问题', random: () => .5}), ['c', 'b']);
});

test('natural falls back to one eligible member, prefers nonzero talkativeness, and never leaks into an endless round', () => {
  const c = config(); c.activationStrategy = 'natural';
  assert.deepEqual(plan({config: c, random: () => .99}), ['c']);
  c.members[0].talkativeness = .01;
  assert.deepEqual(plan({config: c, random: () => .99}), ['a']);
});

test('automatic continuation excludes the preceding stable speaker; user input and explicit selection may address them', () => {
  const c = config(); c.activationStrategy = 'natural';
  const history: GroupSchedulingMessage[] = [{role: 'assistant', speakerCharacterId: 'a'}];
  assert.notDeepEqual(plan({config: c, trigger: 'continue', history, random: () => 0}), ['a']);
  assert.deepEqual(plan({config: c, trigger: 'user', history, userText: 'Elias', random: () => .99}), ['a']);
  assert.deepEqual(plan({config: c, trigger: 'continue', history, requestedMemberIds: ['a']}), ['a']);
  c.members = [c.members[0]];
  assert.deepEqual(plan({config: c, trigger: 'continue', history}), []);
  c.allowSelfResponses = true;
  assert.deepEqual(plan({config: c, trigger: 'continue', history, random: () => 0}), ['a']);
});

test('pooled selects unspoken members since the last user, resetting the pool on new user input', () => {
  const c = config(); c.activationStrategy = 'pooled';
  const history: GroupSchedulingMessage[] = [
    {role: 'assistant', speakerCharacterId: 'c'}, {role: 'user'},
    {role: 'assistant', speakerCharacterId: 'a'}, {role: 'assistant', speakerCharacterId: 'b'}
  ];
  assert.deepEqual(plan({config: c, trigger: 'continue', history, random: () => 0}), ['c']);
  assert.deepEqual(plan({config: c, trigger: 'user', history, random: () => 0}), ['a']);
  history.push({role: 'assistant', speakerCharacterId: 'c'});
  assert.deepEqual(plan({config: c, trigger: 'continue', history, random: () => .99}), ['b']);
});

test('excluded, partial, narrator and system messages do not count as completed pool speakers', () => {
  const c = config(); c.activationStrategy = 'pooled';
  assert.deepEqual(plan({config: c, trigger: 'continue', random: () => 0, history: [
    {role: 'assistant', speakerCharacterId: 'a', incomplete: true},
    {role: 'assistant', speakerCharacterId: 'a', contextExcluded: true},
    {role: 'system', speakerCharacterId: 'a'}, {role: 'assistant', speakerCharacterId: 'narrator'}
  ]}), ['a']);
});

test('missing/deleted members or duplicate IDs fail closed rather than guessing by names', () => {
  assert.throws(() => plan({characters: characters.slice(1)}), /缺失/);
  assert.throws(() => plan({characters: characters.map(c => ({...c, deletedAt: 'deleted'}))}), /已删除/);
  assert.throws(() => plan({characters: [characters[0], characters[0], ...characters.slice(1)]}), /重复/);
});

test('planner is deterministic with injected random and does not mutate configuration or history', () => {
  const c = config(); c.activationStrategy = 'natural';
  c.members.forEach(Object.freeze); Object.freeze(c.members); Object.freeze(c);
  const history: GroupSchedulingMessage[] = [{role: 'assistant', speakerCharacterId: 'b'}];
  history.forEach(Object.freeze); Object.freeze(history);
  const before = JSON.stringify({c, history});
  assert.deepEqual(plan({config: c, history, random: () => .5}), plan({config: c, history, random: () => .5}));
  assert.equal(JSON.stringify({c, history}), before);
  for (const value of [-.1, 1, NaN, Infinity]) assert.throws(() => plan({config: c, random: () => value}), /随机源/);
});
