import test from 'node:test';
import assert from 'node:assert/strict';
import { canInvokeCommand, canUseChannel } from '../electron/ipc-policy.mjs';

test('主窗口拥有完整命令与系统能力', () => {
  for (const action of [
    'snapshot',
    'uiSettings',
    'saveProvider',
    'deleteProject',
    'deleteDocument',
  ])
    assert.equal(canInvokeCommand('main', action), true);
  for (const channel of ['import', 'screens', 'attachScreen', 'send', 'stop'])
    assert.equal(canUseChannel('main', channel), true);
  for (const channel of ['screenPreview', 'clipboardImage', 'attachClipboard'])
    assert.equal(canUseChannel('main', channel), true);
  assert.equal(canUseChannel('main', 'contextDebug'), true);
  assert.equal(canUseChannel('floating', 'contextDebug'), false);
});

test('悬浮球只允许聊天相关命令', () => {
  for (const action of ['snapshot', 'detail', 'createConversation', 'floatingPosition'])
    assert.equal(canInvokeCommand('floating', action), true);
  for (const action of [
    'uiSettings',
    'saveProvider',
    'deleteProject',
    'deleteDocument',
    'saveMemory',
  ])
    assert.equal(canInvokeCommand('floating', action), false);
});

test('悬浮球可以使用一次性屏幕快照，但不能导入本地文件', () => {
  assert.equal(canUseChannel('floating', 'import'), false);
  for (const channel of [
    'screens',
    'attachScreen',
    'screenPreview',
    'clipboardImage',
    'attachClipboard',
    'dismissScreens',
  ])
    assert.equal(canUseChannel('floating', channel), true);
  for (const channel of ['floating:expand', 'floating:collapse', 'floating:drag'])
    assert.equal(canUseChannel('floating', channel), true);
});

test('未知角色和未知动作一律拒绝', () => {
  assert.equal(canInvokeCommand('unknown', 'snapshot'), false);
  assert.equal(canUseChannel('unknown', 'command'), false);
  assert.equal(canInvokeCommand('main', 'rm -rf'), false);
  assert.equal(canUseChannel('floating', 'unknown'), false);
});
