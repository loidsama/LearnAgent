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
  external: (url) => call('external', url),
  screens: () => call('screens'),
  screenPreview: (input) => call('screenPreview', input),
  attachScreen: (input) => call('attachScreen', input),
  clipboardImage: () => call('clipboardImage'),
  attachClipboard: (input) => call('attachClipboard', input),
  dismissScreens: () => call('dismissScreens'),
  expand: () => call('floating:expand'),
  collapse: () => call('floating:collapse'),
  drag: (position) => call('floating:drag', position),
  onAgentEvent: (listener) => subscribe('agent-event', listener),
  onDataChanged: (listener) => subscribe('data-changed', listener),
  onLayout: (listener) => subscribe('floating-layout', listener),
});
