import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Store } from '../core/store.mjs';
import { ApplicationService } from '../core/service.mjs';

const vault = {
  encrypt: async (value) => `encrypted:${value}`,
  decrypt: async (value) => value.slice(10),
};
const make = (file = ':memory:') => {
  const store = new Store(file);
  return { store, service: new ApplicationService(store, vault, {}) };
};

test('界面设置提供稳定默认值并出现在快照中', (t) => {
  const { store, service } = make();
  t.after(() => store.close());
  assert.deepEqual(service.uiSettings(), {
    floatingBall: true,
    floatingWidth: 420,
    floatingOutputHeight: 280,
    floatingInputHeight: 180,
    floatingX: null,
    floatingY: null,
  });
  assert.deepEqual(service.snapshot().ui, {
    floatingBall: true,
    floatingWidth: 420,
    floatingOutputHeight: 280,
    floatingInputHeight: 180,
  });
});

test('界面尺寸被限制在可用范围内，位置支持清零', (t) => {
  const { store, service } = make();
  t.after(() => store.close());
  assert.equal(service.saveUiSettings({ floatingWidth: 100 }).floatingWidth, 320);
  assert.equal(service.saveUiSettings({ floatingWidth: 2000 }).floatingWidth, 720);
  assert.equal(service.saveUiSettings({ floatingOutputHeight: 100 }).floatingOutputHeight, 160);
  assert.equal(service.saveUiSettings({ floatingOutputHeight: 2000 }).floatingOutputHeight, 640);
  assert.equal(service.saveUiSettings({ floatingInputHeight: 100 }).floatingInputHeight, 140);
  assert.equal(service.saveUiSettings({ floatingInputHeight: 1000 }).floatingInputHeight, 400);
  assert.deepEqual(service.saveUiSettings({ floatingX: 12.4, floatingY: 30.6 }), {
    floatingBall: true,
    floatingWidth: 720,
    floatingOutputHeight: 640,
    floatingInputHeight: 400,
    floatingX: 12,
    floatingY: 31,
  });
  const reset = service.saveUiSettings({ floatingX: null, floatingY: null });
  assert.equal(reset.floatingX, null);
  assert.equal(reset.floatingY, null);
});

test('旧的单一 floatingHeight 会折算为输出与输入高度', (t) => {
  const { store, service } = make();
  t.after(() => store.close());
  store.setSetting('floatingHeight', 560);
  const ui = service.uiSettings();
  assert.equal(ui.floatingOutputHeight, 560 - 72 - 180);
  assert.equal(ui.floatingInputHeight, 180);
});

test('界面设置使用 onChange 通知刷新且不取消生成', (t) => {
  const { store, service } = make();
  t.after(() => store.close());
  let changes = 0,
    invalidations = 0;
  service.onChange = () => changes++;
  service.onInvalidate = () => invalidations++;
  service.saveUiSettings({ floatingBall: false, floatingWidth: 480 });
  assert.equal(changes, 1);
  assert.equal(invalidations, 0);
});

test('界面设置重启后保留，非法输入被拒绝', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'yanstudy-ui-'));
  const file = path.join(dir, 'settings.sqlite');
  let second;
  t.after(async () => {
    try {
      second?.store.close();
    } catch {}
    await rm(dir, { recursive: true, force: true });
  });
  const first = make(file);
  first.service.saveUiSettings({
    floatingBall: false,
    floatingWidth: 520,
    floatingOutputHeight: 360,
    floatingInputHeight: 220,
    floatingX: 100,
    floatingY: 200,
  });
  first.store.close();

  second = make(file);
  assert.deepEqual(second.service.uiSettings(), {
    floatingBall: false,
    floatingWidth: 520,
    floatingOutputHeight: 360,
    floatingInputHeight: 220,
    floatingX: 100,
    floatingY: 200,
  });
  assert.throws(() => second.service.saveUiSettings({ floatingBall: 'yes' }), /开关无效/);
  assert.throws(() => second.service.saveUiSettings({ floatingWidth: 'wide' }), /尺寸无效/);
  assert.throws(() => second.service.saveUiSettings({ floatingOutputHeight: 'tall' }), /尺寸无效/);
  assert.throws(() => second.service.saveUiSettings({ floatingX: 'left' }), /位置无效/);
});
