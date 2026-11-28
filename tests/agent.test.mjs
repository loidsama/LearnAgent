import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture, config, until, doc } from './helpers.mjs';
import { Agent } from '../core/agent.mjs';

test('工具新检索的片段同步写入来源，重复来源不重复展示', async () => {
  let count = 0;
  const events = [];
  const f = fixture(':memory:', {
    async stream(_c, _s, _m, _t, _signal, emit) {
      if (!count++)
        return {
          content: '',
          calls: [
            {
              id: 'source',
              type: 'function',
              function: { name: 'search_materials', arguments: '{"query":"特殊定理"}' },
            },
          ],
        };
      emit('回答');
      return { content: '回答', calls: [] };
    },
  });
  await f.service.saveProvider({ ...config, tools: true });
  const did = f.service.addDocument(
    { projectId: f.p1 },
    {
      ...doc('讲义.txt', ''),
      chunks: Array.from({ length: 6 }, (_, i) => ({
        location: `段 ${i + 1}`,
        text: (i === 5 ? '特殊定理' : '基础概念') + '推导'.repeat(280),
      })),
    },
  );
  const agent = new Agent(f.service, (e) => events.push(structuredClone(e)));
  agent.start({ conversationId: f.c1, content: '基础概念', attachments: [did] });
  await until(() => !agent.runs.size);
  const initial = events.find((e) => e.context)?.context.sources;
  assert.ok(!initial.some((s) => s.location === '段 6'));
  const updated = events.find((e) => e.type === 'context').context.sources;
  assert.ok(updated.some((s) => s.location === '段 6'));
  assert.equal(new Set(updated.map((s) => s.documentId + s.location)).size, updated.length);
  assert.deepEqual(f.store.messages(f.c1)[1].context.sources, updated);
  assert.equal(f.store.messages(f.c1)[1].status, 'complete');
  f.store.close();
});

test('召回结果在首个状态事件中早于模型输出下发，并随消息持久化', async () => {
  const order = [];
  const events = [];
  const provider = {
    async stream(_c, _s, _m, _t, _signal, emit) {
      order.push('stream');
      emit('回答');
      return { content: '回答', calls: [] };
    },
  };
  const f = fixture(':memory:', provider);
  await f.service.saveProvider(config);
  f.service.saveMemory({ projectId: f.p1, topic: '目标院校', content: '数学专业' });
  const agent = new Agent(f.service, (event) => {
    order.push(event.type);
    events.push(structuredClone(event));
  });
  agent.start({ conversationId: f.c1, content: '目标院校怎么选' });
  await until(() => !agent.runs.size);
  assert.equal(order[0], 'status');
  const status = events.find((event) => event.type === 'status');
  assert.equal(status.context.memories.length, 1);
  assert.equal(status.context.memories[0].topic, '目标院校');
  assert.equal(status.recall[0].topic, '目标院校');
  assert.match(status.text, /已召回 1 条记忆/);
  assert.deepEqual(f.store.messages(f.c1)[1].context.memories, status.context.memories);
  assert.equal(f.store.messages(f.c1)[1].status, 'complete');
  f.store.close();
});
test('上下文调试快照保留最新请求且不包含图片数据', async () => {
  const f = fixture(':memory:', {
    async stream(_c, _s, _m, _t, _signal, emit) {
      emit('回答');
      return { content: '回答', calls: [] };
    },
  });
  await f.service.saveProvider(config);
  const agent = new Agent(f.service, () => {});
  agent.start({ conversationId: f.c1, content: '目标是什么' });
  await until(() => !agent.runs.size);
  const snapshot = agent.debug(f.c1);
  assert.equal(snapshot.messages[0].role, 'system');
  assert.equal(snapshot.messages.at(-1).content, '目标是什么');
  assert.equal(snapshot.messageId, f.store.messages(f.c1)[1].id);
  assert.equal(snapshot.policy.recallDebug.memory.candidates.length, 0);

  agent.rememberContext(
    f.c1,
    { id: 'manual', context: { documents: [] } },
    [
      {
        role: 'user',
        content: [
          { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } },
          { type: 'text', text: '看图' },
        ],
      },
    ],
    {},
    config,
  );
  const withImage = agent.debug(f.c1);
  assert.match(JSON.stringify(withImage), /图片已省略/);
  assert.equal(JSON.stringify(withImage).includes('base64,AAAA'), false);
  f.store.close();
});
test('普通对话直达模型、持久化回复；重新生成保留旧版本', async () => {
  const requests = [];
  const provider = {
    async stream(_c, _s, messages, _t, _signal, emit) {
      requests.push(messages);
      emit('回答');
      return { content: '回答', calls: [] };
    },
  };
  const f = fixture(':memory:', provider);
  await f.service.saveProvider(config);
  const agent = new Agent(f.service, () => {});
  agent.start({ conversationId: f.c1, content: '问题' });
  await until(() => !agent.runs.size);
  assert.equal(requests.length, 1);
  assert.equal(f.store.messages(f.c1)[1].content, '回答');
  agent.start({ conversationId: f.c1, regenerate: true });
  await until(() => !agent.runs.size);
  assert.equal(f.store.messages(f.c1)[1].status, 'superseded');
  assert.equal(f.store.messages(f.c1).length, 3);
  assert.equal(requests[1].filter((x) => x.role === 'user').length, 1);
  f.store.close();
});
test('无配置或服务失败仍保存用户消息', async () => {
  const f = fixture();
  const agent = new Agent(f.service, () => {});
  agent.start({ conversationId: f.c1, content: '不能丢失的问题' });
  await until(() => !agent.runs.size);
  assert.equal(f.store.messages(f.c1)[0].content, '不能丢失的问题');
  assert.equal(f.store.messages(f.c1)[1].status, 'error');
  f.store.close();
});
test('取消和权限变更会终止正在运行的模型，保留部分回答', async () => {
  const provider = {
    async stream(_c, _s, _m, _t, signal, emit) {
      emit('已收到的半句');
      await new Promise((_, reject) =>
        signal.addEventListener('abort', () => reject(new Error('abort')), { once: true }),
      );
    },
  };
  const f = fixture(':memory:', provider);
  await f.service.saveProvider(config);
  const agent = new Agent(f.service, () => {});
  agent.start({ conversationId: f.c1, content: 'hi' });
  await until(() => f.store.messages(f.c1)[1].content.length > 0);
  f.service.command('conversationMemory', { id: f.c1, projectMemory: false });
  await until(() => !agent.runs.size);
  assert.equal(f.store.messages(f.c1)[1].status, 'stopped');
  assert.equal(f.store.messages(f.c1)[1].content, '已收到的半句');
  f.store.close();
});
test('工具只能检索当前授权资料；恶意参数无法选择另一个项目', async () => {
  let count = 0,
    received;
  const provider = {
    async stream(_c, _s, messages, _t, _signal, emit) {
      count++;
      if (count === 1)
        return {
          content: '',
          calls: [
            {
              id: 't',
              type: 'function',
              function: {
                name: 'search_materials',
                arguments: JSON.stringify({ query: '秘密', projectId: 'other' }),
              },
            },
          ],
        };
      received = messages;
      emit('完成');
      return { content: '完成', calls: [] };
    },
  };
  const f = fixture(':memory:', provider);
  await f.service.saveProvider({ ...config, tools: true });
  const did = f.service.addDocument({ projectId: f.p1 }, doc('a.txt', '本项目秘密'));
  f.service.addDocument({ projectId: f.p2 }, doc('b.txt', '别的项目绝密'));
  const agent = new Agent(f.service, () => {});
  agent.start({ conversationId: f.c1, content: '秘密', attachments: [did] });
  await until(() => !agent.runs.size);
  assert.match(received.at(-1).content, /工具参数无效/);
  assert.match(JSON.stringify(received), /本项目秘密/);
  assert.doesNotMatch(JSON.stringify(received), /别的项目绝密/);
  f.store.close();
});
test('模型提出记忆草稿不能直接写入持久记忆', async () => {
  let count = 0;
  const events = [];
  const provider = {
    async stream(_c, _s, _m, _t, _signal, emit) {
      if (!count++)
        return {
          content: '',
          calls: [
            {
              id: 'm',
              type: 'function',
              function: { name: 'propose_memory', arguments: '{"topic":"偏好","content":"简短"}' },
            },
          ],
        };
      emit('请确认');
      return { content: '请确认', calls: [] };
    },
  };
  const f = fixture(':memory:', provider);
  await f.service.saveProvider({ ...config, tools: true });
  const agent = new Agent(f.service, (e) => events.push(e));
  agent.start({ conversationId: f.c1, content: '请记住偏好' });
  await until(() => !agent.runs.size);
  assert.equal(f.store.all('SELECT * FROM memories').length, 0);
  assert.ok(events.find((e) => e.type === 'proposal'));
  assert.equal(f.store.messages(f.c1)[1].context.proposals.length, 1);
  f.store.close();
});
test('模型重复工具调用被终止，而非无限循环', async () => {
  const provider = {
    async stream() {
      return {
        content: '',
        calls: [
          {
            id: 't',
            type: 'function',
            function: { name: 'search_materials', arguments: '{"query":"x"}' },
          },
        ],
      };
    },
  };
  const f = fixture(':memory:', provider);
  await f.service.saveProvider({ ...config, tools: true });
  const agent = new Agent(f.service, () => {});
  agent.start({ conversationId: f.c1, content: 'hi' });
  await until(() => !agent.runs.size);
  assert.match(f.store.messages(f.c1)[1].context.error, /重复/);
  f.store.close();
});
test('遗忘请求只能提出当前作用域记忆的删除建议', async () => {
  let calls = 0;
  const events = [];
  const provider = {
    async stream(_c, _s, _m, _t, _signal, emit) {
      if (!calls++)
        return {
          content: '',
          calls: [
            {
              id: 'forget',
              type: 'function',
              function: { name: 'propose_forget_memory', arguments: '{"topic":"目标"}' },
            },
          ],
        };
      emit('请确认删除');
      return { content: '请确认删除', calls: [] };
    },
  };
  const f = fixture(':memory:', provider);
  await f.service.saveProvider({ ...config, tools: true });
  const mine = f.service.saveMemory({ projectId: f.p1, topic: '目标', content: 'A' });
  f.service.saveMemory({ projectId: f.p2, topic: '目标', content: 'B' });
  f.service.saveMemory({ topic: '目标', content: 'C' });
  const agent = new Agent(f.service, (e) => events.push(e));
  agent.start({ conversationId: f.c1, content: '不再记住目标' });
  await until(() => !agent.runs.size);
  const proposals = events.filter((e) => e.type === 'proposal');
  assert.equal(proposals.length, 1);
  assert.equal(proposals[0].proposal.memoryId, mine);
  assert.equal(proposals[0].proposal.action, 'forget');
  assert.equal(f.store.all('SELECT * FROM memories').length, 3);
  f.store.close();
});
test('模型切换使用新配置，不重复共享另一项目上下文', async () => {
  const seen = [];
  const provider = {
    async stream(c, _s, messages, _t, _signal, emit) {
      seen.push([c.model, JSON.stringify(messages)]);
      emit('ok');
      return { content: 'ok', calls: [] };
    },
  };
  const f = fixture(':memory:', provider);
  await f.service.saveProvider(config);
  const second = await f.service.saveProvider({ ...config, name: 'second', model: 'other-model' });
  const agent = new Agent(f.service, () => {});
  agent.start({ conversationId: f.c1, content: '项目一独有消息' });
  await until(() => !agent.runs.size);
  f.service.command('settings', { activeProvider: second });
  agent.start({ conversationId: f.c3, content: '项目二消息' });
  await until(() => !agent.runs.size);
  assert.equal(seen[1][0], 'other-model');
  assert.doesNotMatch(seen[1][1], /项目一独有消息/);
  f.store.close();
});

const searchCall = (index, args) => ({
  id: `search-${index}`,
  type: 'function',
  function: { name: 'search_materials', arguments: args },
});

test('四轮工具后仍允许最终回答，拒绝执行第五轮不同参数的工具', async (t) => {
  let requests = 0;
  const f = fixture(':memory:', {
    async stream(_c, _s, messages, _t, _signal, emit) {
      requests++;
      if (requests === 5) {
        assert.equal(messages.filter((m) => m.role === 'tool').length, 4);
        emit('部分回答');
      }
      return {
        content: '',
        calls: [searchCall(requests, JSON.stringify({ query: `主题 ${requests}` }))],
      };
    },
  });
  t.after(() => f.store.close());
  await f.service.saveProvider({ ...config, tools: true });
  const events = [];
  const agent = new Agent(f.service, (event) => events.push(event));
  agent.start({ conversationId: f.c1, content: '一个需要检索的主题' });
  await until(() => !agent.runs.size);
  assert.equal(requests, 5);
  assert.equal(events.filter((e) => e.text === '正在查找本次可用资料').length, 4);
  const answer = f.store.messages(f.c1).at(-1);
  assert.equal(answer.content, '部分回答');
  assert.equal(answer.context.errorCode, 'tool_limit');
});

test('相同调用的空白差异不能绕过判重，参数错误独立累计', async (t) => {
  let requests = 0;
  let argumentsByRound;
  const f = fixture(':memory:', {
    async stream(_c, _s, messages, _t, _signal, emit) {
      const args = argumentsByRound[requests++];
      if (requests === 2) {
        assert.equal(messages.at(-1).role, 'tool');
        emit('已收到的文字');
      }
      return { content: '', calls: [searchCall(requests, args)] };
    },
  });
  t.after(() => f.store.close());
  await f.service.saveProvider({ ...config, tools: true });
  const agent = new Agent(f.service, () => {});
  for (const [args, expected] of [
    [['{"query":"极限"}', '{ "query": " 极限 " }'], 'tool_repeat'],
    [['null', '{"query":[] }'], 'tool_arguments'],
  ]) {
    requests = 0;
    argumentsByRound = args;
    agent.start({ conversationId: f.c1, content: '数学题' });
    await until(() => !agent.runs.size);
    const answer = f.store.messages(f.c1).at(-1);
    assert.equal(requests, 2);
    assert.equal(answer.content, '已收到的文字');
    assert.equal(answer.context.errorCode, expected);
  }
});

test('重复请求返回原消息，生成中拒绝不同提交，失败的重生成保留旧答案', async (t) => {
  const completed = Promise.withResolvers();
  const f = fixture(':memory:', {
    async stream(_c, _s, _m, _t, _signal, emit) {
      await completed.promise;
      emit('原回答');
      return { content: '原回答', calls: [] };
    },
  });
  t.after(() => f.store.close());
  await f.service.saveProvider(config);
  const agent = new Agent(f.service, () => {});
  const input = { conversationId: f.c1, content: '原问题', requestId: 'local-submission' };
  const { messageId } = agent.start(input);
  assert.deepEqual(agent.start(input), { messageId, duplicate: true });
  assert.throws(() => agent.start({ ...input, requestId: 'second' }), /正在生成/);
  completed.resolve();
  await until(() => !agent.runs.size);
  assert.deepEqual(agent.start(input), { messageId, duplicate: true });

  f.store.db.exec(`CREATE TRIGGER fail_assistant BEFORE INSERT ON messages WHEN new.role='assistant'
    BEGIN SELECT RAISE(ABORT, 'failed placeholder'); END`);
  assert.throws(
    () => agent.start({ conversationId: f.c1, regenerate: true }),
    /failed placeholder/,
  );
  assert.throws(() => agent.start({ ...input, requestId: 'second' }), /failed placeholder/);
  assert.deepEqual(
    f.store.messages(f.c1).map((m) => m.status),
    ['complete', 'complete'],
  );
  assert.equal(f.store.messages(f.c1).at(-1).content, '原回答');
});

test('SQLite 无法完成回答落库时，事件包含部分文本和保存失败原因', async (t) => {
  const f = fixture(':memory:', {
    async stream(_c, _s, _m, _t, _signal, emit) {
      emit('数据库故障前收到的文字');
      return { content: '', calls: [] };
    },
  });
  t.after(() => f.store.close());
  await f.service.saveProvider(config);
  f.store.db
    .exec(`CREATE TRIGGER fail_answer BEFORE UPDATE OF status ON messages WHEN old.status='streaming'
    BEGIN SELECT RAISE(ABORT, 'failed write'); END`);
  const events = [];
  const agent = new Agent(f.service, (event) => events.push(event));
  agent.start({ conversationId: f.c1, content: '数学题' });
  await until(() => !agent.runs.size);
  const failure = events.find((event) => event.type === 'error');
  assert.equal(failure.errorCode, 'storage_error');
  assert.equal(failure.persisted, false);
  assert.equal(failure.text, '数据库故障前收到的文字');
  assert.match(failure.error, /保存失败/);
});
