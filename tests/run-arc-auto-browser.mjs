import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { mkdir, writeFile } from 'node:fs/promises';
const out = '../弧光开发验收_20261119/auto-browser';
await mkdir(out, { recursive: true });
const server = await createServer({ server: { host: '127.0.0.1', port: 0 }, logLevel: 'error' });
let browser;
try {
  await server.listen();
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, serviceWorkers: 'block' });
  page.setDefaultTimeout(60000);
  page.setDefaultNavigationTimeout(90000);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  let chats = 0, extractions = 0, secondPayload;
  await page.route('https://arc-mock.example.test/v1/chat/completions', async route => {
    const payload = route.request().postDataJSON();
    const extraction = payload.messages.some(m => typeof m.content === 'string' && m.content.startsWith('从有权限的剧情原文发现'));
    let content;
    if (extraction) {
      extractions++;
      const input = JSON.parse(payload.messages.at(-1).content);
      const source = input.messages.find(m => m.role === 'assistant' && m.text.includes('我决定'));
      content = JSON.stringify({ events: source ? [{ topic: '戒酒', title: '决定戒酒', state: '正在尝试戒酒', behavior: '更倾向拒绝酒精，仍可能动摇', stage: 'decision', quotes: [{ messageId: source.id, quote: '我决定从今天开始戒酒。' }] }] : [] });
    } else {
      chats++;
      if (chats === 2) secondPayload = payload;
      content = chats === 1 ? '你救起了我。我决定从今天开始戒酒。' : '我还是选杯水吧。';
    }
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ choices: [{ message: { content }, finish_reason: 'stop' }] }) });
  });
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}`, {waitUntil:'domcontentloaded'});
  await page.getByRole('button', { name: '联系人', exact: true }).first().waitFor();
  const sessionId = await page.evaluate(async () => {
    const { Repository } = await import('/src/data/repository.ts');
    const { Workspace } = await import('/src/services/workspace.ts');
    const { classifyConversation } = await import('/src/services/memory/conversations.ts');
    const { saveArcSettings } = await import('/src/services/arc/actions.ts');
    const repository = new Repository(), workspace = new Workspace(repository);
    const actor = await workspace.character('自动弧光人物', '过去习惯酗酒');
    const session = await workspace.session(actor.id, '自动弧光对话', '');
    await classifyConversation(repository, session, 'main');
    const current = (await repository.list()).find(r => r.id === session.id);
    await repository.put({ ...current, autoMemory: false, autoSummary: false, autoScene: false });
    const next = (await repository.list()).find(r => r.id === session.id);
    await saveArcSettings(repository, next, { enabled: true });
    await repository.setSetting('modelConfig', { kind: 'openai', baseUrl: 'https://arc-mock.example.test/v1', model: 'arc-mock', stream: false, contextTokens: 30000, maxTokens: 1024 });
    await repository.setSetting('modelKey', 'fixture-only', true);
    await repository.close();
    return session.id;
  });
  await page.reload();
  await page.getByRole('button', { name: /自动弧光人物/ }).first().click();
  await page.getByRole('button', { name: /自动弧光对话/ }).click();
  await page.getByLabel('消息', { exact: true }).fill('你醉酒晕倒了，我把你救了起来。');
  await page.getByRole('button', { name: '发送', exact: true }).click();
  await page.locator('.messages').getByText('你救起了我。我决定从今天开始戒酒。', { exact: true }).waitFor();
  await page.waitForFunction(async id => {
    const { Repository } = await import('/src/data/repository.ts');
    const repository = new Repository();
    const session = (await repository.list()).find(r => r.id === id);
    await repository.close();
    return session?.arc?.events.some(e => e.status === 'applied' && e.state === '正在尝试戒酒');
  }, sessionId, { timeout: 90000 });
  await page.getByRole('button', { name: '对话功能', exact: true }).click();
  await page.getByRole('menuitem', { name: '人物弧光', exact: true }).click();
  const panel = page.getByRole('dialog', { name: '人物弧光', exact: true });
  await panel.getByText('决定戒酒 · 已生效', { exact: true }).waitFor();
  await page.screenshot({ path: `${out}/automatic-node.png`, fullPage: true });
  await panel.getByRole('button', { name: '关闭', exact: true }).click();
  await page.getByLabel('消息', { exact: true }).fill('今晚要不要喝点酒？');
  await page.getByRole('button', { name: '发送', exact: true }).click();
  await page.locator('.messages').getByText('我还是选杯水吧。', { exact: true }).waitFor();
  assert.ok(secondPayload.messages.some(m => m.content.includes('人物当前成长状态') && m.content.includes('正在尝试戒酒')));
  assert.equal(chats, 2);
  assert.ok(extractions >= 1);
  assert.deepEqual(errors, []);
  const result = { pass: true, chats, extractions, paidApi: false, checks: ['normal saved reply triggers background extraction', 'node auto-applies without human approval', 'background result refreshes current UI', 'second real provider payload includes current growth', 'no pageerror'] };
  await writeFile(`${out}/results.json`, JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result, null, 2));
} catch (error) {
  if (browser) {
    const page = browser.contexts()[0]?.pages()[0];
    if (page) { await page.screenshot({ path: `${out}/failure.png`, fullPage: true }); console.error((await page.locator('body').innerText()).slice(-3000)); }
  }
  throw error;
} finally { await browser?.close(); await server.close(); }
