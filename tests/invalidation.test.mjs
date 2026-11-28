import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture, config, until, doc } from './helpers.mjs';
import { Agent } from '../core/agent.mjs';

async function running(t, prepare = () => {}) {
  let entered = 0;
  const f = fixture(':memory:', {
    async stream(_c, _s, _m, _t, signal, emit) {
      entered++;
      emit('部分回答');
      await new Promise((_, reject) =>
        signal.addEventListener('abort', () => reject(new Error('abort')), { once: true }),
      );
    },
  });
  f.providerId = await f.service.saveProvider(config);
  const attachments = prepare(f) || {};
  const agent = new Agent(f.service, () => {});
  t.after(async () => {
    agent.cancelAll();
    await until(() => !agent.runs.size);
    f.store.close();
  });
  for (const cid of [f.c1, f.c2, f.c3, f.ordinary])
    agent.start({ conversationId: cid, content: '继续解释', attachments: attachments[cid] || [] });
  await until(() => entered === 4);
  return { ...f, agent };
}

test('项目记忆更新只停止本项目启用记忆的会话', async (t) => {
  const f = await running(t, (f) => {
    f.service.command('conversationMemory', { id: f.c2, projectMemory: false });
  });
  f.service.saveMemory({ projectId: f.p1, topic: '进度', content: '第三章' });
  await until(() => !f.agent.runs.has(f.c1));
  assert.deepEqual([...f.agent.runs.keys()], [f.c2, f.c3, f.ordinary]);
  assert.equal(f.store.messages(f.c1)[1].status, 'stopped');
  assert.equal(f.store.messages(f.c1)[1].context.errorCode, 'access_changed');
  assert.equal(f.agent.debug(f.c1), null);
});

test('个人记忆删除与开关只停止允许使用个人记忆的会话', async (t) => {
  let mid;
  const f = await running(t, (f) => {
    f.service.command('settings', { personalMemory: true });
    f.service.command('conversationMemory', { id: f.ordinary, personalMemory: true });
    mid = f.service.saveMemory({ topic: '偏好', content: '简短' });
  });
  f.service.command('deleteMemory', { id: mid });
  await until(() => !f.agent.runs.has(f.ordinary));
  f.service.command('settings', { personalMemory: false });
  assert.deepEqual([...f.agent.runs.keys()], [f.c1, f.c2, f.c3]);
});

test('删除资料只停止实际使用该资料的会话', async (t) => {
  let did;
  const f = await running(t, (f) => {
    did = f.service.addDocument({ projectId: f.p1 }, doc('讲义.txt', '极限定义'));
    return { [f.c1]: [did] };
  });
  f.service.command('deleteDocument', { conversationId: f.c1, id: did });
  await until(() => !f.agent.runs.has(f.c1));
  assert.deepEqual([...f.agent.runs.keys()], [f.c2, f.c3, f.ordinary]);
});

test('编辑未使用的模型不停止生成；编辑正在使用的模型会停止', async (t) => {
  const f = await running(t);
  const unused = await f.service.saveProvider({ ...config, name: '备用' });
  await f.service.saveProvider({ ...config, id: unused, name: '备用修改' });
  assert.equal(f.agent.runs.size, 4);
  await f.service.saveProvider({ ...config, id: f.providerId, name: '当前修改' });
  await until(() => !f.agent.runs.size);
});

test('删除项目不停止其他项目和普通对话', async (t) => {
  const f = await running(t);
  f.service.command('deleteProject', { id: f.p1 });
  await until(() => !f.agent.runs.has(f.c1) && !f.agent.runs.has(f.c2));
  assert.deepEqual([...f.agent.runs.keys()], [f.c3, f.ordinary]);
  assert.equal(f.store.get('SELECT count(*) AS n FROM messages WHERE conversationId=?', f.c1).n, 0);
  assert.equal(f.agent.debug(f.c1), null);
});

test('生成途中记忆到期，阻止工具续轮携带旧提示并保留回答', async (t) => {
  t.mock.timers.enable({ apis: ['Date'] });
  let requests = 0;
  const f = fixture(':memory:', {
    async stream(_c, _s, messages, _t, _signal, emit) {
      requests++;
      assert.match(messages[0].content, /只保留一个例子/);
      emit('已经收到');
      t.mock.timers.setTime(Date.now() + 120_000);
      return {
        content: '',
        calls: [{ id: 'c', function: { name: 'search_materials', arguments: '{"query":"示例"}' } }],
      };
    },
  });
  t.after(() => f.store.close());
  await f.service.saveProvider({ ...config, tools: true });
  f.service.saveMemory({
    projectId: f.p1,
    topic: '示例偏好',
    content: '只保留一个例子',
    expires: new Date(Date.now() + 60_000).toISOString(),
  });
  const agent = new Agent(f.service, () => {});
  agent.start({ conversationId: f.c1, content: '示例偏好' });
  await until(() => !agent.runs.size);
  const answer = f.store.messages(f.c1).at(-1);
  assert.equal(requests, 1);
  assert.equal(answer.content, '已经收到');
  assert.equal(answer.context.errorCode, 'access_changed');
  assert.match(answer.context.error, /已过期/);
  assert.equal(agent.debug(f.c1), null);
});
