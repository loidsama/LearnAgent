import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture, message } from './helpers.mjs';
import { chunkLocator, pageSegments, highlightRange } from '../core/locator.mjs';

const textDoc = (name, body) => ({
  name,
  mime: 'text/plain',
  data: Buffer.from(body, 'utf8'),
  chunks: [{ location: '正文 · 段 1', text: body }],
});

test('切片位置由标签与前置长度还原，无需迁移数据库', () => {
  const pdfChunks = [
    { location: '第 1 页 · 段 1', text: 'a'.repeat(1600) },
    { location: '第 1 页 · 段 2', text: 'b'.repeat(500) },
    { location: '第 2 页 · 段 1', text: 'c'.repeat(1600) },
  ];
  assert.deepEqual(chunkLocator(pdfChunks, 0), {
    kind: 'pdf',
    page: 1,
    part: 1,
    pageOffset: 0,
    offset: 0,
    length: 1600,
  });
  assert.equal(chunkLocator(pdfChunks, 1).pageOffset, 1600);
  assert.equal(chunkLocator(pdfChunks, 2).page, 2);
  assert.equal(chunkLocator(pdfChunks, 2).pageOffset, 0);

  const textChunks = [
    { location: '正文 · 段 1', text: 'a'.repeat(1600) },
    { location: '正文 · 段 2', text: 'b'.repeat(20) },
  ];
  assert.equal(chunkLocator(textChunks, 1).kind, 'text');
  assert.equal(chunkLocator(textChunks, 1).offset, 1600);
  assert.equal(chunkLocator([{ location: '第 1 节 · 二分查找', text: 'x' }], 0).kind, 'none');
});

test('页码内字符区间按解析器同样的拼接规则映射到文字项', () => {
  const items = [
    { str: 'Limit', width: 30, transform: [1, 0, 0, 1, 0, 0] },
    { str: 'equals one.', hasEOL: true, width: 60, transform: [1, 0, 0, 1, 0, 12] },
  ];
  const { segments, length } = pageSegments(items);
  assert.deepEqual(
    segments.map((s) => [s.start, s.end]),
    [
      [0, 5],
      [6, 17],
    ],
  );
  assert.equal(length, 18);
  assert.deepEqual(highlightRange({ pageOffset: 6, length: 6 }, length), { from: 6, to: 12 });
  assert.deepEqual(highlightRange({ pageOffset: 16, length: 90 }, length), { from: 16, to: 18 });
});

test('导入资料时保存原文件，预览命令返回原始字节', () => {
  const f = fixture();
  const id = f.service.addDocument(
    { projectId: f.p1 },
    textDoc('笔记.md', '极限的定义要求任意 epsilon 大于零。'),
  );
  const outline = f.service.command('documentOutline', { projectId: f.p1, id });
  assert.equal(outline.hasSource, true);
  assert.ok(outline.size > 0);
  assert.equal(outline.chunks.length, 1);

  const preview = f.service.command('documentPreview', { projectId: f.p1, id });
  assert.equal(preview.hasSource, true);
  assert.equal(Buffer.from(preview.data).toString('utf8'), '极限的定义要求任意 epsilon 大于零。');
  assert.equal(preview.image, null);
  f.store.close();
});

test('图片资料仍以 data URL 预览，不经二进制通道', () => {
  const f = fixture();
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/tN8AAAAASUVORK5CYII=',
    'base64',
  );
  const id = f.service.addDocument(
    { projectId: f.p1 },
    { name: '题.png', mime: 'image/png', data: png, chunks: [] },
  );
  const preview = f.service.command('documentPreview', { projectId: f.p1, id });
  assert.match(preview.image, /^data:image\/png;base64,/);
  assert.equal(preview.data, null);
  f.store.close();
});

test('资料只能通过所属项目或其会话访问', () => {
  const f = fixture();
  const id = f.service.addDocument({ projectId: f.p1 }, textDoc('p1.md', '项目一'));
  assert.throws(
    () => f.service.command('documentPreview', { projectId: f.p2, id }),
    /不属于当前项目/,
  );
  assert.throws(() => f.service.command('documentPreview', { id }), /会话或项目/);
  f.store.close();
});

test('从聊天预览项目引用时沿用当前会话的资料范围', (t) => {
  const f = fixture();
  t.after(() => f.store.close());
  const shared = f.service.addDocument({ projectId: f.p1 }, textDoc('讲义.txt', '同项目可见'));
  const attachment = f.service.addDocument(
    { conversationId: f.c1 },
    textDoc('草稿.txt', '会话私有'),
  );
  const preview = (conversationId, id) =>
    f.service.command('documentPreview', { conversationId, id });
  assert.equal(Buffer.from(preview(f.c2, shared).data).toString(), '同项目可见');
  assert.equal(Buffer.from(preview(f.c1, attachment).data).toString(), '会话私有');
  for (const cid of [f.c3, f.ordinary]) assert.throws(() => preview(cid, shared), /不属于/);
  assert.throws(() => preview(f.c2, attachment), /不属于/);
  assert.throws(
    () =>
      f.service.command('documentPreview', {
        conversationId: f.c3,
        projectId: f.p1,
        id: shared,
      }),
    /不属于/,
  );
});

test('项目资料列表区分来源，并用知识库副本替代重复的会话附件', () => {
  const f = fixture();
  f.service.addDocument({ projectId: f.p1 }, textDoc('讲义.md', '项目资料内容'));
  const attachment = f.service.addDocument(
    { conversationId: f.c1 },
    textDoc('附件.md', '会话附件内容'),
  );
  message(f.store, f.c1, '带附件提问', 'user', [attachment]);
  f.service.addDocument({ projectId: f.p2 }, textDoc('别的项目.md', '不应出现'));

  let rows = f.service.command('projectMaterials', { projectId: f.p1 });
  assert.equal(rows.length, 2);
  assert.ok(rows.some((row) => row.name === '附件.md' && row.scope === 'conversation'));
  assert.ok(rows.every((row) => row.name !== '别的项目.md'));

  f.service.command('archiveDocument', {
    id: attachment,
    conversationId: f.c1,
    projectId: f.p1,
  });
  rows = f.service.command('projectMaterials', { projectId: f.p1 });
  const copies = rows.filter((row) => row.name === '附件.md');
  assert.equal(copies.length, 1);
  assert.equal(copies[0].scope, 'project');
  assert.equal(copies[0].hasSource, true);
  const copy = f.store.get(
    'SELECT data FROM documents WHERE name=? AND projectId=?',
    '附件.md',
    f.p1,
  );
  assert.equal(Buffer.from(copy.data).toString('utf8'), '会话附件内容');
  f.store.close();
});

test('项目删除资料校验归属，删除后不再出现', () => {
  const f = fixture();
  const mine = f.service.addDocument({ projectId: f.p1 }, textDoc('我的.md', '内容'));
  const other = f.service.addDocument({ projectId: f.p2 }, textDoc('别人的.md', '内容'));
  assert.throws(
    () => f.service.command('deleteProjectDocument', { projectId: f.p1, id: other }),
    /不属于当前项目/,
  );
  f.service.command('deleteProjectDocument', { projectId: f.p1, id: mine });
  assert.equal(f.store.get('SELECT id FROM documents WHERE id=?', mine), undefined);
  assert.equal(f.service.command('projectMaterials', { projectId: f.p1 }).length, 0);
  f.store.close();
});
