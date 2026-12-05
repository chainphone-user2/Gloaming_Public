import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { mkdir, writeFile } from 'node:fs/promises';
const out = '../弧光开发验收_20261119/browser';
await mkdir(out, { recursive: true });
const server = await createServer({ server: { host: '127.0.0.1', port: 0, strictPort: false }, logLevel: 'error' });
let browser;
const results = [];
try {
  await server.listen();
  const url = `http://127.0.0.1:${server.httpServer.address().port}`;
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  for (const viewport of [{ width: 1280, height: 900 }, { width: 390, height: 844 }]) {
    const context = await browser.newContext({ viewport, serviceWorkers: 'block' });
    const page = await context.newPage();
    page.setDefaultTimeout(60000);
    page.setDefaultNavigationTimeout(90000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    try {
      await page.goto(url);
      await page.getByRole('button', { name: '联系人', exact: true }).first().waitFor();
      const fixture = await page.evaluate(async () => {
        const { Repository } = await import('/src/data/repository.ts');
        const { Workspace } = await import('/src/services/workspace.ts');
        const { classifyConversation } = await import('/src/services/memory/conversations.ts');
        const repository = new Repository(), workspace = new Workspace(repository);
        const actor = await workspace.character('弧光验收人物', '酗酒是过去的习惯。');
        const session = await workspace.session(actor.id, '弧光验收会话', '');
        await classifyConversation(repository, session, 'main');
        await workspace.message(session.id, '你醉酒晕倒，是我救起了你。');
        await repository.close();
        return { sessionId: session.id };
      });
      await page.reload();
      const expand = page.getByRole('button', { name: '展开角色/项目列表', exact: true });
      if (viewport.width < 700 && await expand.count() && await expand.isVisible()) await expand.click();
      await page.getByRole('button', { name: /弧光验收人物/ }).first().click();
      await page.getByText('对话列表', { exact: true }).click();
      await page.getByRole('button', { name: /弧光验收会话/ }).click();
      const open = async name => {
        await page.getByRole('button', { name: '对话功能', exact: true }).click();
        await page.getByRole('menuitem', { name, exact: true }).click();
      };
      await open('心理状态');
      const psychology = page.getByRole('dialog', { name: '人物性格状态', exact: true });
      await psychology.waitFor();
      assert.ok((await psychology.innerText()).includes('还没有心理字段'));
      assert.ok(!(await psychology.innerText()).includes('Elias'));
      assert.equal(await psychology.locator('textarea').count(), 0);
      await psychology.getByRole('button', { name: '辅助变量与宏：心理配置和审核', exact: true }).click();
      const auxiliary = page.getByRole('dialog', { name: '辅助变量', exact: true });
      await auxiliary.getByRole('button', { name: '心理规则、状态JSON与兼容配置', exact: true }).click();
      const config = page.getByRole('dialog', { name: '心理状态', exact: true });
      await config.waitFor();
      assert.ok(!(await config.getByLabel('心理配置JSON', { exact: true }).inputValue()).includes('Elias'));
      await config.getByRole('button', { name: '关闭', exact: true }).click();
      await auxiliary.getByRole('button', { name: '关闭', exact: true }).click();
      await open('人物弧光');
      const panel = page.getByRole('dialog', { name: '人物弧光', exact: true });
      await panel.waitFor();
      assert.equal(await panel.getByLabel('议题', { exact: true }).count(), 0);
      await panel.getByRole('button', { name: '高级功能', exact: true }).click();
      await panel.getByLabel('议题', { exact: true }).fill('戒酒');
      await panel.getByLabel('节点标题', { exact: true }).fill('决定戒酒');
      await panel.getByLabel('当前状态或目标', { exact: true }).fill('正在尝试戒酒');
      await panel.getByLabel('后续表现', { exact: true }).fill('倾向拒绝酒精，但仍可能动摇');
      await panel.getByLabel('人工修改原因', { exact: true }).fill('合成资料验收');
      await panel.getByRole('button', { name: '确认人工状态／纠正', exact: true }).click();
      await panel.getByText('决定戒酒 · 已生效', { exact: true }).waitFor();
      const stored = await page.evaluate(async sessionId => {
        const { Repository } = await import('/src/data/repository.ts');
        const repository = new Repository();
        const session = (await repository.list()).find(r => r.id === sessionId);
        await repository.close();
        return session.arc;
      }, fixture.sessionId);
      assert.equal(stored.events.length, 1);
      assert.equal(stored.events[0].state, '正在尝试戒酒');
      await panel.getByRole('button', { name: '高级功能', exact: true }).click();
      await page.screenshot({ path: `${out}/arc-${viewport.width}.png`, fullPage: true });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
      await panel.getByRole('button', { name: '高级功能', exact: true }).click();
      await panel.getByLabel('当前状态或目标').fill('正在重新评估戒酒决定');
      await panel.getByRole('button', { name: '确认人工状态／纠正', exact: true }).click();
      await panel.getByRole('button', { name: '撤销此节点', exact: true }).first().click();
      await panel.getByRole('button', { name: '确认撤销', exact: true }).click();
      await panel.getByText('决定戒酒 · 已撤销', { exact: true }).waitFor();
      await panel.getByRole('button', { name: '关闭', exact: true }).click();
      assert.deepEqual(errors, []);
      results.push({ viewport, pass: true, checks: ['empty psychology without demo or JSON', 'shared auxiliary config entry', 'default immersive page', 'manual event persisted', 'no horizontal overflow', 'no pageerror'] });
      console.log('PASS viewport', viewport.width);
    } catch (error) {
      await page.screenshot({ path: `${out}/failure-${viewport.width}.png`, fullPage: true });
      console.error((await page.locator('body').innerText()).slice(-2500));
      throw error;
    } finally { await context.close(); }
  }
  await writeFile(`${out}/results.json`, JSON.stringify(results, null, 2));
  console.log(JSON.stringify(results, null, 2));
} finally { await browser?.close(); await server.close(); }
