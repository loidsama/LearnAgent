import { BrowserWindow, screen } from 'electron';
import path from 'node:path';
import {
  COLLAPSED_SIZE,
  clampCollapsedPosition,
  computeExpandedLayout,
  defaultFloatingPosition,
  intersectsWorkArea,
} from './floating-geometry.mjs';

export class WindowManager {
  constructor({ root, service, dev = false }) {
    this.root = root;
    this.service = service;
    this.dev = dev;
    this.windows = new Map();
    this.main = null;
    this.floating = null;
    this.floatingState = 'collapsed';
    this.floatingLayout = null;
    this.isQuitting = false;
  }

  pageUrl(page) {
    return this.dev ? `http://127.0.0.1:5173/${page}` : null;
  }

  load(win, page) {
    if (this.dev) return win.loadURL(this.pageUrl(page));
    return win.loadFile(path.join(this.root, 'dist', page));
  }

  register(win, role) {
    // Capture the id now: after `closed`, `win.webContents` is destroyed and
    // reading `.id` throws "Object has been destroyed".
    const webContentsId = win.webContents.id;
    this.windows.set(webContentsId, { role, win });
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (event) => event.preventDefault());
    win.on('closed', () => {
      this.windows.delete(webContentsId);
      if (this.main === win) this.main = null;
      if (this.floating === win) {
        this.floating = null;
        this.floatingState = 'collapsed';
        this.floatingLayout = null;
      }
    });
  }

  roleOf(webContents) {
    return this.windows.get(webContents.id)?.role ?? null;
  }

  broadcast(channel, payload) {
    for (const { win } of this.windows.values()) {
      if (!win.isDestroyed() && !win.webContents.isDestroyed())
        win.webContents.send(channel, payload);
    }
  }

  createMain() {
    if (this.main && !this.main.isDestroyed()) return this.main;
    const win = new BrowserWindow({
      width: 1260,
      height: 850,
      minWidth: 880,
      minHeight: 620,
      title: '研伴 · 考研学习助手',
      backgroundColor: '#f8f9f6',
      autoHideMenuBar: true,
      webPreferences: {
        preload: path.join(this.root, 'electron/preload.cjs'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true,
      },
    });
    this.main = win;
    this.register(win, 'main');
    win.on('close', (event) => {
      if (this.isQuitting) return;
      event.preventDefault();
      win.hide();
    });
    this.load(win, 'index.html');
    return win;
  }

  showMain() {
    const win = this.createMain();
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  }

  primaryWorkArea() {
    return screen.getPrimaryDisplay().workArea;
  }

  displayForPosition(position) {
    const point = {
      x: position.x + COLLAPSED_SIZE / 2,
      y: position.y + COLLAPSED_SIZE / 2,
    };
    const display = screen
      .getAllDisplays()
      .find((item) => intersectsWorkArea(position, item.workArea));
    return display ?? screen.getDisplayNearestPoint(point);
  }

  collapsedPosition() {
    const ui = this.service.uiSettings();
    const primary = this.primaryWorkArea();
    if (Number.isFinite(ui.floatingX) && Number.isFinite(ui.floatingY)) {
      const candidate = { x: ui.floatingX, y: ui.floatingY };
      const display = screen
        .getAllDisplays()
        .find((item) => intersectsWorkArea(candidate, item.workArea));
      if (display) return clampCollapsedPosition(candidate, display.workArea);
    }
    return defaultFloatingPosition(primary);
  }

  createFloating() {
    if (this.floating && !this.floating.isDestroyed()) return this.floating;
    const position = this.collapsedPosition();
    const win = new BrowserWindow({
      x: position.x,
      y: position.y,
      width: COLLAPSED_SIZE,
      height: COLLAPSED_SIZE,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      hasShadow: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      show: false,
      webPreferences: {
        preload: path.join(this.root, 'electron/preload-floating.cjs'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true,
      },
    });
    this.floating = win;
    this.floatingState = 'collapsed';
    this.register(win, 'floating');
    win.setAlwaysOnTop(true, 'floating');
    win.on('close', (event) => {
      if (this.isQuitting) return;
      event.preventDefault();
      win.hide();
    });
    win.webContents.on('did-finish-load', () => this.sendLayout());
    win.once('ready-to-show', () => {
      if (win.isDestroyed()) return;
      this.sendLayout();
      win.showInactive();
    });
    this.load(win, 'floating.html');
    return win;
  }

  setFloatingEnabled(enabled) {
    if (!enabled) {
      if (this.floating && !this.floating.isDestroyed()) {
        const position = this.collapsedPosition();
        this.floatingState = 'collapsed';
        this.floating.setBounds({
          x: position.x,
          y: position.y,
          width: COLLAPSED_SIZE,
          height: COLLAPSED_SIZE,
        });
        this.sendLayout();
        this.floating.hide();
      }
      return;
    }
    this.createFloating();
    const position = this.collapsedPosition();
    this.floatingState = 'collapsed';
    this.floating.setBounds({
      x: position.x,
      y: position.y,
      width: COLLAPSED_SIZE,
      height: COLLAPSED_SIZE,
    });
    this.sendLayout();
    if (this.floating.isMinimized()) this.floating.restore();
    this.floating.showInactive();
  }

  applyUiSettings(ui) {
    if (!ui) return;
    if (!ui.floatingBall) {
      this.setFloatingEnabled(false);
      return;
    }
    if (!this.floating || this.floating.isDestroyed()) {
      this.createFloating();
      return;
    }
    if (!this.floating.isVisible()) {
      this.sendLayout();
      this.floating.showInactive();
    }
    if (this.floatingState === 'expanded') this.layoutFloating();
    else {
      const position = this.collapsedPosition();
      this.floating.setBounds({
        x: position.x,
        y: position.y,
        width: COLLAPSED_SIZE,
        height: COLLAPSED_SIZE,
      });
      this.sendLayout();
    }
  }

  layoutFloating() {
    if (!this.floating || this.floating.isDestroyed()) return null;
    const ui = this.service.uiSettings();
    const position = this.collapsedPosition();
    const display = this.displayForPosition(position);
    const layout = computeExpandedLayout({
      position,
      width: ui.floatingWidth,
      outputHeight: ui.floatingOutputHeight,
      inputHeight: ui.floatingInputHeight,
      workArea: display.workArea,
    });
    this.floatingState = 'expanded';
    this.floatingLayout = layout;
    this.floating.setBounds(layout.bounds);
    this.sendLayout();
    return layout;
  }

  expandFloating() {
    const layout = this.layoutFloating();
    if (this.floating && !this.floating.isDestroyed()) {
      this.floating.show();
      this.floating.focus();
    }
    return layout;
  }

  collapseFloating() {
    if (!this.floating || this.floating.isDestroyed()) return null;
    const position = this.collapsedPosition();
    this.floatingState = 'collapsed';
    this.floatingLayout = null;
    this.floating.setBounds({
      x: position.x,
      y: position.y,
      width: COLLAPSED_SIZE,
      height: COLLAPSED_SIZE,
    });
    this.floating.showInactive();
    this.sendLayout();
    return { position };
  }

  sendLayout() {
    if (!this.floating || this.floating.isDestroyed()) return;
    this.floating.webContents.send('floating-layout', {
      collapsed: this.floatingState !== 'expanded',
      layout: this.floatingLayout,
      bounds: this.floating.getBounds(),
    });
  }

  dragFloating(position) {
    if (!this.floating || this.floating.isDestroyed() || this.floatingState !== 'collapsed')
      return null;
    const display = this.displayForPosition(position);
    const clamped = clampCollapsedPosition(position, display.workArea);
    this.floating.setBounds({
      x: clamped.x,
      y: clamped.y,
      width: COLLAPSED_SIZE,
      height: COLLAPSED_SIZE,
    });
    return clamped;
  }

  resetFloatingPosition() {
    const position = defaultFloatingPosition(this.primaryWorkArea());
    if (this.floating && !this.floating.isDestroyed()) {
      if (this.floatingState === 'expanded') this.layoutFloating();
      else
        this.floating.setBounds({
          x: position.x,
          y: position.y,
          width: COLLAPSED_SIZE,
          height: COLLAPSED_SIZE,
        });
    }
    return position;
  }

  prepareQuit() {
    this.isQuitting = true;
  }

  destroyAll() {
    this.isQuitting = true;
    for (const { win } of this.windows.values()) {
      if (!win.isDestroyed()) win.destroy();
    }
    this.windows.clear();
    this.main = null;
    this.floating = null;
  }
}
