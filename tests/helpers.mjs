import { Store, id, now } from '../core/store.mjs';
import { ApplicationService } from '../core/service.mjs';
export const config = {
  name: '测试模型',
  baseUrl: 'http://127.0.0.1:9999/v1',
  model: 'test-model',
  contextWindow: 8192,
  outputTokens: 1024,
  vision: false,
  tools: false,
};
export function fixture(path = ':memory:', provider = {}) {
  const store = new Store(path);
  const vault = {
    encrypt: async (value) => `encrypted:${Buffer.from(value).toString('base64')}`,
    decrypt: async (value) => Buffer.from(value.slice(10), 'base64').toString(),
  };
  const service = new ApplicationService(store, vault, provider);
  const p1 = service.command('createProject', { name: '数学' }),
    p2 = service.command('createProject', { name: '英语' });
  const c1 = service.command('createConversation', { projectId: p1 }),
    c2 = service.command('createConversation', { projectId: p1 }),
    c3 = service.command('createConversation', { projectId: p2 }),
    ordinary = service.command('createConversation');
  return { store, service, p1, p2, c1, c2, c3, ordinary };
}
export function message(store, cid, content, role = 'user', attachments = []) {
  const mid = id();
  store.run(
    'INSERT INTO messages(id,conversationId,role,content,status,attachments,created) VALUES (?,?,?,?,?,?,?)',
    mid,
    cid,
    role,
    content,
    'complete',
    JSON.stringify(attachments),
    now(),
  );
  return mid;
}
export const doc = (name, text) => ({
  name,
  mime: 'text/plain',
  data: null,
  chunks: [{ location: '正文 · 段 1', text }],
});
export async function until(fn, timeout = 4000) {
  const start = Date.now();
  while (!fn()) {
    if (Date.now() - start > timeout) throw new Error('等待测试结果超时');
    await new Promise((r) => setTimeout(r, 10));
  }
}
