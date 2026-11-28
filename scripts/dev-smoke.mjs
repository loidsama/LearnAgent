import { createServer } from 'vite';
import { _electron as electron, expect } from '@playwright/test';
import electronPath from 'electron';
import { mkdir, mkdtemp, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';

await mkdir('test-results', { recursive: true });
const dataDir = await mkdtemp(path.resolve('test-results/dev-'));
const env = { ...process.env, YANSTUDY_DEV: '1', YANSTUDY_DATA_DIR: dataDir, YANSTUDY_E2E: '1' };
delete env.ELECTRON_RUN_AS_NODE;
const server = await createServer({ optimizeDeps: { force: true } });
let app;
try {
  await server.listen();
  app = await electron.launch({ executablePath: electronPath, args: ['.'], env });
  const page = await app.firstWindow();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await expect(page.getByRole('button', { name: '设置', exact: true })).toBeVisible({
    timeout: 15000,
  });
  await page.getByRole('button', { name: '新对话', exact: false }).first().click();
  await expect(page.getByRole('textbox', { name: '消息', exact: true })).toBeVisible();
  expect(errors).toEqual([]);
  await writeFile(
    'test-results/dev-smoke-results.json',
    JSON.stringify({ passed: true, errors }, null, 2),
  );
  console.log('开发模式启动、IPC 和新会话：通过');
} finally {
  if (app) {
    await app.evaluate(() => globalThis.__yanstudyRuntime?.quit()).catch(() => {});
    await app.close().catch(() => {});
  }
  await server.close();
  await rm(dataDir, { recursive: true, force: true, maxRetries: 5 });
}
