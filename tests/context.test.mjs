import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fixture, config, message, doc } from './helpers.mjs';
import { allowedMemories, buildContext, scopedDocuments, messageCost } from '../core/context.mjs';
import {
  documentRecall,
  recallTexts,
  documentExcerpts,
  recallConfig,
  RECALL_DEFAULTS,
} from '../core/retrieval.mjs';
import { Store } from '../core/store.mjs';

test('项目记忆跨会话使用，但其他项目和普通会话不能读取', () => {
  const f = fixture();
  const m = f.service.saveMemory({ projectId: f.p1, topic: '目标', content: '仅数学项目秘密' });
  assert.deepEqual(
    allowedMemories(f.store, f.store.conversation(f.c2)).memories.map((x) => x.id),
    [m],
  );
  for (const cid of [f.c3, f.ordinary])
    assert.equal(allowedMemories(f.store, f.store.conversation(cid)).memories.length, 0);
  f.store.close();
});
test('个人记忆需总开关、会话开关、项目允许同时满足', () => {
  const f = fixture();
  f.service.saveMemory({ topic: '偏好', content: '简短' });
  const memories = () => allowedMemories(f.store, f.store.conversation(f.c1)).memories;
  assert.equal(memories().length, 0);
  f.service.command('settings', { personalMemory: true });
  assert.equal(memories().length, 0);
  f.service.command('conversationMemory', { id: f.c1, personalMemory: true, projectMemory: true });
  assert.equal(memories().length, 0);
  f.service.command('editProject', { id: f.p1, name: '数学', allowPersonal: true });
  assert.equal(memories().length, 1);
  f.service.command('settings', { personalMemory: false });
  assert.equal(memories().length, 0);
  f.store.close();
});
test('普通会话可选择个人记忆，永远不读项目记忆', () => {
  const f = fixture();
  f.service.saveMemory({ topic: '称呼', content: '同学' });
  f.service.saveMemory({ projectId: f.p1, topic: '目标', content: '保密' });
  f.service.command('settings', { personalMemory: true });
  f.service.command('conversationMemory', {
    id: f.ordinary,
    personalMemory: true,
    projectMemory: true,
  });
  assert.equal(
    allowedMemories(f.store, f.store.conversation(f.ordinary)).memories[0].content,
    '同学',
  );
  f.store.close();
});
test('关闭记忆不删除原始记录，重新开启恢复；删除后不再注入', () => {
  const f = fixture();
  const mid = f.service.saveMemory({ projectId: f.p1, topic: '保密', content: '唯一记忆字符串' });
  message(f.store, f.c1, '保密');
  assert.match(JSON.stringify(buildContext(f.store, f.c1, config)), /唯一记忆字符串/);
  f.service.command('conversationMemory', { id: f.c1, projectMemory: false });
  assert.doesNotMatch(JSON.stringify(buildContext(f.store, f.c1, config)), /唯一记忆字符串/);
  assert.equal(f.service.command('memories', { projectId: f.p1 }).length, 1);
  f.service.command('conversationMemory', { id: f.c1, projectMemory: true });
  assert.match(JSON.stringify(buildContext(f.store, f.c1, config)), /唯一记忆字符串/);
  f.service.command('deleteMemory', { projectId: f.p1, id: mid });
  assert.doesNotMatch(JSON.stringify(buildContext(f.store, f.c1, config)), /唯一记忆字符串/);
  assert.equal(f.store.messages(f.c1).length, 1);
  f.store.close();
});
test('召回记录只包含实际注入的记忆，并说明范围、命中词与摘要', () => {
  const f = fixture();
  const projectMemory = f.service.saveMemory({
    projectId: f.p1,
    topic: '目标院校',
    content: '目标是数学专业学硕',
  });
  f.service.saveMemory({
    topic: '称呼',
    content: `称呼我为同学，目标院校另行考虑。${'补充'.repeat(60)}`,
  });
  f.service.command('settings', { personalMemory: true });
  f.service.command('editProject', { id: f.p1, name: '数学', allowPersonal: true });
  f.service.command('conversationMemory', { id: f.c1, personalMemory: true, projectMemory: true });
  message(f.store, f.c1, '称呼和目标院校怎么定？');
  const { policy, messages } = buildContext(f.store, f.c1, config);
  assert.equal(policy.memoryCandidates, 2);
  assert.equal(policy.memoryRelevant, 2);
  assert.equal(policy.memoryFiltered, 0);
  assert.equal(policy.memories.length, 2);
  const goal = policy.memories.find((m) => m.topic === '目标院校');
  assert.equal(goal.id, projectMemory);
  assert.equal(goal.scope, 'project');
  assert.ok(goal.matched.includes('目标'));
  assert.match(goal.preview, /数学专业/);
  assert.equal(policy.memories.find((m) => m.topic === '称呼').scope, 'personal');
  const personal = policy.memories.find((m) => m.topic === '称呼');
  assert.equal(personal.preview.length, 121);
  assert.ok(personal.preview.endsWith('…'));
  assert.deepEqual(
    policy.memoryIds,
    policy.memories.map((m) => m.id),
  );
  assert.match(messages[0].content, /目标院校/);
  f.store.close();
});
test('记忆覆盖率与长度无关，排序由 BM25 抑制冗长', () => {
  const f = fixture();
  const short = f.service.saveMemory({ projectId: f.p1, topic: '目标院校', content: '目标院校' });
  const long = f.service.saveMemory({
    projectId: f.p1,
    topic: '目标院校备选',
    content: `目标院校${'补充说明'.repeat(120)}`,
  });
  message(f.store, f.c1, '目标院校');
  const { policy } = buildContext(f.store, f.c1, { ...config, contextWindow: 32768 });
  const byId = new Map(policy.memories.map((item) => [item.id, item]));
  assert.equal(byId.get(short).coverage, 1);
  assert.equal(byId.get(long).coverage, 1);
  assert.ok(byId.get(short).score > byId.get(long).score);
  assert.equal(policy.memories[0].id, short);
  f.store.close();
});
test('容量不足时未注入的记忆计入 omittedMemories，且不出现在召回列表', () => {
  const f = fixture();
  f.service.saveMemory({
    projectId: f.p1,
    topic: '目标长记忆',
    content: `目标${'长'.repeat(1200)}`,
  });
  const short = f.service.saveMemory({ projectId: f.p1, topic: '短记忆', content: '目标' });
  message(f.store, f.c1, '目标');
  const { policy } = buildContext(f.store, f.c1, { ...config, contextWindow: 4096 });
  assert.equal(policy.memoryCandidates, 2);
  assert.equal(policy.memoryRelevant, 2);
  assert.deepEqual(
    policy.memories.map((m) => m.id),
    [short],
  );
  assert.equal(policy.omittedMemories, 1);
  f.store.close();
});
test('记忆未启用时不产生召回记录', () => {
  const f = fixture();
  f.service.saveMemory({ projectId: f.p1, topic: '目标', content: '数学' });
  f.service.command('conversationMemory', { id: f.c1, projectMemory: false });
  message(f.store, f.c1, '目标');
  const { policy } = buildContext(f.store, f.c1, config);
  assert.equal(policy.memoryCandidates, 0);
  assert.deepEqual(policy.memories, []);
  f.store.close();
});
test('严格召回：无词项重叠的完整提问不注入记忆', () => {
  const f = fixture();
  f.service.saveMemory({ projectId: f.p1, topic: '作息', content: '每晚学习三小时' });
  f.service.saveMemory({ projectId: f.p1, topic: '英语单词', content: '每天背五十个' });
  message(f.store, f.c1, '帮我把这句话翻译成英文');
  const { policy, messages } = buildContext(f.store, f.c1, config);
  assert.equal(policy.memoryCandidates, 2);
  assert.equal(policy.memoryRelevant, 0);
  assert.equal(policy.memoryFiltered, 2);
  assert.deepEqual(policy.memories, []);
  assert.doesNotMatch(messages[0].content, /\[项目记忆：/);
  assert.equal(policy.recallDebug.memory.candidates.length, 2);
  assert.ok(policy.recallDebug.memory.candidates.every((item) => item.outcome === 'filtered'));
  assert.equal(policy.recallDebug.query.expanded, false);
  assert.ok(policy.memoryBestCoverage < 0.15);
  f.store.close();
});
test('显式开启保底后，无匹配的追问可使用一条最近记忆', () => {
  const f = fixture();
  f.service.command('settings', { recall: { memory: { fallbackLimit: 1 } } });
  message(f.store, f.c1, '函数极限');
  f.service.saveMemory({ projectId: f.p1, topic: '作息', content: '每晚学习三小时' });
  message(f.store, f.c1, '继续');
  const { policy, messages } = buildContext(f.store, f.c1, config);
  assert.equal(policy.memories.length, 1);
  assert.equal(policy.memories[0].reason, 'recency-fallback');
  assert.deepEqual(policy.memories[0].matched, []);
  assert.equal((messages[0].content.match(/\[项目记忆：/g) ?? []).length, 1);
  f.store.close();
});
test('关闭保底后，无重叠提问不注入任何记忆', () => {
  const f = fixture();
  f.service.saveMemory({ projectId: f.p1, topic: '作息', content: '每晚学习三小时' });
  f.service.command('settings', { recall: { memory: { fallbackLimit: 0 } } });
  message(f.store, f.c1, '继续');
  const { policy } = buildContext(f.store, f.c1, config);
  assert.deepEqual(policy.memories, []);
  assert.equal(policy.memoryFiltered, 1);
  f.store.close();
});
test('常见填充词不构成命中，避免“怎么做”误召回', () => {
  const f = fixture();
  f.service.saveMemory({ projectId: f.p1, topic: '作息', content: '怎么安排每天的时间' });
  f.service.command('settings', { recall: { memory: { fallbackLimit: 0 } } });
  message(f.store, f.c1, '这道题怎么做');
  const { policy, messages } = buildContext(f.store, f.c1, config);
  assert.deepEqual(policy.memories, []);
  assert.doesNotMatch(messages[0].content, /怎么安排每天的时间/);
  f.store.close();
});
test('指代式追问沿用上一条用户问题的词项', () => {
  const f = fixture();
  f.service.saveMemory({ projectId: f.p1, topic: '目标院校', content: '数学专业学硕' });
  message(f.store, f.c1, '目标院校怎么选');
  message(f.store, f.c1, '再具体点');
  const { policy } = buildContext(f.store, f.c1, config);
  assert.equal(policy.memories.length, 1);
  assert.equal(policy.memories[0].topic, '目标院校');
  assert.equal(policy.memories[0].reason, 'matched');
  assert.ok(policy.memories[0].coverage >= 0.15);
  f.store.close();
});
test('资料片段无词项重叠时不注入，避免无关摘录', () => {
  const f = fixture();
  const did = f.service.addDocument({ conversationId: f.c1 }, doc('天气.txt', '今天的天气不错'));
  message(f.store, f.c1, '请把这句话翻译成英文', 'user', [did]);
  const { policy, messages } = buildContext(f.store, f.c1, config);
  assert.deepEqual(policy.sources, []);
  assert.doesNotMatch(messages[0].content, /今天的天气/);
  assert.equal(policy.recallDebug.materials.total, 1);
  assert.equal(policy.recallDebug.materials.selected, 0);
  assert.equal(policy.recallDebug.materials.candidates[0].outcome, 'no-match');
  f.store.close();
});
test('用户确认入库后可跨项目内会话检索，删除源会话保留副本，删除副本撤销检索', () => {
  const f = fixture();
  const source = f.service.addDocument({ conversationId: f.c1 }, doc('教材.txt', '电路基础'));
  const archive = { conversationId: f.c1, projectId: f.p1, id: source };
  assert.throws(() => f.service.command('archiveDocument', archive));
  message(f.store, f.c1, '电路', 'user', [source]);
  message(f.store, f.c2, '电路');
  message(f.store, f.c3, '电路');
  const sources = (cid) =>
    buildContext(f.store, cid, config).policy.sources.map((s) => s.documentId);
  assert.deepEqual(sources(f.c2), []);
  assert.throws(() => f.service.command('archiveDocument', { ...archive, projectId: f.p2 }));
  const copy = f.service.command('archiveDocument', archive);
  assert.equal(f.service.command('archiveDocument', archive), copy);
  assert.deepEqual(sources(f.c1), [source]);
  assert.deepEqual(sources(f.c3), []);
  f.service.command('deleteConversation', { id: f.c1 });
  assert.deepEqual(sources(f.c2), [copy]);
  f.service.command('deleteDocument', { conversationId: f.c2, id: copy });
  assert.deepEqual(sources(f.c2), []);
  assert.equal(f.store.get('SELECT COUNT(*) AS count FROM library_terms').count, 0);
  f.store.close();
});
test('资料按 BM25 排序，并限制单份资料占用的预算', () => {
  const long = Array.from({ length: 8 }, (_, i) => ({
    location: `段 ${i + 1}`,
    text: `目标院校 ${'补充'.repeat(60)}`,
  }));
  const documents = [
    { id: 'a', name: 'A.txt', chunks: long },
    { id: 'b', name: 'B.txt', chunks: [{ location: '段 1', text: '目标院校简介' }] },
  ];
  const selected = documentExcerpts(documents, '目标院校', 1000, { config: RECALL_DEFAULTS });
  assert.ok(selected.length >= 2);
  assert.ok(selected.filter((item) => item.documentId === 'a').length <= 2);
  assert.ok(selected.some((item) => item.documentId === 'b'));
});
test('资料覆盖率使用查询权重，排序优先当前问题，零权重禁用追问扩展', () => {
  const history = [{ role: 'user', content: '电路' }];
  assert.deepEqual(recallTexts(history, '积分'), [{ text: '积分', weight: 1 }]);
  const texts = [
    { text: '积分', weight: 1 },
    { text: '电路', weight: 0.5 },
  ];
  const documents = ['电路', '积分', '积分 电路'].map((text) => ({
    id: text,
    name: text,
    chunks: [{ text, location: '段 1' }],
  }));
  const { selected } = documentRecall(documents, '积分', 1000, { texts });
  assert.deepEqual(
    selected.map((c) => [c.name, c.coverage]),
    [
      ['积分 电路', 1],
      ['积分', 0.667],
      ['电路', 0.333],
    ],
  );
  assert.deepEqual(recallTexts(history, '积分', { ...RECALL_DEFAULTS.query, previousWeight: 0 }), [
    { text: '积分', weight: 1 },
  ]);
});
test('召回预算与门槛可通过设置调整，并限制在安全范围内', () => {
  const f = fixture();
  f.service.command('settings', { recall: { memory: { budgetRatio: 0.9, minCoverage: 5 } } });
  const recall = recallConfig(f.store);
  assert.equal(recall.memory.budgetRatio, 0.6);
  assert.equal(recall.memory.minCoverage, 0.8);
  assert.equal(recall.materials.budgetRatio, 0.45);
  assert.deepEqual(f.service.snapshot().settings.recall, recall);
  assert.throws(
    () => f.service.command('settings', { recall: { memory: { budgetRatio: 'x' } } }),
    /数字/,
  );
  f.store.close();
});
test('记忆去重、主题冲突、编辑、过期和写入开关', () => {
  const f = fixture();
  const mid = f.service.saveMemory({ projectId: f.p1, topic: '目标 学校', content: 'A' });
  assert.throws(
    () => f.service.saveMemory({ projectId: f.p1, topic: '目标学校', content: 'B' }),
    /同主题/,
  );
  f.service.saveMemory({
    id: mid,
    projectId: f.p1,
    topic: '目标学校',
    content: 'B',
    expires: '2000-01-01',
  });
  assert.equal(allowedMemories(f.store, f.store.conversation(f.c1)).memories.length, 0);
  assert.equal(f.service.command('memories', { projectId: f.p1 })[0].content, 'B');
  assert.throws(() => f.service.saveMemory({ id: mid, topic: '目标学校', content: 'C' }), /归属/);
  f.service.command('settings', { memoryWriting: false });
  assert.throws(() => f.service.saveMemory({ topic: '新', content: '新' }), /关闭/);
  f.store.close();
});
test('重启持久化会话、记忆、模型和设置；中断状态可恢复', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'yanstudy-test-'));
  const file = path.join(dir, 'db.sqlite');
  const f = fixture(file);
  message(f.store, f.c1, '重启前的问题');
  const m = message(f.store, f.c1, '半句回答', 'assistant');
  f.store.run("UPDATE messages SET status='streaming' WHERE id=?", m);
  f.service.saveMemory({ projectId: f.p1, topic: '目标', content: '重启记忆' });
  f.service.saveMemory({ projectId: f.p2, topic: '目标', content: '英语目标' });
  f.service.saveMemory({ topic: '目标', content: '个人目标' });
  f.service.command('settings', { personalMemory: true });
  f.service.command('conversationMemory', { id: f.ordinary, personalMemory: true });
  f.service.command('conversationMemory', { id: f.c1, personalMemory: true, projectMemory: false });
  await f.service.saveProvider({ ...config, apiKey: 'not-a-real-key' });
  f.store.close();
  const reopened = new Store(file);
  assert.equal(reopened.messages(f.c1).length, 2);
  assert.equal(reopened.messages(f.c1)[1].status, 'interrupted');
  const contents = (cid) =>
    allowedMemories(reopened, reopened.conversation(cid)).memories.map((row) => row.content);
  assert.deepEqual(contents(f.c2), ['重启记忆']);
  assert.deepEqual(contents(f.c3), ['英语目标']);
  assert.deepEqual(contents(f.ordinary), ['个人目标']);
  assert.deepEqual(contents(f.c1), []);
  assert.equal(reopened.all('SELECT * FROM providers')[0].secret.includes('not-a-real-key'), false);
  reopened.close();
  rmSync(dir, { recursive: true });
});
test('资料必须显式归属；跨项目和跨普通会话的附件被拒绝', () => {
  const f = fixture();
  const pid = f.service.addDocument({ projectId: f.p1 }, doc('project.txt', '项目资料秘密'));
  const cid = f.service.addDocument({ conversationId: f.c1 }, doc('private.txt', '会话私有'));
  assert.equal(scopedDocuments(f.store, f.c2, [pid]).length, 1);
  assert.throws(() => scopedDocuments(f.store, f.c2, [cid]), /不属于/);
  for (const c of [f.c3, f.ordinary])
    assert.throws(() => scopedDocuments(f.store, c, [pid]), /不属于/);
  message(f.store, f.c2, '项目资料是什么');
  assert.deepEqual(
    buildContext(f.store, f.c2, config).policy.sources.map((s) => s.documentId),
    [pid],
  );
  // A project document imported by an older version has no index yet.
  f.store.run('DELETE FROM library_files WHERE documentId=?', pid);
  assert.deepEqual(
    buildContext(f.store, f.c2, config).policy.sources.map((s) => s.documentId),
    [pid],
  );
  for (const other of [f.c3, f.ordinary]) {
    message(f.store, other, '项目资料是什么');
    assert.deepEqual(buildContext(f.store, other, config).policy.sources, []);
  }
  assert.match(JSON.stringify(buildContext(f.store, f.c2, config, [pid])), /项目资料秘密/);
  f.store.close();
});
test('删除资料后不从旧附件元数据复原内容', () => {
  const f = fixture();
  const did = f.service.addDocument({ conversationId: f.c1 }, doc('notes.txt', '已删除资料秘密'));
  message(f.store, f.c1, '总结', 'user', [did]);
  message(f.store, f.c1, '完成', 'assistant');
  message(f.store, f.c1, '继续');
  f.service.command('deleteDocument', { conversationId: f.c1, id: did });
  assert.doesNotMatch(JSON.stringify(buildContext(f.store, f.c1, config)), /已删除资料秘密/);
  f.store.close();
});
test('删除最近消息的附件后仍可重新组装上下文', () => {
  const f = fixture();
  const did = f.service.addDocument({ conversationId: f.c1 }, doc('removed.txt', '删除原文'));
  message(f.store, f.c1, '请回答问题', 'user', [did]);
  f.service.command('deleteDocument', { conversationId: f.c1, id: did });
  assert.equal(buildContext(f.store, f.c1, config).messages.at(-1).content, '请回答问题');
  f.store.close();
});
test('长对话保留关键早期目标和最新问题，完整历史数量不减少', () => {
  const f = fixture();
  message(f.store, f.c1, '当前任务目标：证明极限唯一性。');
  for (let i = 0; i < 80; i++) {
    message(f.store, f.c1, `第${i}次讨论：${'无关的中间推导。'.repeat(30)}`);
    message(f.store, f.c1, '演算过程。'.repeat(40), 'assistant');
  }
  message(f.store, f.c1, '请回到当前任务目标：证明极限唯一性。');
  const before = f.store.messages(f.c1).length;
  const c = buildContext(f.store, f.c1, { ...config, contextWindow: 4096 });
  assert.equal(c.policy.compressed, true);
  assert.match(c.messages[0].content, /当前任务目标/);
  assert.equal(c.messages.at(-1).content, '请回到当前任务目标：证明极限唯一性。');
  assert.ok(c.messages.reduce((n, m) => n + messageCost(m), 0) <= 3072);
  assert.equal(f.store.messages(f.c1).length, before);
  f.store.close();
});
test('当前消息超过模型容量时明确报错而不截断原文', () => {
  const f = fixture();
  const content = '长'.repeat(10000);
  message(f.store, f.c1, content);
  assert.throws(() => buildContext(f.store, f.c1, config), /超过/);
  assert.equal(f.store.messages(f.c1)[0].content, content);
  f.store.close();
});
test('用户继续提问时可看到停止或异常中断的部分回答', () => {
  const f = fixture();
  message(f.store, f.c1, '开始推导');
  const mid = message(f.store, f.c1, '已推导到唯一中间步骤', 'assistant');
  f.store.run("UPDATE messages SET status='stopped' WHERE id=?", mid);
  message(f.store, f.c1, '从刚才停止的位置继续');
  const context = buildContext(f.store, f.c1, config);
  assert.ok(
    context.messages.some(
      (m) =>
        m.role === 'assistant' &&
        m.content.includes('唯一中间步骤') &&
        m.content.includes('未完成'),
    ),
  );
  f.store.close();
});
test('图片依据能力路由；文本模型不静默丢弃本次图片', () => {
  const f = fixture();
  const did = f.service.addDocument(
    { conversationId: f.c1 },
    { name: 'a.png', mime: 'image/png', chunks: [], data: Buffer.from('test') },
  );
  message(f.store, f.c1, '看图', 'user', [did]);
  assert.throws(() => buildContext(f.store, f.c1, config), /视觉能力/);
  const c = buildContext(f.store, f.c1, { ...config, vision: true, contextWindow: 16000 });
  assert.equal(c.messages.at(-1).content[1].type, 'image_url');
  f.store.close();
});
test('项目删除级联清理，个人记忆和其他项目不受影响', () => {
  const f = fixture();
  f.service.saveMemory({ topic: '个人', content: '保留' });
  f.service.saveMemory({ projectId: f.p1, topic: '项目', content: '清理' });
  f.service.addDocument({ projectId: f.p1 }, doc('x.txt', 'x'));
  message(f.store, f.c1, 'hi');
  f.service.command('deleteProject', { id: f.p1 });
  assert.equal(f.store.all('SELECT * FROM documents').length, 0);
  assert.equal(f.store.all('SELECT * FROM messages').length, 0);
  assert.equal(f.store.all('SELECT * FROM memories').length, 1);
  assert.ok(f.store.conversation(f.c3));
  f.store.close();
});
