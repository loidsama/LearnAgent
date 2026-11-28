import { pdf } from './fixtures.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parseFile } from '../core/documents.mjs';

async function withFile(name, data, fn) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'yanstudy-doc-'));
  const file = path.join(dir, name);
  await writeFile(file, data);
  try {
    await fn(file);
  } finally {
    await rm(dir, { recursive: true });
  }
}
test('UTF-8 中文文字分段可定位且不丢字', async () => {
  const text = '这是极限学习资料。'.repeat(600);
  await withFile('notes.md', text, async (file) => {
    const result = await parseFile(file);
    assert.equal(result.chunks.map((c) => c.text).join(''), text);
    assert.match(result.chunks[1].location, /段 2/);
    // The original bytes are kept so the file itself can be previewed later.
    assert.equal(Buffer.from(result.data).toString('utf8'), text);
  });
});
test('PDF 后台解析保留页码来源', async () => {
  const content = pdf('Limit equals one.');
  await withFile('notes.pdf', content, async (file) => {
    const result = await parseFile(file);
    assert.match(result.chunks[0].text, /Limit equals one/);
    assert.match(result.chunks[0].location, /第 1 页/);
    assert.deepEqual(Buffer.from(result.data), Buffer.from(content));
  });
});
test('无文字 PDF 清楚提示替代输入路径', async () => {
  await withFile('scan.pdf', pdf(''), async (file) =>
    assert.rejects(parseFile(file), /没有可提取的文字/),
  );
});
test('真实图片保留二进制，伪造扩展名和未支持类型被拒绝', async () => {
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/tN8AAAAASUVORK5CYII=',
    'base64',
  );
  await withFile('test.png', png, async (file) => {
    const result = await parseFile(file);
    assert.equal(result.mime, 'image/png');
    assert.deepEqual(Buffer.from(result.data), png);
  });
  await withFile('fake.png', 'not png', async (file) => assert.rejects(parseFile(file), /格式/));
  await withFile('unknown.docx', 'x', async (file) => assert.rejects(parseFile(file), /支持/));
});
