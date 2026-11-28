import { parentPort, workerData } from 'node:worker_threads';
import path from 'node:path';
import { readFile, stat } from 'node:fs/promises';
const mimeMap = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
};
function split(text, label) {
  const chunks = [];
  // Parsing granularity only; no limit to number of pages/chunks stored.
  for (let pos = 0; pos < text.length; pos += 1600)
    chunks.push({
      location: `${label} · 段 ${Math.floor(pos / 1600) + 1}`,
      text: text.slice(pos, pos + 1600),
    });
  return chunks;
}
try {
  const size = (await stat(workerData.path)).size;
  if (size > 100 * 1024 * 1024) throw new Error('文件超过 100 MB 本地解析保护值，请拆分后上传。');
  const data = await readFile(workerData.path);
  const ext = path.extname(workerData.path).toLowerCase();
  const name = path.basename(workerData.path);
  if (mimeMap[ext]) {
    const valid =
      ext === '.png'
        ? data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
        : ['.jpg', '.jpeg'].includes(ext)
          ? data[0] === 255 && data[1] === 216
          : data.toString('ascii', 0, 4) === 'RIFF' && data.toString('ascii', 8, 12) === 'WEBP';
    if (!valid) throw new Error('图片格式与扩展名不符，或文件已损坏。');
    parentPort.postMessage({ name, mime: mimeMap[ext], data, chunks: [] });
  } else if (ext === '.pdf') {
    const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const loading = getDocument({
      data: new Uint8Array(data),
      useSystemFonts: true,
      isEvalSupported: false,
    });
    const pdf = await loading.promise;
    const chunks = [];
    try {
      for (let i = 1; i <= pdf.numPages; i++) {
        const page = await pdf.getPage(i);
        const content = await page.getTextContent();
        chunks.push(
          ...split(
            content.items.map((item) => item.str + (item.hasEOL ? '\n' : ' ')).join(''),
            `第 ${i} 页`,
          ),
        );
        page.cleanup();
      }
    } finally {
      await loading.destroy();
    }
    if (!chunks.some((c) => c.text.trim()))
      throw new Error(
        '该 PDF 没有可提取的文字（可能是扫描件）。请导出页面图片并使用视觉模型，或先进行 OCR。',
      );
    // The original bytes are kept so the source file can be previewed page by page.
    parentPort.postMessage({ name, mime: 'application/pdf', data, chunks });
  } else if (['.txt', '.md', '.csv', '.json', '.log'].includes(ext)) {
    let text;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(data);
    } catch {
      text = new TextDecoder('gb18030').decode(data);
    }
    if (!text.trim()) throw new Error('文件没有可用文本。');
    parentPort.postMessage({ name, mime: 'text/plain', data, chunks: split(text, '正文') });
  } else
    throw new Error('支持 TXT、Markdown、CSV、JSON、文本 PDF、PNG、JPEG、WebP。请转换文件后上传。');
} catch (error) {
  parentPort.postMessage({
    error: error.name === 'PasswordException' ? 'PDF 受密码保护，请先解密后上传。' : error.message,
  });
}
