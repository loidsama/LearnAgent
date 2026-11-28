import { ipcMain, dialog, shell, desktopCapturer, nativeImage, clipboard } from 'electron';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { parseFile } from '../core/documents.mjs';
import { canInvokeCommand, canUseChannel } from './ipc-policy.mjs';
import { cropRect, fitWithin, MIN_CROP_EDGE } from './image-transform.mjs';

const denied = { ok: false, error: '当前窗口无权执行此操作。' };

export function registerIpc({ windowManager, service, agent, store }) {
  const captures = { main: new Map(), floating: new Map() };
  // Cheap, stable identity for "this clipboard image was already offered or attached".
  const describeClipboard = (image, size) => {
    const preview = image.resize({ width: Math.min(320, size.width) }).toDataURL();
    return {
      preview,
      width: size.width,
      height: size.height,
      signature: createHash('sha1')
        .update(`${size.width}x${size.height}:${preview}`)
        .digest('hex')
        .slice(0, 12),
    };
  };

  const handle = (channel, fn) =>
    ipcMain.handle(channel, async (event, ...args) => {
      const role = windowManager.roleOf(event.sender);
      if (!role || event.senderFrame !== event.sender.mainFrame || !canUseChannel(role, channel))
        return denied;
      try {
        return { ok: true, value: await fn(role, ...args) };
      } catch (error) {
        const internal = /SQLITE|constraint|database|SQL|bindings|ENOENT|EACCES/i.test(
          error.message,
        );
        return {
          ok: false,
          error: internal
            ? '本地数据读写失败，请检查磁盘空间与文件权限后重试；请勿删除数据目录。'
            : error.message,
        };
      }
    });

  handle('command', async (role, action, args) => {
    if (!canInvokeCommand(role, action)) throw new Error('当前窗口无权执行此操作。');
    return service.command(action, args);
  });
  handle('send', (role, input) =>
    role === 'floating' || role === 'main' ? agent.start(input) : null,
  );
  handle('stop', (role, cid) =>
    role === 'floating' || role === 'main' ? agent.cancel(cid) : null,
  );
  handle('import', async (_role, scope) => {
    // Native picker is the only path entry; renderer cannot read arbitrary files.
    if (scope.projectId) store.project(scope.projectId);
    else store.conversation(scope.conversationId);
    const picked = await dialog.showOpenDialog(windowManager.main, {
      title: '添加学习资料',
      properties: ['openFile', 'multiSelections'],
      filters: [
        {
          name: '支持的资料',
          extensions: ['txt', 'md', 'csv', 'json', 'pdf', 'png', 'jpg', 'jpeg', 'webp'],
        },
      ],
    });
    const added = [],
      errors = [];
    for (const file of picked.filePaths) {
      try {
        const parsed = await parseFile(file);
        if (
          parsed.mime.startsWith('image/') &&
          nativeImage.createFromBuffer(Buffer.from(parsed.data)).isEmpty()
        )
          throw new Error('图片无法解码，请重新导出为 PNG 或 JPEG。');
        added.push(service.addDocument(scope, parsed));
      } catch (error) {
        errors.push(`${path.basename(file)}：${error.message}`);
      }
    }
    return { added, errors };
  });
  handle('screens', async (role) => {
    const captured = (captures[role] = new Map());
    const sources = await desktopCapturer.getSources({
      types: ['screen', 'window'],
      thumbnailSize: { width: 1920, height: 1080 },
      fetchWindowIcons: false,
    });
    if (captures[role] !== captured) return [];
    return sources
      .filter((source) => !source.thumbnail.isEmpty())
      .map((source) => {
        captured.set(source.id, {
          data: source.thumbnail.toPNG(),
          name: source.name,
          at: Date.now(),
        });
        return {
          id: source.id,
          name: source.name,
          preview: source.thumbnail.resize({ width: 480 }).toDataURL(),
        };
      });
  });
  handle('screenPreview', (role, { sourceId }) => {
    const screen = captures[role].get(sourceId);
    if (!screen || Date.now() - screen.at > 300000) throw new Error('屏幕预览已过期，请重新截取。');
    const image = nativeImage.createFromBuffer(Buffer.from(screen.data));
    if (image.isEmpty()) throw new Error('屏幕截图无法解码，请重新截取。');
    const size = image.getSize();
    // The crop preview keeps enough pixels for precise framing without moving the full image.
    const scaled = fitWithin(size, 1400);
    return {
      id: sourceId,
      name: screen.name,
      width: size.width,
      height: size.height,
      preview: (scaled ? image.resize(scaled) : image).toDataURL(),
    };
  });
  handle('attachScreen', (role, { sourceId, conversationId, crop }) => {
    const captured = captures[role];
    const screen = captured.get(sourceId);
    if (!screen || Date.now() - screen.at > 300000) throw new Error('屏幕预览已过期，请重新截取。');
    const image = nativeImage.createFromBuffer(Buffer.from(screen.data));
    if (image.isEmpty()) throw new Error('屏幕截图无法解码，请重新截取。');
    const size = image.getSize();
    const rect = cropRect(crop, size);
    const cropped = crop ? image.crop(rect) : image;
    if (cropped.isEmpty()) throw new Error('裁切失败，请重新框选后再试。');
    const docId = service.addDocument(
      { conversationId },
      {
        name: `屏幕截图 ${new Date().toLocaleString('zh-CN')}.png`,
        mime: 'image/png',
        data: cropped.toPNG(),
        chunks: [],
      },
    );
    captured.clear();
    return docId;
  });
  handle('clipboardImage', () => {
    // Cheap format probe first: repeatedly decoding a full bitmap would be wasteful.
    // An empty format list is still probed, because some capture tools only expose a bitmap.
    const formats = clipboard.availableFormats();
    if (formats.length && !formats.some((format) => format.startsWith('image/'))) return null;
    const image = clipboard.readImage();
    if (image.isEmpty()) return null;
    const size = image.getSize();
    if (size.width < MIN_CROP_EDGE || size.height < MIN_CROP_EDGE) return null;
    return describeClipboard(image, size);
  });
  handle('attachClipboard', (_role, { conversationId }) => {
    store.conversation(conversationId);
    const image = clipboard.readImage();
    if (image.isEmpty()) throw new Error('剪贴板中没有可用的图片，请重新复制后重试。');
    const size = image.getSize();
    if (size.width < MIN_CROP_EDGE || size.height < MIN_CROP_EDGE)
      throw new Error('剪贴板中的图片尺寸过小，无法作为参考图。');
    const { signature } = describeClipboard(image, size);
    const scaled = fitWithin(size);
    const data = (scaled ? image.resize(scaled) : image).toPNG();
    const id = service.addDocument(
      { conversationId },
      {
        name: `剪贴板图片 ${new Date().toLocaleString('zh-CN')}.png`,
        mime: 'image/png',
        data,
        chunks: [],
      },
    );
    return { id, signature };
  });
  handle('contextDebug', (_role, { conversationId, messageId }) => {
    store.conversation(conversationId);
    const latest = agent.debug(conversationId);
    return {
      policy: store.messageContext(conversationId, messageId),
      live: latest?.messageId === messageId ? latest : null,
    };
  });
  handle('dismissScreens', (role) => {
    captures[role] = new Map();
  });
  handle('external', async (_role, url) => {
    const target = new URL(url);
    if (!['https:', 'http:'].includes(target.protocol)) throw new Error('只允许打开网页链接。');
    await shell.openExternal(target.toString());
  });
  handle('floating:expand', () => windowManager.expandFloating());
  handle('floating:collapse', () => windowManager.collapseFloating());
  handle('floating:drag', (_role, position) => windowManager.dragFloating(position));
  handle('floating:reset-position', () => {
    const position = windowManager.resetFloatingPosition();
    return service.saveUiSettings({ floatingX: position.x, floatingY: position.y });
  });
}
