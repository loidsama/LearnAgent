import { Menu, Tray, nativeImage } from 'electron';

function trayImage() {
  const size = 32;
  const buffer = Buffer.alloc(size * size * 4);
  const center = (size - 1) / 2;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const offset = (y * size + x) * 4;
      const dx = x - center;
      const dy = y - center;
      const inside = dx * dx + dy * dy <= 14.5 * 14.5;
      if (!inside) continue;
      buffer[offset] = 50;
      buffer[offset + 1] = 108;
      buffer[offset + 2] = 84;
      buffer[offset + 3] = 255;
      const book =
        (Math.abs(dx) < 1.2 && Math.abs(dy) < 7) ||
        (Math.abs(dy) < 1.1 && Math.abs(dx) < 7) ||
        (Math.abs(dy) < 1 && Math.abs(dx) > 4 && Math.abs(dx) < 8);
      if (book) {
        buffer[offset] = 245;
        buffer[offset + 1] = 249;
        buffer[offset + 2] = 243;
      }
    }
  }
  return nativeImage.createFromBitmap(buffer, { width: size, height: size });
}

export function createTray({ windowManager, service, quit }) {
  const tray = new Tray(trayImage());
  tray.setToolTip('研伴');
  let menu;

  const refresh = () => {
    const ui = service.uiSettings();
    menu = Menu.buildFromTemplate([
      { label: '打开主窗口', click: () => windowManager.showMain() },
      {
        label: '显示悬浮球',
        type: 'checkbox',
        checked: ui.floatingBall,
        click: () => service.saveUiSettings({ floatingBall: !service.uiSettings().floatingBall }),
      },
      { type: 'separator' },
      { label: '退出研伴', click: () => quit() },
    ]);
    tray.setContextMenu(menu);
    return menu;
  };

  refresh();
  tray.on('click', () => windowManager.showMain());
  tray.on('double-click', () => windowManager.showMain());

  return {
    tray,
    refresh,
    getMenu: () => menu,
    destroy: () => tray.destroy(),
  };
}
