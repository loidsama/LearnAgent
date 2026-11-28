const { contextBridge, ipcRenderer } = require('electron');
const call = async (channel, ...args) => {
  const result = await ipcRenderer.invoke(channel, ...args);
  if (!result.ok) throw new Error(result.error);
  return result.value;
};
const subscribe = (channel, listener) => {
  const handler = (_event, payload) => listener(payload);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
};
contextBridge.exposeInMainWorld('yanstudy', {
  command: (action, args) => call('command', action, args),
  send: (input) => call('send', input),
  stop: (id) => call('stop', id),
  import: (scope) => call('import', scope),
  screens: () => call('screens'),
  screenPreview: (input) => call('screenPreview', input),
  attachScreen: (input) => call('attachScreen', input),
  clipboardImage: () => call('clipboardImage'),
  attachClipboard: (input) => call('attachClipboard', input),
  contextDebug: (input) => call('contextDebug', input),
  dismissScreens: () => call('dismissScreens'),
  external: (url) => call('external', url),
  resetFloatingPosition: () => call('floating:reset-position'),
  onEvent: (listener) => subscribe('agent-event', listener),
  onDataChanged: (listener) => subscribe('data-changed', listener),
});
