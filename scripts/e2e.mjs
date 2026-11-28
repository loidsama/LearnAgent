import { pdf } from '../tests/fixtures.mjs';
import { _electron as electron, expect } from '@playwright/test';
import electronPath from 'electron';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';

const out = path.resolve('test-results');
await mkdir(out, { recursive: true });
const dataDir = await mkdtemp(path.join(out, 'desktop-'));
const requests = [];
let loopRequests = 0;
const server = createServer(async (req, res) => {
  let data = '';
  for await (const piece of req) data += piece;
  const body = JSON.parse(data);
  requests.push(body);
  const last = body.messages.findLast((m) => m.role === 'user');
  const prompt = typeof last.content === 'string' ? last.content : last.content[0].text;
  if (prompt.includes('触发失败')) {
    res.writeHead(401);
    res.end('never expose secret');
    return;
  }
  if (prompt === '验证工具循环' && ++loopRequests === 1) {
    res.writeHead(503).end();
    return;
  }
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  const send = (text) =>
    res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`);
  if (prompt === '验证工具循环') {
    if (loopRequests === 2) send('已经收到的回答。');
    const call = {
      index: 0,
      id: `loop-${loopRequests}`,
      function: {
        name: 'search_materials',
        arguments: loopRequests === 2 ? '{"query":"极限"}' : '{ "query": " 极限 " }',
      },
    };
    const choice = { delta: { tool_calls: [call] }, finish_reason: 'tool_calls' };
    res.end(`data: ${JSON.stringify({ choices: [choice] })}\n\n`);
    return;
  }
  if (body.messages[0].content.includes('你是考研复习教师')) {
    const input = JSON.parse(prompt);
    const result = input.已有连线
      ? { links: [{ a: '极限', b: '圆心角', reason: '核对角度是否用弧度表示。' }] }
      : input.questions
        ? { results: [{ id: '1', score: 70, feedback: '需要写出适用条件' }] }
        : input.题数
          ? {
              questions: [
                {
                  type: '简答',
                  topic: '极限',
                  prompt: '写出这个极限成立的条件。',
                  options: [],
                  rubric: '角度以弧度度量',
                },
              ],
            }
          : {
              question: '正弦基本极限的单位条件是什么？',
              notes: '需要使用弧度制。',
              domain: '高等数学',
              kind: '疑问',
              topics: ['极限', '弧度'],
            };
    send(JSON.stringify(result));
    res.end('data: [DONE]\n\n');
    return;
  }
  send('我们从定义出发。\n\n');
  if (prompt.includes('慢速')) {
    const timer = setTimeout(() => {
      if (!res.destroyed) {
        send('迟到的回答');
        res.end('data: [DONE]\n\n');
      }
    }, 10000);
    res.on('close', () => clearTimeout(timer));
    return;
  }
  send(
    '极限公式：$\\lim_{x\\to 0} \\frac{\\sin x}{x}=1$。\n\n```python\nprint("学习")\n```\n\n这是本地测试接口返回的内容。',
  );
  res.end('data: [DONE]\n\n');
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const baseUrl = `http://127.0.0.1:${server.address().port}/v1`;
const env = { ...process.env, YANSTUDY_DATA_DIR: dataDir, YANSTUDY_E2E: '1' };
delete env.ELECTRON_RUN_AS_NODE;
delete env.YANSTUDY_DEV;
let app, page;
const errors = [];
const mainErrors = [];
const steps = [];
async function launch() {
  // Some Windows sessions (restricted tokens, VMs) cannot start a sandboxed GPU process.
  // Opt-in only: the flag weakens the browser sandbox and must not be used for normal runs.
  const headlessFlags =
    process.env.YANSTUDY_E2E_NO_SANDBOX === '1' ? ['--no-sandbox', '--disable-gpu'] : [];
  app = await electron.launch({
    executablePath: process.env.YANSTUDY_E2E_EXECUTABLE || electronPath,
    args: process.env.YANSTUDY_E2E_EXECUTABLE ? headlessFlags : [...headlessFlags, '.'],
    env,
    timeout: 30000,
  });
  await app.evaluate(({ clipboard, nativeImage }) => {
    clipboard.availableFormats = () => [];
    clipboard.readImage = () => nativeImage.createEmpty();
  });
  app.on('window', (window) => window.on('pageerror', (e) => errors.push(e.message)));
  app.process()?.stderr?.on('data', (chunk) => mainErrors.push(chunk.toString()));
  page = await app.firstWindow();
  page.on('pageerror', (e) => errors.push(e.message));
  const windows = app.windows();
  page = windows.find((item) => !item.url().includes('floating.html')) || page;
  await page.waitForLoadState('domcontentloaded');
  await expect(page.getByRole('button', { name: '设置', exact: true })).toBeVisible();
}
async function quitApp() {
  await app.evaluate(() => globalThis.__yanstudyRuntime?.quit()).catch(() => {});
  await app.waitForEvent('close', { timeout: 10000 }).catch(() => {});
  await app.close().catch(() => {});
}
async function closeModal() {
  await page.getByRole('dialog').last().getByRole('button', { name: '关闭', exact: true }).click();
}
async function chat(text) {
  await page.getByRole('textbox', { name: '消息', exact: true }).fill(text);
  await page.getByRole('button', { name: '发送消息', exact: true }).click();
  await expect(page.getByRole('button', { name: '停止', exact: true })).toHaveCount(0, {
    timeout: 10000,
  });
}
try {
  await launch();
  await page.screenshot({ path: path.join(out, 'desktop-welcome.png') });
  steps.push('桌面启动、空状态与导航');
  await page.getByRole('button', { name: '新建项目', exact: true }).click();
  await page.getByLabel('项目名称', { exact: true }).fill('数学复习');
  await page.getByLabel('项目指令（可选）').fill('解释符号含义。');
  await page.getByRole('button', { name: '保存项目', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.getByRole('button', { name: '新对话', exact: false }).first().click();
  await expect(page.getByRole('textbox', { name: '消息' })).toBeVisible();
  steps.push('项目创建与项目会话创建');
  await page.getByRole('button', { name: '设置', exact: true }).click();
  await page.getByLabel('服务名称', { exact: true }).fill('本地验证');
  await page.getByLabel('模型 ID', { exact: true }).fill('fixture-model');
  await page.getByLabel('API 基地址', { exact: false }).fill(baseUrl);
  await page.getByLabel('API 密钥', { exact: false }).fill('local-test-not-real-key');
  await page.getByRole('button', { name: '测试连接', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('文本连接成功');
  await page.getByRole('button', { name: '保存服务', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('已保存');
  await page.screenshot({ path: path.join(out, 'desktop-settings.png') });
  await closeModal();
  const snap = await page.evaluate(() => window.yanstudy.command('snapshot'));
  assert.equal(snap.providers[0].hasKey, 1);
  assert.equal(JSON.stringify(snap).includes('local-test-not-real-key'), false);
  const bytes = await readFile(path.join(dataDir, 'yanstudy.sqlite-wal'));
  assert.equal(bytes.includes(Buffer.from('local-test-not-real-key')), false);
  steps.push('API 配置、真实 HTTP/SSE 连接测试、系统加密凭据不回传');
  await chat('请解释这个极限公式');
  await expect(page.locator('.assistant .markdown')).toContainText('从定义出发');
  await expect(page.locator('.katex')).toHaveCount(1);
  await expect(page.getByRole('button', { name: '复制代码', exact: true })).toBeVisible();
  await page.screenshot({ path: path.join(out, 'desktop-chat.png') });
  steps.push('多轮流式对话、Markdown、数学公式、代码块');
  await page.getByRole('button', { name: '记入复习', exact: true }).click();
  await expect(page.getByLabel('知识点（用顿号分隔）')).toHaveValue('极限、弧度');
  await expect(page.getByLabel('所属领域')).toHaveValue('高等数学');
  await expect(page.getByLabel('记录类型')).toHaveValue('疑问');
  await page.getByLabel('所属领域').fill('微积分');
  const pid = await page.evaluate(
    async () => (await window.yanstudy.command('snapshot')).projects[0].id,
  );
  const cardCount = () =>
    page.evaluate(
      async (projectId) =>
        (await window.yanstudy.command('studyOverview', { projectId })).cards.length,
      pid,
    );
  assert.equal(await cardCount(), 0);
  await closeModal();
  assert.equal(await cardCount(), 0);
  await page.getByRole('button', { name: '返回学习空间' }).click();
  await page.getByRole('button', { name: '记入复习', exact: true }).click();
  await expect(page.getByLabel('知识点（用顿号分隔）')).toHaveValue('极限、弧度');
  await page.getByLabel('所属领域').fill('微积分');
  await page.getByRole('button', { name: '保存到项目记忆' }).click();
  await expect(page.getByRole('button', { name: '回到原消息' })).toBeVisible();
  await page.evaluate(() => {
    const proto = CanvasRenderingContext2D.prototype;
    const curve = proto.quadraticCurveTo;
    window.graphCurves = 0;
    window.crossDomainCurves = 0;
    proto.quadraticCurveTo = function (...args) {
      if (this.canvas.closest('.graph-canvas') && args.every(Number.isFinite)) {
        window.graphCurves++;
        if (this.getLineDash().length) window.crossDomainCurves++;
      }
      return curve.apply(this, args);
    };
  });
  await page.getByRole('button', { name: '微积分 › 极限 查看这个考点' }).click();
  await expect(page.getByRole('heading', { name: '极限', exact: true })).toBeVisible();
  await expect(page.getByLabel('知识点关系图')).toContainText('需要使用弧度制。');
  await expect.poll(() => page.evaluate(() => window.graphCurves)).toBeGreaterThan(0);
  await page.getByRole('button', { name: /同题涉及两项考点/ }).click();
  await expect(page.getByRole('button', { name: '回到原消息' })).toBeVisible();
  await page.getByRole('button', { name: '我的难点', exact: true }).click();
  await expect(page.getByLabel('我的复习难点')).toContainText('0 道错题 · 1 个待解疑问');
  await page.getByRole('button', { name: '弧度', exact: true }).click();
  await expect(page.getByRole('heading', { name: '弧度', exact: true })).toBeVisible();
  const geometryCard = await page.evaluate(
    (projectId) =>
      window.yanstudy.command('studySave', {
        projectId,
        kind: '疑问',
        question: '怎样用弧长求圆心角？',
        notes: '核对弧长与半径。',
        domain: '几何',
        topics: ['圆心角'],
      }),
    pid,
  );
  await page.getByRole('button', { name: '全局知识地图', exact: true }).click();
  await page.getByRole('button', { name: '用当前模型补充考点关联' }).click();
  await expect(page.getByRole('status')).toContainText('新增 1 组关联');
  await expect.poll(() => page.evaluate(() => window.crossDomainCurves)).toBeGreaterThan(0);
  await page.getByRole('button', { name: /几何.*考点/ }).click();
  await page.getByRole('button', { name: /圆心角.*1 条/ }).click();
  await expect(page.getByLabel('知识点关系图')).toContainText('核对角度是否用弧度表示。');
  await page.evaluate(
    ({ projectId, id }) => window.yanstudy.command('deleteMemory', { projectId, id }),
    { projectId: pid, id: geometryCard },
  );
  steps.push('聊天草稿取消与确认、归属直达考点、实际画线、关联原题与个人难点');
  await page.getByRole('button', { name: '在线自测', exact: true }).click();
  await page.getByLabel('题数', { exact: true }).fill('1');
  await page.getByRole('button', { name: '生成自测' }).click();
  await page.getByLabel('第 1 题答案').fill('角度趋于零');
  await page.getByRole('button', { name: '提交给当前模型批改' }).click();
  await expect(page.getByText('70 / 100', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '记入错题本' }).click();
  await page.getByRole('button', { name: '保存到项目记忆' }).click();
  await expect(page.getByRole('heading', { name: '写出这个极限成立的条件。' })).toBeVisible();
  await page.getByRole('button', { name: '返回学习空间' }).click();
  steps.push('从聊天整理疑问、查看知识图谱、在线出题和批改、失分题回到错题本');
  await page.getByRole('button', { name: '记忆管理', exact: true }).click();
  await page.getByRole('button', { name: '添加记忆', exact: true }).click();
  await page.getByLabel('主题', { exact: false }).fill('目标');
  await page.getByLabel('记忆内容', { exact: true }).fill('记忆独有暗号：数列研究');
  await page.getByRole('button', { name: '确认保存', exact: true }).click();
  await expect(page.getByText('记忆已保存，后续请求将遵循当前开关。')).toBeVisible();
  await page.screenshot({ path: path.join(out, 'desktop-memory.png') });
  const personalTab = page.getByRole('button', { name: '个人记忆 · 跨会话' });
  const projectTab = page.getByRole('button', { name: '项目记忆 · 数学复习' });
  const memoryRows = page.locator('.memory-list .memory-item');
  await expect(memoryRows.filter({ hasText: '记忆独有暗号' })).toHaveCount(1);
  // Inspect the first render after switching, while the new IPC read is still pending.
  const visibleTopics = await personalTab.evaluate(async (tab) => {
    tab.click();
    await Promise.resolve();
    return [...document.querySelectorAll('.memory-list .memory-item')].map(
      (row) => row.textContent,
    );
  });
  assert.deepEqual(visibleTopics, []);
  await expect(page.getByText('这个范围还没有记忆。', { exact: false })).toBeVisible();
  await projectTab.click();
  await expect(memoryRows.filter({ hasText: '记忆独有暗号' })).toHaveCount(1);
  steps.push('记忆管理切换范围时清空旧列表，项目记忆仅显示在项目标签页');
  await closeModal();
  await page.getByRole('button', { name: '新对话', exact: false }).first().click();
  await chat('继续目标记忆');
  assert.ok(JSON.stringify(requests.at(-1)).includes('记忆独有暗号'));
  await page.getByRole('button', { name: '上下文', exact: true }).first().click();
  const debugDialog = page.getByRole('dialog', { name: '上下文与召回诊断' });
  await expect(debugDialog).toContainText('记忆候选');
  await expect(debugDialog).toContainText('实际发送的完整消息 · 2 条');
  await expect(debugDialog).toContainText('记忆独有暗号');
  await expect(debugDialog).not.toContainText('读取失败');
  await debugDialog.locator('summary').last().click();
  await expect(debugDialog).toContainText('继续目标记忆');
  await page.screenshot({ path: path.join(out, 'desktop-context-debug.png') });
  await closeModal();
  steps.push('上下文与召回诊断弹窗');
  await page.getByRole('checkbox', { name: '项目记忆', exact: true }).uncheck();
  await chat('记忆已关闭');
  assert.equal(JSON.stringify(requests.at(-1)).includes('记忆独有暗号'), false);
  steps.push('跨会话项目记忆与关闭后不注入');
  await page.getByRole('button', { name: '记忆管理', exact: true }).click();
  await page.getByRole('button', { name: /目标.*记忆独有暗号/ }).click();
  await page.getByLabel('记忆内容', { exact: true }).fill('更新后的独有暗号');
  await page.getByRole('button', { name: '确认保存', exact: true }).click();
  await expect(page.getByText('记忆已保存，后续请求将遵循当前开关。')).toBeVisible();
  await page.getByRole('button', { name: '删除记忆', exact: true }).click();
  await page.getByRole('button', { name: '删除', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.getByRole('checkbox', { name: '项目记忆', exact: true }).check();
  await chat('删除后继续');
  assert.equal(JSON.stringify(requests.at(-1)).includes('更新后的独有暗号'), false);
  steps.push('记忆编辑、删除与重新启用后不复原');
  const textPath = path.join(dataDir, '极限笔记.txt');
  await writeFile(textPath, '资料独有内容：极限的定义要求任意 epsilon 大于零。');
  await app.evaluate(({ dialog }, file) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] });
  }, textPath);
  await page.getByRole('button', { name: '附件', exact: true }).click();
  await expect(page.locator('.composer-card .chip')).toContainText('极限笔记.txt');
  await chat('解释笔记里的 epsilon');
  assert.ok(JSON.stringify(requests.at(-1)).includes('资料独有内容'));
  steps.push('原生文件选择入口、后台解析、资料检索与来源');
  await page.getByRole('button', { name: '资料', exact: true }).click();
  await page.getByRole('button', { name: /极限笔记.txt.*会话附件/ }).click();
  await expect(page.getByRole('dialog').last()).toContainText('资料独有内容');
  await closeModal();
  await closeModal();
  steps.push('资料原文预览');
  const pdfPath = path.join(dataDir, 'limit.pdf');
  await writeFile(pdfPath, pdf('PDF fixture limit theorem.'));
  await app.evaluate(({ dialog }, file) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] });
  }, pdfPath);
  await page.getByRole('button', { name: '附件', exact: true }).click();
  await expect(page.locator('.composer-card .chip')).toContainText('limit.pdf', { timeout: 10000 });
  await chat('引用 PDF 里的定理');
  assert.ok(JSON.stringify(requests.at(-1)).includes('PDF fixture limit theorem'));
  steps.push('Electron 后台 PDF worker 实际解析与模型输入');

  // Project materials page: the original file is kept, and a slice jumps back into it.
  await page.getByRole('button', { name: '资料管理', exact: true }).click();
  await expect(page.getByRole('heading', { name: '项目资料' })).toBeVisible();
  const pdfRow = page.locator('.material-row', { hasText: 'limit.pdf' });
  await expect(pdfRow).toContainText('原文件');
  await pdfRow.getByRole('button', { name: '片段', exact: true }).click();
  await pdfRow.locator('.material-chunk button').first().click();
  await expect(page.getByRole('dialog').last()).toContainText('已定位到第 1 页');
  await expect(page.getByRole('dialog').last()).toContainText('第 1 / 1 页');
  await expect(page.getByRole('dialog').last().locator('canvas')).toBeVisible();
  await expect(page.getByRole('dialog').last().locator('.pdf-mark').first()).toBeVisible();
  await closeModal();
  await page.getByRole('button', { name: '返回学习空间', exact: true }).click();
  steps.push('项目资料管理、原文件保留与片段定位');

  // Simulated capture sources avoid reading the user's desktop while exercising the full UI.
  await app.evaluate(({ desktopCapturer, nativeImage }) => {
    globalThis.captureCalls = 0;
    desktopCapturer.getSources = async () => {
      globalThis.captureCalls++;
      return [
        {
          id: 'screen:test',
          name: '测试屏幕',
          thumbnail: nativeImage.createFromBitmap(Buffer.alloc(100 * 100 * 4, 220), {
            width: 100,
            height: 100,
          }),
        },
      ];
    };
  });
  assert.equal(await app.evaluate(() => globalThis.captureCalls), 0);
  await page.getByRole('button', { name: '截取屏幕', exact: true }).click();
  await page.getByRole('button', { name: '裁切 测试屏幕', exact: true }).click();
  await page.getByRole('button', { name: '使用整张', exact: true }).click();
  await expect(page.getByRole('dialog').last().locator('img')).toBeVisible();
  await closeModal();
  await chat('看这张图片');
  await expect(page.locator('.message-error').last()).toContainText('视觉能力');
  assert.equal(await app.evaluate(() => globalThis.captureCalls), 1);
  await page.getByRole('button', { name: '设置', exact: true }).click();
  await page.getByRole('checkbox', { name: '支持图片理解', exact: true }).check();
  await page.getByRole('checkbox', { name: '支持工具调用', exact: true }).check();
  await page.getByRole('button', { name: '保存服务', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('已保存');
  await closeModal();
  await page.getByRole('button', { name: '重新生成最近回答', exact: true }).click();
  await expect(page.getByRole('button', { name: '停止', exact: true })).toHaveCount(0, {
    timeout: 10000,
  });
  await expect(page.locator('.assistant').last()).toContainText('从定义出发');
  assert.ok(JSON.stringify(requests.at(-1)).includes('data:image/png;base64,'));
  steps.push('主动屏幕快照（模拟来源）、预览、视觉能力错误与切换后重试');
  await page.getByRole('textbox', { name: '消息', exact: true }).fill('慢速生成');
  await page.getByRole('button', { name: '发送消息', exact: true }).click();
  await expect(page.getByRole('button', { name: '停止', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '停止', exact: true }).click();
  await expect(page.locator('.assistant').last()).toContainText('已停止');
  await chat('触发失败');
  await expect(page.locator('.message-error').last()).toContainText('鉴权失败');
  steps.push('停止生成、HTTP 鉴权失败、用户消息保留');
  await chat('验证工具循环');
  await expect(page.locator('.assistant').last()).toContainText('已经收到的回答');
  await expect(page.locator('.message-error').last()).toContainText('重复调用');
  assert.equal(loopRequests, 3);
  assert.equal(requests.at(-1).messages.filter((m) => m.role === 'tool').length, 1);
  steps.push('临时 HTTP 错误重试一次，规范化重复工具调用终止并保留部分回答');
  await app.evaluate(() =>
    globalThis.__yanstudyRuntime.service.store.db.exec(`
      CREATE TEMP TRIGGER fail_answer BEFORE UPDATE OF status ON messages WHEN old.status='streaming'
      BEGIN SELECT RAISE(ABORT, 'simulated write failure'); END;
    `),
  );
  try {
    await chat('验证保存失败');
    await expect(page.locator('.assistant').last()).toContainText('从定义出发');
    await expect(page.locator('.assistant').last()).toContainText('本地回答保存失败');
  } finally {
    await app.evaluate(() =>
      globalThis.__yanstudyRuntime.service.store.db.exec('DROP TRIGGER fail_answer'),
    );
  }
  steps.push('落库失败时界面仍显示已接收文本和保存错误');
  const before = await page.evaluate(async () => {
    const s = await window.yanstudy.command('snapshot');
    const c = s.conversations[0];
    return {
      id: c.id,
      name: c.name,
      detail: await window.yanstudy.command('detail', { id: c.id }),
    };
  });
  await quitApp();
  await launch();
  await page.getByRole('button', { name: '数学复习', exact: true }).click();
  await page.locator('.conversation-name').filter({ hasText: before.name }).click();
  await expect(page.locator('.messages')).toContainText('触发失败');
  const after = await page.evaluate((id) => window.yanstudy.command('detail', { id }), before.id);
  assert.equal(after.messages.length, before.detail.messages.length);
  const stopped = after.messages.find((m) => m.context?.errorCode === 'tool_repeat');
  assert.equal(stopped?.content, '已经收到的回答。');
  assert.equal(after.messages.at(-1).status, 'interrupted');
  steps.push('真实应用退出后重启恢复历史与凭据配置');

  const floatingPage = app.windows().find((item) => item.url().includes('floating.html'));
  assert.ok(floatingPage, '悬浮球窗口未创建');
  await floatingPage.getByRole('button', { name: '打开研伴输入', exact: true }).click();
  await expect(floatingPage.getByRole('textbox', { name: '悬浮球消息' })).toBeVisible();
  assert.equal(
    await floatingPage.evaluate(() => getComputedStyle(document.documentElement).backgroundColor),
    'rgba(0, 0, 0, 0)',
  );
  const ball = await floatingPage.evaluate(() => {
    const style = getComputedStyle(document.querySelector('.floating-ball'));
    return { width: style.width, height: style.height, radius: style.borderRadius };
  });
  assert.equal(ball.width, ball.height);
  assert.ok(
    parseFloat(ball.radius) >= parseFloat(ball.width) / 2,
    `悬浮球不是圆形：${ball.radius}`,
  );
  steps.push('悬浮球透明窗口为真圆形');
  await floatingPage.getByLabel('选择项目').selectOption({ label: '数学复习' });
  await floatingPage.getByLabel('选择对话').selectOption(before.id);
  await expect(floatingPage.locator('.floating-output')).toContainText('触发失败');
  await floatingPage.getByRole('textbox', { name: '悬浮球消息' }).fill('悬浮球继续追问');
  await floatingPage.getByRole('button', { name: '发送消息', exact: true }).click();
  await expect(floatingPage.locator('.floating-output')).toContainText('从定义出发', {
    timeout: 10000,
  });
  await floatingPage.screenshot({ path: path.join(out, 'desktop-floating.png') });
  await floatingPage.getByRole('button', { name: '收起研伴输入', exact: true }).click();
  await expect(floatingPage.getByRole('textbox', { name: '悬浮球消息' })).toHaveCount(0);
  await floatingPage.waitForTimeout(250);
  await floatingPage.getByRole('button', { name: '打开研伴输入', exact: true }).click();
  await expect(floatingPage.getByRole('textbox', { name: '悬浮球消息' })).toBeVisible();
  await floatingPage.keyboard.press('Escape');
  await expect(floatingPage.getByRole('textbox', { name: '悬浮球消息' })).toHaveCount(0);
  await floatingPage.waitForTimeout(250);
  await floatingPage.getByRole('button', { name: '打开研伴输入', exact: true }).click();
  await expect(floatingPage.getByRole('textbox', { name: '悬浮球消息' })).toBeVisible();
  await app.evaluate(({ desktopCapturer, nativeImage }) => {
    globalThis.floatingCaptureCalls = 0;
    desktopCapturer.getSources = async () => {
      globalThis.floatingCaptureCalls++;
      return [
        {
          id: 'screen:floating',
          name: '悬浮球测试屏幕',
          thumbnail: nativeImage.createFromBitmap(Buffer.alloc(60 * 60 * 4, 210), {
            width: 60,
            height: 60,
          }),
        },
      ];
    };
  });
  await floatingPage.getByRole('button', { name: '截取屏幕', exact: true }).click();
  await floatingPage.getByRole('button', { name: '裁切 悬浮球测试屏幕', exact: true }).click();
  await floatingPage.getByRole('button', { name: '使用整张', exact: true }).click();
  await expect(floatingPage.locator('.floating-chips')).toContainText('屏幕截图');
  await floatingPage.getByRole('textbox', { name: '悬浮球消息' }).fill('悬浮球看截图');
  const floatingInput = floatingPage.getByRole('textbox', { name: '悬浮球消息' });
  await floatingPage.getByLabel('选择项目').selectOption('');
  await expect(floatingInput).toHaveValue('');
  await expect(floatingPage.locator('.floating-chips')).toHaveCount(0);
  await floatingPage.getByLabel('选择项目').selectOption({ label: '数学复习' });
  await floatingPage.getByRole('button', { name: '开启新的对话' }).click();
  await expect(floatingPage.getByLabel('选择对话')).not.toHaveValue(before.id);
  await expect(floatingInput).toHaveValue('');
  await expect(floatingPage.locator('.floating-chips')).toHaveCount(0);
  await floatingPage.getByLabel('选择对话').selectOption(before.id);
  await expect(floatingInput).toHaveValue('悬浮球看截图');
  await expect(floatingPage.locator('.floating-chips')).toContainText('屏幕截图');
  steps.push('悬浮球草稿与截图按会话隔离，切回原会话恢复');
  await floatingPage.getByRole('button', { name: '发送消息', exact: true }).click();
  await expect(floatingPage.locator('.floating-output')).toContainText('从定义出发', {
    timeout: 10000,
  });
  assert.ok(JSON.stringify(requests.at(-1)).includes('data:image/png;base64,'));
  assert.equal(await app.evaluate(() => globalThis.floatingCaptureCalls), 1);
  steps.push('悬浮球展开、项目与对话选择、流式输出、点击与 Esc 收起、截屏附件发送');

  await expect(page.locator('.messages')).toContainText('悬浮球继续追问', { timeout: 10000 });
  steps.push('悬浮球发送的消息实时同步到主窗口');

  await page.getByRole('button', { name: '设置', exact: true }).click();
  await page.getByRole('tab', { name: '界面', exact: true }).click();
  await page.getByLabel('展开宽度（像素）').fill('480');
  await page.getByLabel('展开宽度（像素）').blur();
  await page.getByLabel('对话显示高度（像素）').fill('320');
  await page.getByLabel('对话显示高度（像素）').blur();
  await page.getByLabel('输入框高度（像素）').fill('200');
  await page.getByLabel('输入框高度（像素）').blur();
  await expect(page.getByText('已应用。')).toBeVisible();
  let bounds = await app.evaluate(() => globalThis.__yanstudyRuntime.windowBounds());
  const expanded = bounds.find((item) => item.url.includes('floating.html'));
  assert.ok(Math.abs(expanded.width - 480) <= 1, `悬浮球宽度未应用：${expanded.width}`);
  assert.ok(
    Math.abs(expanded.height - (320 + 56 + 16 + 200)) <= 1,
    `悬浮球高度未按两个面板设置应用：${expanded.height}`,
  );
  await closeModal();
  steps.push('界面设置分别调整展开宽度、对话显示高度与输入框高度');

  await app.evaluate(() => globalThis.__yanstudyRuntime.clickTrayItem('显示悬浮球'));
  bounds = await app.evaluate(() => globalThis.__yanstudyRuntime.windowBounds());
  assert.equal(bounds.find((item) => item.url.includes('floating.html')).visible, false);
  await app.evaluate(() => globalThis.__yanstudyRuntime.clickTrayItem('显示悬浮球'));
  bounds = await app.evaluate(() => globalThis.__yanstudyRuntime.windowBounds());
  assert.equal(bounds.find((item) => item.url.includes('floating.html')).visible, true);
  await app.evaluate(({ BrowserWindow }) => {
    const main = BrowserWindow.getAllWindows().find(
      (win) => !win.webContents.getURL().includes('floating.html'),
    );
    main.hide();
  });
  await app.evaluate(() => globalThis.__yanstudyRuntime.clickTrayItem('打开主窗口'));
  bounds = await app.evaluate(() => globalThis.__yanstudyRuntime.windowBounds());
  assert.equal(bounds.find((item) => !item.url.includes('floating.html')).visible, true);
  steps.push('托盘菜单控制悬浮球与恢复主窗口');

  assert.deepEqual(errors, []);
  await app.evaluate(() => globalThis.__yanstudyRuntime.clickTrayItem('退出研伴'));
  await app.waitForEvent('close', { timeout: 10000 });
  app = null;
  assert.equal(
    mainErrors.some((text) => text.includes('Object has been destroyed')),
    false,
    mainErrors.join(''),
  );
  steps.push('托盘退出程序真正结束进程且主进程无销毁错误');
  const db = new DatabaseSync(path.join(dataDir, 'yanstudy.sqlite'), { readOnly: true });
  try {
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  } finally {
    db.close();
  }
  steps.push('桌面测试数据库通过完整性和外键检查');
  await writeFile(
    path.join(
      out,
      process.env.YANSTUDY_E2E_EXECUTABLE ? 'packaged-e2e-results.json' : 'e2e-results.json',
    ),
    JSON.stringify({ passed: true, steps, pageErrors: errors, requests: requests.length }, null, 2),
  );
  console.log(JSON.stringify({ passed: true, steps, requests: requests.length }, null, 2));
} catch (error) {
  console.error(error);
  if (page) {
    await page.screenshot({ path: path.join(out, 'e2e-failure.png') }).catch(() => {});
    console.error(
      (
        await page
          .locator('body')
          .innerText()
          .catch(() => '')
      ).slice(-6000),
    );
  }
  await writeFile(
    path.join(
      out,
      process.env.YANSTUDY_E2E_EXECUTABLE ? 'packaged-e2e-results.json' : 'e2e-results.json',
    ),
    JSON.stringify({ passed: false, steps, error: error.message, pageErrors: errors }, null, 2),
  );
  process.exitCode = 1;
} finally {
  if (app) await quitApp().catch(() => {});
  await new Promise((r) => server.close(r));
  await rm(dataDir, { recursive: true, force: true, maxRetries: 5 });
}
