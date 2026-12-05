import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const OUT_DIR = path.resolve('verification/ui-modernization-20261117');
fs.mkdirSync(OUT_DIR, { recursive: true });

const PORT = 4179;
const URL = `http://127.0.0.1:${PORT}`;

function startPreview() {
  const proc = spawn('npx', ['vite', 'preview', '--host', '127.0.0.1', '--port', String(PORT), '--strictPort'], {
    stdio: 'ignore',
    shell: true,
  });
  return proc;
}

async function waitForServer(url, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error('Preview server did not start in time');
}

async function run() {
  const server = startPreview();
  const report = {
    url: URL,
    pageErrors: [],
    consoleErrors: [],
    desktop: {},
    mobile: {},
    screenshots: [],
  };

  try {
    await waitForServer(URL);
    const browser = await chromium.launch({
      headless: true,
      executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    });

    // === 1. DESKTOP (1280x900) ===
    const dCtx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const dPage = await dCtx.newPage();
    dPage.on('pageerror', (e) => report.pageErrors.push(String(e)));
    dPage.on('console', (msg) => {
      if (msg.type() === 'error') report.consoleErrors.push(msg.text());
    });

    await dPage.goto(URL, { waitUntil: 'networkidle' });
    await dPage.waitForSelector('.workbench-home');

    // Create a character & start a session so we have live messages & details
    await dPage.click('button[aria-label="新建人物卡"]');
    await dPage.fill('input[maxlength="200"]', 'Elias');
    await dPage.fill('textarea[placeholder*="说话习惯"]', '冷静、克制、擅长推理。');
    await dPage.click('button[role="tab"]:has-text("开场与示例")');
    await dPage.fill('textarea[placeholder*="第一条角色消息"]', '「欢迎回来，我们继续昨天未完成的调查。」\n\n*他合上手中的牛皮笔记本，抬头望向窗外细雨。*');
    await dPage.click('button:has-text("保存人物卡")');
    await dPage.waitForTimeout(300);

    // Select Elias in the left contacts list
    await dPage.click('.home-list .character-filter button:has-text("Elias")');
    await dPage.waitForTimeout(200);

    // Screenshot: Desktop Chat 3-column + Contact Detail
    await dPage.screenshot({ path: path.join(OUT_DIR, 'desktop-chat-3col.png') });
    report.screenshots.push('desktop-chat-3col.png');

    // Switch right tab to 新建对话 & create a session
    await dPage.click('.home-info .profile-tabs button:has-text("新建对话")');
    await dPage.click('.home-info .new-chat-modes button:has-text("快速新建对话")');
    await dPage.fill('label:has-text("会话名称") input', '雨夜书房');
    await dPage.click('button:has-text("创建会话")');
    await dPage.waitForTimeout(300);

    // Screenshot: Desktop Chat Conversation
    await dPage.screenshot({ path: path.join(OUT_DIR, 'desktop-chat-conversation.png') });
    report.screenshots.push('desktop-chat-conversation.png');

    // Open + menu in composer
    await dPage.click('.composer-plus-btn');
    await dPage.waitForSelector('.composer-plus-menu');
    await dPage.screenshot({ path: path.join(OUT_DIR, 'desktop-chat-plus-menu.png') });
    report.screenshots.push('desktop-chat-plus-menu.png');
    await dPage.keyboard.press('Escape');

    // Open Left Rail: Models (API & Account Login tabs)
    await dPage.click('.home-nav nav button[aria-label="模型"]');
    await dPage.waitForSelector('.model-settings-body');
    await dPage.screenshot({ path: path.join(OUT_DIR, 'desktop-models-api.png') });
    report.screenshots.push('desktop-models-api.png');

    await dPage.click('.model-settings-body button[role="tab"]:has-text("账号登录")');
    await dPage.screenshot({ path: path.join(OUT_DIR, 'desktop-models-account.png') });
    report.screenshots.push('desktop-models-account.png');

    // Open Left Rail: Presets
    await dPage.click('.home-nav nav button[aria-label="预设"]');
    await dPage.waitForSelector('.preset-editor-body');
    await dPage.screenshot({ path: path.join(OUT_DIR, 'desktop-presets.png') });
    report.screenshots.push('desktop-presets.png');

    // Open Worldbook 80% Modal
    await dPage.click('.home-nav nav button[aria-label="世界书"]');
    await dPage.waitForSelector('.xl-dialog');
    await dPage.screenshot({ path: path.join(OUT_DIR, 'desktop-worldbook-modal.png') });
    report.screenshots.push('desktop-worldbook-modal.png');
    await dPage.keyboard.press('Escape');

    // Open Left Rail: Memory & Psychology
    await dPage.click('.home-nav nav button[aria-label="记忆与性格"]');
    await dPage.waitForSelector('.left-hub-panel');
    await dPage.screenshot({ path: path.join(OUT_DIR, 'desktop-memory-hub.png') });
    report.screenshots.push('desktop-memory-hub.png');

    // Open Left Rail: Settings (7-dim Appearance)
    await dPage.click('.home-nav nav button[aria-label="设置"]');
    await dPage.waitForSelector('.appearance-editor');
    await dPage.screenshot({ path: path.join(OUT_DIR, 'desktop-settings-appearance.png') });
    report.screenshots.push('desktop-settings-appearance.png');

    // Switch back to Contacts and check overflow
    await dPage.click('.home-nav nav button[aria-label="联系人"]');
    const dOverflow = await dPage.evaluate(() => ({
      scrollW: document.documentElement.scrollWidth,
      innerW: window.innerWidth,
    }));
    report.desktop.overflow1280 = dOverflow;

    // Switch to Writing mode & create project
    await dPage.click('.mode-switch button:has-text("Writing")');
    await dPage.waitForTimeout(200);
    dPage.once('dialog', (dialog) => dialog.accept('雾港长夜'));
    await dPage.click('.home-empty button:has-text("新建项目")');
    await dPage.waitForTimeout(400);
    await dPage.screenshot({ path: path.join(OUT_DIR, 'desktop-writing-main.png') });
    report.screenshots.push('desktop-writing-main.png');

    // Writing Focus Mode
    await dPage.click('.writing-chat-title button:has-text("专注")');
    await dPage.waitForTimeout(200);
    await dPage.screenshot({ path: path.join(OUT_DIR, 'desktop-writing-focus.png') });
    report.screenshots.push('desktop-writing-focus.png');
    await dPage.click('.writing-chat-title button:has-text("退出专注")');

    // Check 1920x1080 overflow
    await dPage.setViewportSize({ width: 1920, height: 1080 });
    await dPage.click('.mode-switch button:has-text("Chat")');
    await dPage.waitForTimeout(200);
    report.desktop.overflow1920 = await dPage.evaluate(() => ({
      scrollW: document.documentElement.scrollWidth,
      innerW: window.innerWidth,
    }));

    // === 2. MOBILE (390x844) ===
    const mCtx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true });
    const mPage = await mCtx.newPage();
    mPage.on('pageerror', (e) => report.pageErrors.push(String(e)));

    await mPage.goto(URL, { waitUntil: 'networkidle' });
    await mPage.waitForSelector('.mobile-chat-shell');

    // Create a character on mobile for clean visual
    await mPage.click('.mobile-top-actions button[aria-label="新建联系人"]');
    await mPage.fill('input[maxlength="200"]', 'Elias');
    await mPage.click('button[role="tab"]:has-text("开场与示例")');
    await mPage.fill('textarea[placeholder*="第一条角色消息"]', '「欢迎来到移动端对话视图。」\n\n*雾气在玻璃窗外缓缓散开，长篇叙事内容在移动端应当保持宽敞的阅读空间，不被挤压在过窄的气泡里。*');
    await mPage.click('button:has-text("保存人物卡")');
    await mPage.waitForTimeout(300);

    // Mobile Contacts Home
    await mPage.screenshot({ path: path.join(OUT_DIR, 'mobile-contacts-home.png') });
    report.screenshots.push('mobile-contacts-home.png');

    // Mobile Contact Detail
    await mPage.click('.mobile-chat-shell .character-filter button:has-text("Elias")');
    await mPage.waitForTimeout(200);
    await mPage.screenshot({ path: path.join(OUT_DIR, 'mobile-contact-detail.png') });
    report.screenshots.push('mobile-contact-detail.png');

    // Mobile New Chat -> Conversation Page (Bubble Mode)
    await mPage.click('.mobile-detail-body .profile-tabs button:has-text("新建对话")');
    await mPage.click('.mobile-detail-body .new-chat-modes button:has-text("快速新建对话")');
    await mPage.fill('label:has-text("会话名称") input', '移动对话');
    await mPage.click('button:has-text("创建会话")');
    await mPage.waitForTimeout(300);

    const navHiddenInChat = await mPage.evaluate(() => {
      const nav = document.querySelector('.mobile-bottom-nav');
      return !nav || getComputedStyle(nav).display === 'none';
    });
    report.mobile.bottomNavHiddenInChat = navHiddenInChat;

    await mPage.screenshot({ path: path.join(OUT_DIR, 'mobile-chat-bubble.png') });
    report.screenshots.push('mobile-chat-bubble.png');

    // Mobile Continuous Reading Mode
    await mPage.click('.reading-toggle-btn');
    await mPage.waitForTimeout(200);
    await mPage.screenshot({ path: path.join(OUT_DIR, 'mobile-chat-reading.png') });
    report.screenshots.push('mobile-chat-reading.png');

    // Mobile Composer + Menu
    await mPage.click('.composer-plus-btn');
    await mPage.waitForSelector('.composer-plus-menu');
    await mPage.screenshot({ path: path.join(OUT_DIR, 'mobile-chat-plus-menu.png') });
    report.screenshots.push('mobile-chat-plus-menu.png');
    await mPage.keyboard.press('Escape');

    // Back to Contacts Home -> Settings tab
    await mPage.click('.chat-back-btn');
    await mPage.waitForTimeout(200);
    await mPage.click('.mobile-bottom-nav button:has-text("设置")');
    await mPage.waitForTimeout(200);
    await mPage.screenshot({ path: path.join(OUT_DIR, 'mobile-settings.png') });
    report.screenshots.push('mobile-settings.png');

    report.mobile.overflow390 = await mPage.evaluate(() => ({
      scrollW: document.documentElement.scrollWidth,
      innerW: window.innerWidth,
    }));

    // Check 430x932 overflow
    await mPage.setViewportSize({ width: 430, height: 932 });
    await mPage.waitForTimeout(150);
    report.mobile.overflow430 = await mPage.evaluate(() => ({
      scrollW: document.documentElement.scrollWidth,
      innerW: window.innerWidth,
    }));

    await browser.close();
    fs.writeFileSync(path.join(OUT_DIR, 'browser-report.json'), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report, null, 2));
  } finally {
    server.kill('SIGTERM');
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
