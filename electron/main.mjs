import { app, BrowserWindow, dialog, safeStorage, session } from 'electron';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdir } from 'node:fs/promises';
import { Store } from '../core/store.mjs';
import { ApplicationService } from '../core/service.mjs';
import { CompatibleProvider } from '../core/provider.mjs';
import { Agent } from '../core/agent.mjs';
import { WindowManager } from './window-manager.mjs';
import { registerIpc } from './ipc.mjs';
import { createTray } from './tray.mjs';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
app.setName('研伴');
if (process.env.YANSTUDY_DATA_DIR) app.setPath('userData', process.env.YANSTUDY_DATA_DIR);
const locked = app.requestSingleInstanceLock();
if (!locked) app.quit();

let store, agent, windowManager, tray;
let quitting = false;

const safe = () => {
  if (
    !safeStorage.isEncryptionAvailable() ||
    (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text')
  )
    throw new Error('系统安全凭据存储不可用，无法保存或读取密钥。请启用系统密钥环后重试。');
};
const vault = {
  async encrypt(secret) {
    safe();
    return safeStorage.encryptString(secret).toString('base64');
  },
  async decrypt(cipher) {
    safe();
    try {
      return safeStorage.decryptString(Buffer.from(cipher, 'base64'));
    } catch {
      throw new Error('无法解密密钥，请在当前系统账户下重新保存 API 密钥。');
    }
  },
};

const quitApp = () => {
  if (quitting) return;
  quitting = true;
  windowManager?.prepareQuit();
  tray?.destroy();
  app.quit();
};

app.on('second-instance', () => windowManager?.showMain());
app.on('activate', () => windowManager?.showMain());
app.on('before-quit', () => {
  quitting = true;
  windowManager?.prepareQuit();
  agent?.shutdown();
  tray?.destroy();
});
app.on('window-all-closed', () => {
  // The tray and floating ball keep the app alive; quitting is explicit.
});

if (locked)
  app
    .whenReady()
    .then(async () => {
      await mkdir(app.getPath('userData'), { recursive: true });
      store = new Store(path.join(app.getPath('userData'), 'yanstudy.sqlite'));
      const service = new ApplicationService(store, vault, new CompatibleProvider());
      windowManager = new WindowManager({
        root,
        service,
        dev: process.env.YANSTUDY_DEV === '1' && !app.isPackaged,
      });
      agent = new Agent(service, (event) => windowManager.broadcast('agent-event', event));
      service.onChange = (change) => {
        if (change.ui && change.value) windowManager.applyUiSettings(change.value);
        windowManager.broadcast('data-changed', change);
        tray?.refresh();
      };
      registerIpc({ windowManager, service, agent, store });

      session.defaultSession.setPermissionRequestHandler((_wc, _permission, cb) => cb(false));
      session.defaultSession.setPermissionCheckHandler(() => false);

      windowManager.createMain();
      tray = createTray({ windowManager, service, quit: quitApp });

      const ui = service.uiSettings();
      if (ui.floatingBall) windowManager.createFloating();

      if (process.env.YANSTUDY_E2E === '1') {
        globalThis.__yanstudyRuntime = {
          windowManager,
          service,
          get tray() {
            return tray;
          },
          clickTrayItem(label) {
            const item = tray?.getMenu().items.find((entry) => entry.label === label);
            if (!item) throw new Error(`托盘菜单项不存在：${label}`);
            if (item.type === 'checkbox') item.checked = !item.checked;
            item.click(item);
          },
          quit: quitApp,
          windowBounds() {
            return BrowserWindow.getAllWindows().map((win) => ({
              ...win.getBounds(),
              visible: win.isVisible(),
              url: win.webContents.getURL(),
            }));
          },
        };
      }
    })
    .catch((error) => {
      dialog.showErrorBox(
        '研伴启动失败',
        `无法初始化本地应用。请检查数据目录和依赖安装。\n${error.message.replace(/[\r\n].*/s, '')}`,
      );
      app.quit();
    });
