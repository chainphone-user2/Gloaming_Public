import assert from 'node:assert/strict';
import test from 'node:test';
import { stamp, type Character, type Message, type RecordEntity, type Session } from '../src/core/models';
import { buildConversationBase } from '../src/services/conversation-base';
import { checkEvidenceChange, readConversationEvidence, readEvidenceBase } from '../src/services/memory/evidence-access';

function fixture() {
  const character: Character = {
    ...stamp('character'), kind: 'character', id: 'actor', name: 'Shane', description: '', mainSessionId: 'main', mainlineEpoch: 1,
  };
  const main: Session = {
    ...stamp('session'), kind: 'session', id: 'main', characterId: character.id, title: 'Main', background: '',
    conversationType: 'main', mainlineEpoch: 1,
  };
  function message(id: string, sessionId: string, storySequence: number): Message {
    return {
      ...stamp('message'), kind: 'message', id, sessionId, storySequence, role: 'assistant',
      text: id, createdAt: new Date(storySequence * 1000).toISOString(),
    };
  }
  const first = message('first', main.id, 1);
  const cutoff = message('cutoff', main.id, 2);
  const late = message('later main', main.id, 3);
  const records: RecordEntity[] = [character, main, first, cutoff, late];
  function branch(id: string, mode: 'transcript' | 'evidence') {
    const child: Session = { ...main, ...stamp('session'), kind: 'session', id, branchOf: main.id, branchAt: cutoff.id };
    const base = buildConversationBase(records, main, child, { atMessageId: cutoff.id }, mode);
    records.push(...base.records, message(id + ' private', id, 4));
    return { characterId: character.id, sessionId: id };
  }
  return { records, first, cutoff, main: { characterId: character.id, sessionId: main.id }, branch };
}

test('reader only sees scoped active messages and its own frozen evidence', () => {
  const { records, main, branch } = fixture();
  const a = branch('a', 'evidence');
  branch('b', 'transcript');
  assert.deepEqual(readConversationEvidence(records, a).map(row => row.text), ['first', 'cutoff', 'a private']);
  assert.deepEqual(readConversationEvidence(records, main).map(row => row.text), ['first', 'cutoff', 'later main']);
  assert.throws(() => readConversationEvidence(records, { ...a, characterId: 'other' }), /不可读取/);
});

test('explicit cutoff and both saved branch forms exclude post-cutoff and local sequel', () => {
  const { records, main, branch, cutoff } = fixture();
  const a = branch('a', 'evidence');
  const b = branch('b', 'transcript');
  const explicit = readEvidenceBase(records, main, cutoff.id);
  assert.deepEqual(explicit.evidence.map(row => row.text), ['first', 'cutoff']);
  assert.equal(explicit.base?.contentVersion, explicit.evidence.at(-1)?.reference.contentVersion);
  for (const scope of [a, b]) {
    assert.deepEqual(readEvidenceBase(records, scope).evidence.map(row => row.text), ['first', 'cutoff']);
    assert.throws(() => readEvidenceBase(records, scope, cutoff.id), /截止消息不可用/);
  }
  cutoff.text = 'edited original cutoff';
  assert.throws(() => readEvidenceBase(records, a), /底本待恢复/);
});

test('logical evidence ignores summary reruns and distinguishes source changes', () => {
  const { records, main, first } = fixture();
  const ref = readConversationEvidence(records, main)[0].reference;
  assert.equal(ref.storySequence, 1);
  assert.equal(ref.messageId, first.id);
  assert.match(ref.contentVersion, /^sha256:/);
  records.push({ ...stamp('summary'), kind: 'summary', sessionId: main.sessionId,
    text: 'new summary', sources: [], from: 1, to: 1, model: 'fixture' });
  first.revision = 'metadata-only';
  assert.equal(checkEvidenceChange(records, main, ref), 'unchanged');
  first.text = 'edited';
  assert.equal(checkEvidenceChange(records, main, ref), 'edited');
  first.replyIdentity = { version: 1, candidateId: 'alternate', variant: 1 };
  assert.equal(checkEvidenceChange(records, main, ref), 'candidate-changed');
  first.deletedAt = new Date().toISOString();
  assert.equal(checkEvidenceChange(records, main, ref), 'deleted');
});
