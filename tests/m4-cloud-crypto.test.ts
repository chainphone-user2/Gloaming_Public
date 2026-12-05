import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assertDistinctKeys,
  createE2eeCheck,
  decryptBytes,
  decryptJson,
  deriveE2eeKey,
  encryptBytes,
  encryptJson,
  generateE2eeSalt,
  importRecoveryKey,
  verifyE2eeCheck,
} from '../src/services/cloud-crypto';

// Use faster iteration count in unit tests while keeping default 210_000 in production
const TEST_ITERATIONS = 10_000;

test('M4.2: assertDistinctKeys enforces minimum length and rejects MASTER_SYNC_KEY reuse', () => {
  assert.throws(() => assertDistinctKeys('master-secret-123', 'short'), /至少需要 8 个字符/);
  assert.throws(() => assertDistinctKeys('same-passphrase-123', 'same-passphrase-123'), /不能与服务端配对主密码/);
  assert.doesNotThrow(() => assertDistinctKeys('master-secret-123', 'distinct-e2ee-passphrase-456'));
});

test('M4.2: AES-256-GCM encryptJson/decryptJson hides plaintext, randomizes IV, and binds AAD', async () => {
  const salt = generateE2eeSalt();
  const {key} = await deriveE2eeKey('my-strong-e2ee-passphrase', salt, TEST_ITERATIONS);

  const secretRecord = {
    id: 'msg-001',
    kind: 'message',
    text: '这是一条绝密私聊剧情内容，服务器绝对不能看到明文。',
  };

  const ct1 = await encryptJson(key, secretRecord, 'item:msg-001');
  const ct2 = await encryptJson(key, secretRecord, 'item:msg-001');

  assert.notEqual(ct1, ct2, 'Fresh random IV must produce distinct ciphertexts');
  assert.equal(ct1.includes('绝密私聊'), false, 'Ciphertext must not leak plaintext');
  assert.equal(ct1.startsWith('v1:'), true);

  const decrypted = await decryptJson<typeof secretRecord>(key, ct1, 'item:msg-001');
  assert.deepEqual(decrypted, secretRecord);

  // Swapping ciphertext to another entity_id (AAD mismatch) must fail authentication
  await assert.rejects(() => decryptJson(key, ct1, 'item:msg-002'), /密文解密失败/);

  // Tampering ciphertext byte must fail authentication
  const parts = ct1.split(':');
  const tampered = `${parts[0]}:${parts[1]}:${parts[2].slice(0, -4)}AAAA`;
  await assert.rejects(() => decryptJson(key, tampered, 'item:msg-001'), /密文解密失败/);
});

test('M4.2: Recovery Key (NWK1-...) unlocks ciphertext and passes e2ee_check without passphrase', async () => {
  const salt = generateE2eeSalt();
  const {key, recoveryKey} = await deriveE2eeKey('original-passphrase-99', salt, TEST_ITERATIONS);
  assert.match(recoveryKey, /^NWK1-[0-9A-F]{8}(-[0-9A-F]{8}){7}$/);

  const canary = await createE2eeCheck(key);
  assert.equal(await verifyE2eeCheck(key, canary), true);

  // Wrong passphrase must fail canary check immediately
  const wrong = await deriveE2eeKey('wrong-passphrase-99', salt, TEST_ITERATIONS);
  assert.equal(await verifyE2eeCheck(wrong.key, canary), false);

  // Imported recovery key must pass canary check and decrypt encrypted blobs
  const recoveredKey = await importRecoveryKey(recoveryKey);
  assert.equal(await verifyE2eeCheck(recoveredKey, canary), true);

  const rawImage = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 1, 2, 3, 255]);
  const encryptedBlob = await encryptBytes(key, rawImage, 'blob:sha256:deadbeef');
  const decryptedBlob = await decryptBytes(recoveredKey, encryptedBlob, 'blob:sha256:deadbeef');
  assert.deepEqual(decryptedBlob, rawImage);
});

test('encryptJson losslessly gzip-compresses large repetitive payloads and remains backward-compatible with uncompressed v1 envelopes', async () => {
  const salt = generateE2eeSalt();
  const {key} = await deriveE2eeKey('compress-passphrase-2026', salt, TEST_ITERATIONS);

  // Simulate a bloated ~1.4MB message with repeated auxiliary/macro sources snapshots
  const repeatedTurn = '第1楼剧情原文与场景对话内容记录，包含人物心理描写与事件细节。'.repeat(180);
  const sources = Array.from({length: 60}, (_, i) => ({id: `msg-${i}`, text: repeatedTurn, variant: 0}));
  const largeMessage = {
    id: '20aba0e4-test',
    kind: 'message',
    text: '角色正文回复',
    auxiliary: {before: {sources}, after: {sources}},
    presetMacroReply: {before: {sources}, after: {sources}},
  };
  const rawJsonLength = JSON.stringify(largeMessage).length;
  assert.ok(rawJsonLength > 1_000_000, 'fixture should exceed 1MB raw JSON');

  const envelope = await encryptJson(key, largeMessage, 'item:20aba0e4-test');
  assert.ok(envelope.startsWith('v1:'), 'envelope must remain v1: format');
  assert.ok(envelope.length < 100_000, `expected compressed ciphertext < 100KB, got ${envelope.length}`);

  const roundTrip = await decryptJson<typeof largeMessage>(key, envelope, 'item:20aba0e4-test');
  assert.deepEqual(roundTrip, largeMessage);

  // Legacy uncompressed v1: envelope (encrypted directly via encryptBytes without gzip) must still decrypt cleanly
  const legacyPayload = {id: 'legacy-1', text: '旧版未压缩密文'};
  const legacyEnvelope = await encryptBytes(key, new TextEncoder().encode(JSON.stringify(legacyPayload)), 'item:legacy-1');
  const legacyDecoded = await decryptJson<typeof legacyPayload>(key, legacyEnvelope, 'item:legacy-1');
  assert.deepEqual(legacyDecoded, legacyPayload);
});
