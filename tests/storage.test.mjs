import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Store } from '../core/store.mjs';
import { Agent } from '../core/agent.mjs';
import { fixture, message, until } from './helpers.mjs';

test('v5 升级保留历史、恢复中断，并把同一提交标识跨重启去重', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'yanstudy-schema-'));
  let upgraded;
  t.after(() => {
    upgraded?.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const path = join(dir, 'yanstudy.sqlite');
  const { store, c1, service } = fixture(path);
  const prior = message(store, c1, '旧用户消息');
  const interrupted = message(store, c1, '旧的部分回答', 'assistant');
  store.run(
    "UPDATE messages SET status='streaming',context=? WHERE id=?",
    JSON.stringify({ sources: [{ name: '资料.txt' }] }),
    interrupted,
  );
  store.db.exec(
    'DROP INDEX messages_request; ALTER TABLE messages DROP COLUMN requestId; PRAGMA user_version=5;',
  );
  store.close();
  upgraded = new Store(path);
  assert.equal(upgraded.get('PRAGMA user_version').user_version, 6);
  assert.equal(upgraded.get('PRAGMA integrity_check').integrity_check, 'ok');
  assert.deepEqual(upgraded.all('PRAGMA foreign_key_check'), []);
  const history = upgraded.messages(c1);
  assert.equal(history[0].id, prior);
  assert.equal(history[1].content, '旧的部分回答');
  assert.equal(history[1].status, 'interrupted');
  assert.equal(history[1].context.errorCode, 'interrupted');
  assert.equal(history[1].context.sources[0].name, '资料.txt');

  service.store = upgraded;
  const agent = new Agent(service, () => {});
  const input = { conversationId: c1, requestId: 'resubmission', content: '新问题' };
  const sent = agent.start(input);
  await until(() => !agent.runs.size);
  const reopened = new Store(path);
  try {
    service.store = reopened;
    const restarted = new Agent(service, () => {});
    assert.deepEqual(restarted.start(input), { ...sent, duplicate: true });
    assert.equal(reopened.messages(c1).length, 4);
  } finally {
    reopened.close();
  }
});

test('旧库外键检查失败时整笔升级回滚，旧数据仍可检查和修复', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'yanstudy-migration-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'yanstudy.sqlite');
  const { store, c1 } = fixture(path);
  const mid = message(store, c1, '需要保留的原文');
  store.db.exec(`
    PRAGMA foreign_keys=OFF;
    DROP INDEX messages_request;
    ALTER TABLE messages DROP COLUMN requestId;
    UPDATE messages SET conversationId='legacy-missing';
    PRAGMA user_version=5;
  `);
  store.close();
  assert.throws(() => new Store(path), /数据库升级失败/);
  const raw = new DatabaseSync(path, { readOnly: true });
  try {
    assert.equal(raw.prepare('PRAGMA user_version').get().user_version, 5);
    assert.equal(
      raw
        .prepare('PRAGMA table_info(messages)')
        .all()
        .some((c) => c.name === 'requestId'),
      false,
    );
    const original = raw.prepare('SELECT content FROM messages WHERE id=?').get(mid);
    assert.equal(original.content, '需要保留的原文');
  } finally {
    raw.close();
  }
});

test('组内任一设置失败时原有配置保留', (t) => {
  const { store, service } = fixture();
  t.after(() => store.close());
  const saved = service.snapshot().settings;
  assert.throws(
    () =>
      service.command('settings', {
        activeProvider: 'missing',
        personalMemory: true,
        recall: { memory: { fallbackLimit: 1 } },
      }),
    /模型服务/,
  );
  assert.deepEqual(service.snapshot().settings, saved);
  const ui = service.uiSettings();
  assert.throws(
    () => service.saveUiSettings({ floatingBall: false, floatingWidth: 'invalid' }),
    /悬浮球尺寸/,
  );
  assert.deepEqual(service.uiSettings(), ui);
});
