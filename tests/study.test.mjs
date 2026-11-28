import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../core/store.mjs';
import { fixture, message, config, doc, until } from './helpers.mjs';
import { buildContext } from '../core/context.mjs';
import { seedStudyExamples, studyExampleGroups } from '../core/study-examples.mjs';
import { canInvokeCommand } from '../electron/ipc-policy.mjs';

const input = {
  kind: '错题',
  question: '页面置换时漏掉了一次命中',
  notes: 'LRU 命中也要更新访问次序。',
  topics: ['页面置换', 'LRU'],
};

test('草稿引用所选轮的原文，错因需要用户原话，确认后才写入个人难点', async (t) => {
  const quote = '把行数当成了组数';
  const exchanges = [];
  const { service, store, p1, p2, c1 } = fixture(':memory:', {
    stream: async (_p, _k, m) => {
      exchanges.push(JSON.parse(m[1].content).原对话);
      return {
        content: JSON.stringify({
          kind: '错题',
          domain: '新领域',
          topics: ['cache'],
          question: '组号怎么算？',
          notes: '先将行数除以路数。',
          cause: '把行数当组数',
          errorQuote: quote,
        }),
      };
    },
  });
  t.after(() => store.close());
  const call = (action, args = {}) => service.command(action, { projectId: p1, ...args });
  await service.saveProvider(config);
  call('studySave', { ...input, domain: '组成原理', topics: ['Cache'] });
  const question = message(store, c1, '组号怎么算？');
  message(store, c1, '有人把行数当成了组数。', 'assistant');
  const mistake = message(store, c1, '我把行数当成了组数，怎么订正？');
  message(store, c1, '先除以路数。', 'assistant');
  const draft = await call('studyAnalyze', { messageId: question });
  assert.equal(draft.kind, '疑问');
  assert.equal(draft.cause, '');
  assert.equal(draft.domain, '组成原理');
  assert.deepEqual(draft.topics, ['Cache']);
  assert.equal(exchanges[0].助手回答, '有人把行数当成了组数。');
  await assert.rejects(call('studyAnalyze', { messageId: mistake, projectId: p2 }), /原提问/);
  const correction = await call('studyAnalyze', { messageId: mistake });
  assert.equal(correction.kind, '错题');
  assert.equal(call('studyOverview').cards.length, 1);
  const id = call('studySave', { ...correction, messageId: mistake });
  assert.equal(call('studyDetail', { id }).card.cause, '把行数当组数');
  call('studySave', { ...correction, question: '四路组相联如何划分地址？' });
  const q = call('studySave', { ...draft, question: '另一道疑问' });
  let group = call('studyOverview').graph.personal[0];
  assert.equal(group.repeated[0].cards.length, 2);
  assert.deepEqual(group.questions, [q]);
  call('studySave', { ...draft, question: '另一道疑问', id: q, resolved: true });
  group = call('studyOverview').graph.personal[0];
  assert.deepEqual(group.questions, []);
  assert.deepEqual(group.resolved, [q]);
});

test('同段证据携带原文序号，改题和删除资料后移除失效依据', (t) => {
  const { service, store, p1 } = fixture();
  t.after(() => store.close());
  const call = (action, args = {}) => service.command(action, { projectId: p1, ...args });
  const id = call('studySave', { ...input, domain: '操作系统' });
  const documentId = service.addDocument(
    { projectId: p1 },
    {
      ...doc('笔记.txt', '引言'),
      chunks: [
        { location: '正文 · 段 1', text: '引言' },
        { location: '正文 · 段 2', text: '页面置换与 LRU' },
      ],
    },
  );
  const edge = () => call('studyOverview').graph.edges[0];
  assert.deepEqual(
    edge().evidence.find((e) => e.kind === 'segment'),
    { kind: 'segment', documentId, ordinal: 1, location: '正文 · 段 2' },
  );
  assert.equal(edge().evidence.find((e) => e.kind === 'card').cardId, id);
  call('deleteProjectDocument', { id: documentId });
  assert.deepEqual(edge().kinds, ['card']);
  call('studySave', { ...input, id, topics: ['LRU'] });
  assert.equal(edge(), undefined);
});

test('升级 v4 学习库保留原题锚点，旧示例独立于个人统计，重开仍可用', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'yanstudy-review-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'old.sqlite');
  const { store, service } = fixture(path);
  const projectId = service.command('createProject', { name: '计算机' });
  seedStudyExamples(service, projectId);
  const mine = service.command('studySave', { projectId, ...input });
  const before = store.all('SELECT memoryId,messageId FROM study_cards ORDER BY memoryId');
  store.db.exec(`ALTER TABLE study_cards DROP COLUMN cause;
    ALTER TABLE study_cards DROP COLUMN resolved; ALTER TABLE study_cards DROP COLUMN isExample;
    ALTER TABLE study_topic_links DROP COLUMN reason; PRAGMA user_version=4;`);
  store.close();
  for (let i = 0; i < 2; i++) {
    const upgraded = new Store(path);
    try {
      assert.equal(upgraded.get('PRAGMA user_version').user_version, 6);
      assert.deepEqual(
        upgraded.all('SELECT memoryId,messageId FROM study_cards ORDER BY memoryId'),
        before,
      );
      assert.equal(upgraded.get('SELECT sum(isExample) AS count FROM study_cards').count, 52);
      assert.equal(
        upgraded.get('SELECT isExample FROM study_cards WHERE memoryId=?', mine).isExample,
        0,
      );
    } finally {
      upgraded.close();
    }
  }
});

test('旧题重新检索当前项目的资料、不同会话附件和旧题；记忆编辑与删除同步', (t) => {
  const { service, store, p1, p2, c1, c2 } = fixture();
  t.after(() => store.close());
  const call = (action, args = {}) => service.command(action, { projectId: p1, ...args });
  const mid = message(store, c1, input.question);
  const id = call('studySave', { ...input, messageId: mid });
  assert.equal(call('studyDetail', { id }).matches.length, 0);
  call('studySave', { ...input, question: 'LRU 最近使用如何判断？' });
  const later = service.addDocument(
    { conversationId: c2 },
    doc('后来上传.txt', '页面置换 LRU 的更新时机'),
  );
  service.addDocument({ projectId: p2 }, doc('外科.txt', '页面置换 LRU'));
  let review = call('studyDetail', { id });
  assert.deepEqual(
    review.matches.map((m) => m.documentId),
    [later],
  );
  assert.equal(review.related.length, 1);
  assert.equal(review.card.conversationId, c1);
  assert.throws(() => call('studyDocument', { projectId: p2, id: later }));
  assert.throws(() => call('studySave', { projectId: p2, ...input, messageId: mid }));
  message(store, c2, '帮我分析', 'user', [later]);
  assert.ok(
    buildContext(store, c2, config).policy.memories.some((m) => m.studyCard && m.id === id),
  );
  service.command('conversationMemory', { id: c2, projectMemory: false });
  assert.equal(buildContext(store, c2, config).policy.memories.length, 0);
  const archived = service.command('archiveDocument', {
    projectId: p1,
    conversationId: c2,
    id: later,
  });
  assert.deepEqual(
    call('studyDetail', { id }).matches.map((m) => m.documentId),
    [archived],
  );
  const memory = call('memories').find((m) => m.id === id);
  service.saveMemory({ ...memory, content: '订正后的解释' });
  assert.equal(call('studyDetail', { id }).card.notes, '订正后的解释');
  service.command('deleteConversation', { id: c1 });
  assert.equal(call('studyDetail', { id }).card.messageId, null);
  call('deleteMemory', { id });
  assert.throws(() => call('studyDetail', { id }));
  assert.equal(call('studyOverview').graph.nodes.find((n) => n.label === 'LRU').cards.length, 1);
});
test('两科样例可重复导入，所有题目能回到讲义、消息及至少一段匹配资料', (t) => {
  const { service, store } = fixture();
  t.after(() => store.close());
  for (const name of ['考研英语', '计算机']) {
    const projectId = service.command('createProject', { name });
    const groups = studyExampleGroups(name);
    const rows = groups.flatMap(([, list]) => list);
    assert.equal(seedStudyExamples(service, projectId), true);
    assert.equal(seedStudyExamples(service, projectId), false);
    const data = service.command('studyOverview', { projectId });
    assert.equal(data.cards.length, rows.length);
    assert.equal(data.documents.length, groups.length);
    assert.equal(
      data.cards.filter((c) => c.kind === '错题').length,
      rows.filter((r) => r.kind === '错题').length,
    );
    for (const c of data.cards) {
      const view = service.command('studyDetail', { projectId, id: c.id });
      assert.ok(
        view.matches.some((m) => m.documentId === c.documentId),
        c.question,
      );
      assert.ok(view.related.length && c.messageId && c.conversationId);
    }
  }
});
test('模型按本项目历史出题，隐藏评分依据，校验批改并保存结果', async (t) => {
  const requests = [];
  const provider = {
    stream: async (_p, _k, m) => {
      requests.push(m);
      const data = JSON.parse(m[1].content);
      if (data.questions)
        return {
          content: JSON.stringify({
            results: [{ id: '1', score: 60, feedback: '有一次命中没有更新。' }],
          }),
        };
      return {
        content: JSON.stringify({
          questions: [
            {
              type: '计算',
              topic: 'LRU',
              prompt: '推导淘汰顺序',
              options: [],
              rubric: '每次命中更新',
            },
          ],
        }),
      };
    },
  };
  const { service, store, p1, p2, c1, c3 } = fixture(':memory:', provider);
  t.after(() => store.close());
  const call = (a, b = {}) => service.command(a, { projectId: p1, ...b });
  await service.saveProvider(config);
  call('studySave', input);
  message(store, c1, '历史提问 LRU');
  message(store, c3, '别的项目暗号');
  const q = await call('studyGenerate', { count: 1 });
  assert.match(requests[0][1].content, /历史提问 LRU/);
  assert.match(requests[0][1].content, /命中也要更新/);
  assert.doesNotMatch(requests[0][1].content, /别的项目暗号/);
  assert.ok(!JSON.stringify(q).includes('每次命中更新'));
  assert.throws(() => call('studyQuiz', { id: q.id, projectId: p2 }));
  await assert.rejects(call('studyGrade', { id: q.id, answers: {} }));
  const result = await call('studyGrade', { id: q.id, answers: { 1: '按进入顺序' } });
  assert.equal(result.submission[0].score, 60);
  assert.equal(result.questions[0].rubric, '每次命中更新');
  assert.deepEqual(await call('studyGrade', { id: q.id }), result);
  assert.equal(requests.length, 2);
  assert.equal(call('studyOverview').quizzes[0].graded, 1);
});
test('无 API、模型坏结果和关闭记忆写入都不产生半成品', async (t) => {
  const { service, store, p1, c1 } = fixture(':memory:', {
    stream: async () => ({ content: '{}' }),
  });
  t.after(() => store.close());
  message(store, c1, '测试提问');
  const args = { projectId: p1, count: 2 };
  await assert.rejects(service.command('studyGenerate', args), /模型服务/);
  await service.saveProvider(config);
  await assert.rejects(service.command('studyGenerate', args), /题数/);
  await assert.rejects(
    service.command('studyAnalyze', { ...args, question: 'binary search' }),
    /知识点/,
  );
  assert.equal(service.command('studyOverview', args).quizzes.length, 0);
  service.command('settings', { memoryWriting: false });
  assert.throws(() => service.command('studySave', { ...args, ...input }), /写入/);
  assert.equal(service.command('studyOverview', args).cards.length, 0);
  assert.equal(canInvokeCommand('floating', 'studyOverview'), false);
});

test('视觉资料归纳后能由不同表述的知识点检索，原图和原文可核对', async (t) => {
  let calls = 0;
  const { service, store, p1, p2 } = fixture(':memory:', {
    stream: async (_p, _s, m) => {
      calls++;
      assert.equal(m[1].content[1].type, 'image_url');
      return {
        content: JSON.stringify({
          chunks: [
            { ordinal: 0, topics: ['页面置换'], transcript: '三个页框依次读入 1、2、3、1、4。' },
          ],
        }),
      };
    },
  });
  t.after(() => store.close());
  const image = service.addDocument(
    { projectId: p1 },
    { name: 'scan.png', mime: 'image/png', data: Buffer.from([1]), chunks: [] },
  );
  const card = service.command('studySave', { ...input, projectId: p1 });
  const review = () => service.command('studyDetail', { projectId: p1, id: card });
  assert.equal(review().matches.length, 0);
  await service.saveProvider({ ...config, vision: true });
  await assert.rejects(service.command('studyIndexTopics', { projectId: p2, id: image }));
  await service.command('studyIndexTopics', { projectId: p1, id: image });
  assert.equal(calls, 1);
  assert.match(review().matches[0].text, /三个页框/);
  const graph = service.command('studyOverview', { projectId: p1 }).graph;
  assert.ok(graph.nodes.find((n) => n.label === '页面置换').documents.includes(image));
  service.command('studySave', { ...input, projectId: p1, id: card, topics: ['LRU'] });
  assert.deepEqual(review().card.topics, ['LRU']);
});

test('分批归纳途中移除资料，不再请求后续片段，也不写入部分索引', async (t) => {
  const wait = Promise.withResolvers();
  let calls = 0;
  const { store, service, p1 } = fixture(':memory:', {
    async stream(_p, _k, messages) {
      calls++;
      const parts = JSON.parse(messages[1].content).片段;
      await wait.promise;
      return {
        content: JSON.stringify({
          chunks: parts.map(({ ordinal }) => ({ ordinal, topics: ['主题'] })),
        }),
        calls: [],
      };
    },
  });
  t.after(() => store.close());
  await service.saveProvider(config);
  const did = service.addDocument(
    { projectId: p1 },
    {
      ...doc('多段讲义.txt', '讲义'),
      chunks: Array.from({ length: 7 }, (_, i) => ({ location: `段 ${i}`, text: '讲义' })),
    },
  );
  const indexing = service.command('studyIndexTopics', { projectId: p1, id: did });
  await until(() => calls === 1);
  service.command('deleteProjectDocument', { projectId: p1, id: did });
  wait.resolve();
  await assert.rejects(indexing, /资料已移除/);
  assert.equal(calls, 1);
  assert.equal(store.get('SELECT count(*) AS n FROM study_document_topics').n, 0);
});
test('全局知识图谱按领域分组，连线只出现在考点之间', (t) => {
  const { service, store } = fixture();
  t.after(() => store.close());
  const projectId = service.command('createProject', { name: '计算机' });
  seedStudyExamples(service, projectId);
  const { graph } = service.command('studyOverview', { projectId });
  const topics = graph.nodes.filter((n) => n.kind === 'topic');
  const domains = graph.nodes.filter((n) => n.kind === 'domain');
  assert.equal(domains.length, 4);
  assert.deepEqual(graph.personal, []);
  assert.ok(
    domains.every((d) => d.cards.length === 13 && d.cards.every((id) => !d.topics.includes(id))),
  );
  assert.ok(
    graph.edges.some((e) => e.kinds.includes('sequence') && e.evidence.some((x) => x.from && x.to)),
  );
  assert.ok(
    graph.edges.some((e) =>
      e.evidence.some((x) => x.kind === 'curated' && x.reason.includes('偏移')),
    ),
  );
  assert.equal(topics.length, 52);
  assert.deepEqual(
    domains.map((d) => d.topics.length).sort((a, b) => a - b),
    [13, 13, 13, 13],
  );
  const topicIds = new Set(topics.map((n) => n.id));
  for (const edge of graph.edges)
    assert.ok(
      topicIds.has(edge.source) && topicIds.has(edge.target),
      `连线只连接考点：${edge.source}—${edge.target}`,
    );
  const domainOf = new Map(topics.map((n) => [n.id, n.domain]));
  assert.ok(
    graph.edges.some((e) => domainOf.get(e.source) !== domainOf.get(e.target)),
    '应存在跨领域关联',
  );
  assert.ok(graph.stats.links > 60);
});
test('模型补充的考点关联只接受列表内的同层考点', async (t) => {
  const provider = {
    stream: async (_p, _k, m) => {
      const data = JSON.parse(m[1].content);
      return {
        content: JSON.stringify({
          links: [
            { a: data.已有知识点[0], b: data.已有知识点[1], reason: '命中时也需要更新访问次序。' },
            { a: data.已有知识点[0], b: '不存在的考点' },
          ],
        }),
      };
    },
  };
  const { service, store, p1 } = fixture(':memory:', provider);
  t.after(() => store.close());
  await service.saveProvider(config);
  service.command('studySave', {
    projectId: p1,
    kind: '错题',
    question: '页面置换时漏掉命中',
    notes: 'LRU 命中也要更新次序。',
    topics: ['页面置换', 'LRU'],
  });
  const out = await service.command('studyRelate', { projectId: p1 });
  assert.equal(out.added, 1);
  assert.equal((await service.command('studyRelate', { projectId: p1 })).added, 0);
  const { graph } = service.command('studyOverview', { projectId: p1 });
  assert.equal(graph.edges.length, 1);
  assert.ok(graph.edges[0].evidence.some((e) => e.kind === 'model' && e.reason.includes('命中')));
  assert.deepEqual([graph.edges[0].source, graph.edges[0].target].sort(), ['LRU', '页面置换']);
});
