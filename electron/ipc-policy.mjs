import { studyCommands } from '../core/study.mjs';
export const MAIN_COMMANDS = new Set([
  ...studyCommands,
  'snapshot',
  'uiSettings',
  'floatingPosition',
  'detail',
  'createProject',
  'editProject',
  'deleteProject',
  'createConversation',
  'renameConversation',
  'conversationMemory',
  'deleteConversation',
  'settings',
  'saveProvider',
  'testProvider',
  'deleteProvider',
  'memories',
  'saveMemory',
  'deleteMemory',
  'document',
  'documentOutline',
  'documentPreview',
  'projectMaterials',
  'deleteProjectDocument',
  'deleteDocument',
  'archiveDocument',
]);

export const FLOATING_COMMANDS = new Set([
  'snapshot',
  'detail',
  'createConversation',
  'floatingPosition',
]);

const MAIN_CHANNELS = new Set([
  'command',
  'send',
  'stop',
  'import',
  'screens',
  'screenPreview',
  'attachScreen',
  'clipboardImage',
  'attachClipboard',
  'contextDebug',
  'dismissScreens',
  'external',
  'floating:reset-position',
]);

const FLOATING_CHANNELS = new Set([
  'command',
  'send',
  'stop',
  'external',
  'screens',
  'screenPreview',
  'attachScreen',
  'clipboardImage',
  'attachClipboard',
  'dismissScreens',
  'floating:expand',
  'floating:collapse',
  'floating:drag',
]);

export function canUseChannel(role, channel) {
  if (role === 'main') return MAIN_CHANNELS.has(channel);
  if (role === 'floating') return FLOATING_CHANNELS.has(channel);
  return false;
}

export function canInvokeCommand(role, action) {
  if (role === 'main') return MAIN_COMMANDS.has(action);
  if (role === 'floating') return FLOATING_COMMANDS.has(action);
  return false;
}
