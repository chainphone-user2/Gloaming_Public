import assert from 'node:assert/strict';
import test from 'node:test';
import { stamp, type Character, type Message, type RecordEntity, type Session } from '../src/core/models';
import { buildConversationBase } from '../src/services/conversation-base';
import { checkEvidenceChange, readConversationEvidence, readEvidenceBase } from '../src/services/memory/evidence-access';

function fixture() {
  const actor: Character = { ...stamp('character'), id: 'arc-actor', kind: 'character', name: 'Shane', description: '', mainSessionId: 'arc-main', mainlineEpoch: 1 };
  const session: Session = { ...stamp('session'), id: 'arc-main', kind: 'session', characterId: actor.id, title: 'Main', background: '', conversationType: 'main', mainlineEpoch: 1 };
  const first: Message = { ...stamp('message'), id: 'arc-first', kind: 'message', sessionId: session.id, role: 'user', text: 'I found you collapsed after drinking.', storySequence: 1, createdAt: '2026-01-01T00:00:01Z' };
  const decision: Message = { ...stamp('message'), id: 'arc-decision', kind: 'message', sessionId: session.id, role: 'assistant', text: 'I have decided to stop drinking.', storySequence: 2, createdAt: '2026-01-01T00:00:02Z' };
  const records: RecordEntity[] = [actor, session, first, decision];
  return { actor, session, first, decision, records, scope: { characterId: actor.id, sessionId: session.id } };
}

test('arc consumer reads complete evidence without memory or summary records and without writes', () => {
  const { records, scope } = fixture();
  const before = JSON.stringify(records);
  const rows = readConversationEvidence(records, scope);
  assert.equal(rows.length, 2);
  for (const row of rows) assert.equal(checkEvidenceChange(records, scope, row.reference), 'unchanged');
  rows[0].text = 'consumer draft';
  rows[0].reference.messageId = 'consumer draft';
  assert.equal(JSON.stringify(records), before);
});

test('arc cannot read unclassified, group, missing or different-character sessions', () => {
  const { records, scope, session } = fixture();
  assert.throws(() => readConversationEvidence(records, { ...scope, characterId: 'foreign' }));
  assert.throws(() => readConversationEvidence(records, { ...scope, sessionId: 'missing' }));
  session.conversationType = undefined;
  assert.throws(() => readConversationEvidence(records, scope));
  session.conversationType = 'main';
  session.isGroup = true;
  assert.throws(() => readConversationEvidence(records, scope));
});

test('partial, excluded and invalid-dependent replies never become arc evidence', () => {
  const { records, scope, decision } = fixture();
  const reference = readConversationEvidence(records, scope)[1].reference;
  decision.incomplete = true;
  assert.equal(readConversationEvidence(records, scope).length, 1);
  assert.equal(checkEvidenceChange(records, scope, reference), 'unavailable');
  decision.incomplete = false;
  decision.contextExcluded = true;
  assert.equal(readConversationEvidence(records, scope).length, 1);
  decision.contextExcluded = false;
  decision.replyDependencyInvalidated = { messageId: 'upstream', candidateId: 'old', at: new Date().toISOString() };
  assert.equal(readConversationEvidence(records, scope).length, 1);
});

test('arc commit revalidation separates summary changes, edit, candidate change and physical deletion', () => {
  const { records, scope, decision } = fixture();
  const reference = readConversationEvidence(records, scope)[1].reference;
  records.push({ ...stamp('summary'), kind: 'summary', sessionId: scope.sessionId, text: 'Rewritten summary', sources: [], from: 1, to: 2, model: 'fixture' });
  decision.revision = 'metadata-change';
  assert.equal(checkEvidenceChange(records, scope, reference), 'unchanged');
  decision.text = 'I am not ready to stop.';
  assert.equal(checkEvidenceChange(records, scope, reference), 'edited');
  decision.replyIdentity = { version: 1, candidateId: 'other-reply', variant: 1 };
  assert.equal(checkEvidenceChange(records, scope, reference), 'candidate-changed');
  records.splice(records.indexOf(decision), 1);
  assert.equal(checkEvidenceChange(records, scope, reference), 'deleted');
  assert.equal(checkEvidenceChange(records, { ...scope, sessionId: 'foreign' }, reference), 'unavailable');
});

test('saved evidence branch isolates sequel and returns references valid in that branch', () => {
  const { records, session, decision, scope } = fixture();
  const child: Session = { ...session, ...stamp('session'), id: 'arc-child', kind: 'session', branchOf: session.id, branchAt: decision.id };
  records.push(...buildConversationBase(records, session, child, { atMessageId: decision.id }, 'evidence').records);
  records.push({ ...decision, ...stamp('message'), id: 'arc-later', kind: 'message', text: 'Later main-only secret', storySequence: 3 });
  const branchScope = { ...scope, sessionId: child.id };
  const base = readEvidenceBase(records, branchScope);
  assert.equal(base.evidence.length, 2);
  assert.ok(base.evidence.every(row => row.frozen));
  for (const row of base.evidence) assert.equal(checkEvidenceChange(records, branchScope, row.reference), 'unchanged');
  assert.ok(!readConversationEvidence(records, branchScope).some(row => row.text.includes('secret')));
  assert.throws(() => readEvidenceBase(records, branchScope, 'arc-later'));
});

test('legacy transcript branch exposes edited prefix as current copy, not historical frozen proof', () => {
  const { records, session, decision, first, scope } = fixture();
  const child: Session = { ...session, ...stamp('session'), id: 'arc-visible-child', kind: 'session', branchOf: session.id, branchAt: decision.id };
  records.push(...buildConversationBase(records, session, child, { atMessageId: decision.id }, 'transcript').records);
  const copied = records.find((row): row is Message => row.kind === 'message' && row.sessionId === child.id && (row.sourceData as { memoryOriginId?: string })?.memoryOriginId === first.id)!;
  assert.ok(copied);
  copied.text = 'Edited copied history';
  const base = readEvidenceBase(records, { ...scope, sessionId: child.id });
  assert.equal(base.evidence[0].text, copied.text);
  assert.equal(base.evidence[0].frozen, false);
});
