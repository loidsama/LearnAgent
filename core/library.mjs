import { id, now } from './store.mjs';
import { queryTerms } from './retrieval.mjs';
import { terms } from './text.mjs';

// The caller writes the document and its complete index in the same transaction.
export function indexDocument(store, documentId, sourceId, chunks) {
  store.run('INSERT INTO library_files(documentId,sourceId) VALUES (?,?)', documentId, sourceId);
  const insertChunk = store.db.prepare(
    'INSERT INTO library_chunks(documentId,ordinal) VALUES (?,?)',
  );
  const indexTerms = store.db.prepare(
    'INSERT INTO library_terms(term,chunkId) SELECT value,? FROM json_each(?)',
  );
  for (const [ordinal, chunk] of chunks.entries()) {
    const row = insertChunk.run(documentId, ordinal);
    indexTerms.run(row.lastInsertRowid, JSON.stringify(terms(chunk.text)));
  }
}

function indexExistingProjectDocuments(store, projectId) {
  const missing = store.all(
    `SELECT d.id FROM documents d
    WHERE d.projectId=? AND d.mime NOT LIKE 'image/%'
      AND NOT EXISTS (SELECT 1 FROM library_files f WHERE f.documentId=d.id)`,
    projectId,
  );
  for (const { id } of missing) {
    store.transaction(() => {
      const doc = store.get(
        `SELECT chunks FROM documents WHERE id=? AND projectId=?
        AND NOT EXISTS (SELECT 1 FROM library_files WHERE documentId=?)`,
        id,
        projectId,
        id,
      );
      if (doc) indexDocument(store, id, id, JSON.parse(doc.chunks));
    });
  }
}

export function archiveDocument(store, { conversationId, projectId, id: sourceId }) {
  return store.transaction(() => {
    const conversation = store.conversation(conversationId);
    store.project(projectId);
    if (conversation.projectId && conversation.projectId !== projectId)
      throw new Error('项目会话只能将附件加入本项目知识库。');
    const source = store.get(
      'SELECT mime FROM documents WHERE id=? AND conversationId=?',
      sourceId,
      conversationId,
    );
    if (!source || source.mime.startsWith('image/')) throw new Error('请选择本会话的文字附件。');
    const submitted = store.get(
      `SELECT 1 FROM messages m, json_each(m.attachments) a
      WHERE m.conversationId=? AND m.role='user' AND a.value=? LIMIT 1`,
      conversationId,
      sourceId,
    );
    if (!submitted) throw new Error('请先将附件随消息发送，再加入知识库。');
    const existing = store.get(
      'SELECT d.id,d.projectId FROM library_files f JOIN documents d ON d.id=f.documentId WHERE sourceId=?',
      sourceId,
    );
    if (existing) {
      if (existing.projectId !== projectId) throw new Error('该附件已经加入其他项目知识库。');
      return existing.id;
    }
    const documentId = id();
    const { chunks } = store.get('SELECT chunks FROM documents WHERE id=?', sourceId);
    store.run(
      `INSERT INTO documents(id,projectId,name,mime,data,chunks,created)
      SELECT ?,?,name,mime,data,chunks,? FROM documents WHERE id=?`,
      documentId,
      projectId,
      now(),
      sourceId,
    );
    indexDocument(store, documentId, sourceId, JSON.parse(chunks));
    return documentId;
  });
}

export function libraryMatches(store, projectId, query, attached) {
  if (!projectId) return [];
  const keywords = queryTerms(query).map((item) => item.value);
  if (!keywords.length) return [];
  indexExistingProjectDocuments(store, projectId);
  const ids = JSON.stringify(attached.map((document) => document.id));
  const rows = store.all(
    `
    SELECT d.id,d.name,c.ordinal,json_extract(d.chunks,'$[' || c.ordinal || ']') AS chunk
    FROM library_chunks c JOIN library_files f ON f.documentId=c.documentId
    JOIN documents d ON d.id=f.documentId
    WHERE d.projectId=? AND c.id IN (
      SELECT chunkId FROM library_terms WHERE term IN (SELECT value FROM json_each(?))
    ) AND d.id NOT IN (SELECT value FROM json_each(?))
      AND f.sourceId NOT IN (SELECT value FROM json_each(?))
    ORDER BY d.id,c.ordinal`,
    projectId,
    JSON.stringify(keywords),
    ids,
    ids,
  );
  const files = new Map();
  for (const row of rows) {
    if (!files.has(row.id)) files.set(row.id, { id: row.id, name: row.name, chunks: [] });
    files.get(row.id).chunks.push(JSON.parse(row.chunk));
  }
  return [...files.values()];
}
