import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';

export const id = () => randomUUID();
export const now = () => new Date().toISOString();
export const SCHEMA_VERSION = 6;

const compactContext = `json_remove(context,'$.recallDebug.memory.candidates','$.recallDebug.materials.candidates') AS context`;
export class Store {
  constructor(path, { recoverMessages = true } = {}) {
    this.db = new DatabaseSync(path);
    try {
      this.db.exec('PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON;');
      if (this.get('PRAGMA user_version').user_version > SCHEMA_VERSION)
        throw new Error('数据由更新版本应用创建，请使用较新版本打开，原始数据未修改。');
      this.db.exec('PRAGMA journal_mode=WAL');
      if (this.get('PRAGMA user_version').user_version < SCHEMA_VERSION) {
        try {
          this.transaction(() => this.#migrate());
        } catch (error) {
          throw new Error('数据库升级失败。请保留数据目录，检查磁盘、备份和数据库完整性后重试。', {
            cause: error,
          });
        }
      }
      if (recoverMessages)
        this.run(
          `UPDATE messages SET status='interrupted', context=json_set(COALESCE(context,'{}'),
            '$.error', '上次生成因应用退出或中断结束，已保留收到的内容。', '$.errorCode', 'interrupted')
           WHERE status='streaming'`,
        );
    } catch (error) {
      this.db.close();
      throw error;
    }
  }
  #migrate() {
    const version = this.get('PRAGMA user_version').user_version;
    if (version === SCHEMA_VERSION) return;
    if (version > SCHEMA_VERSION) throw new Error('数据库版本已更新。');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS projects (id TEXT PRIMARY KEY, name TEXT NOT NULL, instructions TEXT NOT NULL DEFAULT '', allowPersonal INTEGER NOT NULL DEFAULT 0, created TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS conversations (id TEXT PRIMARY KEY, projectId TEXT REFERENCES projects(id) ON DELETE CASCADE, name TEXT NOT NULL, personalMemory INTEGER NOT NULL DEFAULT 0, projectMemory INTEGER NOT NULL DEFAULT 1, created TEXT NOT NULL, updated TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS messages (id TEXT PRIMARY KEY, conversationId TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE, role TEXT NOT NULL, content TEXT NOT NULL, status TEXT NOT NULL, model TEXT, attachments TEXT NOT NULL DEFAULT '[]', context TEXT, created TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS memories (id TEXT PRIMARY KEY, projectId TEXT REFERENCES projects(id) ON DELETE CASCADE, topic TEXT NOT NULL, normalizedTopic TEXT NOT NULL, content TEXT NOT NULL, expires TEXT, created TEXT NOT NULL, updated TEXT NOT NULL);
      CREATE UNIQUE INDEX IF NOT EXISTS memory_topic ON memories(COALESCE(projectId, ''), normalizedTopic);
      CREATE INDEX IF NOT EXISTS memories_scope_updated ON memories(projectId, updated DESC);
      CREATE INDEX IF NOT EXISTS messages_conversation ON messages(conversationId);
      CREATE TABLE IF NOT EXISTS documents (id TEXT PRIMARY KEY, projectId TEXT REFERENCES projects(id) ON DELETE CASCADE, conversationId TEXT REFERENCES conversations(id) ON DELETE CASCADE, name TEXT NOT NULL, mime TEXT NOT NULL, data BLOB, chunks TEXT NOT NULL, created TEXT NOT NULL, CHECK ((projectId IS NULL) != (conversationId IS NULL)));
      CREATE TABLE IF NOT EXISTS providers (id TEXT PRIMARY KEY, name TEXT NOT NULL, baseUrl TEXT NOT NULL, model TEXT NOT NULL, vision INTEGER NOT NULL, tools INTEGER NOT NULL, contextWindow INTEGER NOT NULL, outputTokens INTEGER NOT NULL, secret TEXT NOT NULL DEFAULT '');
      CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);`);
    if (
      !this.all('PRAGMA table_info(providers)').some((column) => column.name === 'outputParameter')
    )
      this.db.exec(
        "ALTER TABLE providers ADD COLUMN outputParameter TEXT NOT NULL DEFAULT 'max_tokens'",
      );
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS library_files (
        documentId TEXT PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,
        sourceId TEXT NOT NULL, UNIQUE(sourceId)
      );
      CREATE TABLE IF NOT EXISTS library_chunks (
        id INTEGER PRIMARY KEY, documentId TEXT NOT NULL REFERENCES library_files(documentId) ON DELETE CASCADE,
        ordinal INTEGER NOT NULL, UNIQUE(documentId, ordinal)
      );
      CREATE TABLE IF NOT EXISTS library_terms (
        term TEXT NOT NULL, chunkId INTEGER NOT NULL REFERENCES library_chunks(id) ON DELETE CASCADE,
        PRIMARY KEY(term, chunkId)
      ) WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS library_terms_chunk ON library_terms(chunkId);
      CREATE TABLE IF NOT EXISTS study_cards (
        memoryId TEXT PRIMARY KEY REFERENCES memories(id) ON DELETE CASCADE,
        kind TEXT NOT NULL, topics TEXT NOT NULL,
        messageId TEXT REFERENCES messages(id) ON DELETE SET NULL,
        documentId TEXT REFERENCES documents(id) ON DELETE SET NULL,
        domain TEXT
      );
      CREATE TABLE IF NOT EXISTS study_topic_links (
        projectId TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        a TEXT NOT NULL, b TEXT NOT NULL, kind TEXT NOT NULL,
        weight REAL NOT NULL DEFAULT 1,
        PRIMARY KEY(projectId, a, b)
      );
      CREATE TABLE IF NOT EXISTS study_quizzes (
        id TEXT PRIMARY KEY, projectId TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        questions TEXT NOT NULL, submission TEXT, created TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS study_quizzes_project ON study_quizzes(projectId, created);
      CREATE TABLE IF NOT EXISTS study_document_topics (
        documentId TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
        ordinal INTEGER NOT NULL, topics TEXT NOT NULL, transcript TEXT NOT NULL,
        PRIMARY KEY(documentId, ordinal)
      );
    `);
    // 旧库补列：领域只影响知识图谱分组，缺失时按未归类处理。
    if (!this.all('PRAGMA table_info(study_cards)').some((c) => c.name === 'domain'))
      this.db.exec('ALTER TABLE study_cards ADD COLUMN domain TEXT');
    if (version < 5) {
      this.db.exec(`
        ALTER TABLE study_cards ADD COLUMN cause TEXT NOT NULL DEFAULT '';
        ALTER TABLE study_cards ADD COLUMN resolved INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE study_cards ADD COLUMN isExample INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE study_topic_links ADD COLUMN reason TEXT NOT NULL DEFAULT '';
        UPDATE study_cards SET isExample=1 WHERE EXISTS (
          SELECT 1 FROM memories m LEFT JOIN messages msg ON msg.id=study_cards.messageId
          LEFT JOIN conversations c ON c.id=msg.conversationId
          WHERE m.id=study_cards.memoryId AND (
            m.content LIKE '【示例】%' OR
            (c.name LIKE '示例研习 · %' AND msg.created=m.created AND msg.role='user')
          )
        );
      `);
    }
    if (!this.all('PRAGMA table_info(messages)').some((c) => c.name === 'requestId'))
      this.db.exec('ALTER TABLE messages ADD COLUMN requestId TEXT');
    this.db.exec(`
      CREATE UNIQUE INDEX IF NOT EXISTS messages_request ON messages(conversationId,requestId) WHERE requestId IS NOT NULL;
      CREATE INDEX IF NOT EXISTS messages_latest_user ON messages(conversationId) WHERE role='user';
      CREATE INDEX IF NOT EXISTS messages_streaming ON messages(status) WHERE status='streaming';
      CREATE INDEX IF NOT EXISTS conversations_project ON conversations(projectId);
      CREATE INDEX IF NOT EXISTS documents_conversation ON documents(conversationId);
      CREATE INDEX IF NOT EXISTS documents_project ON documents(projectId);
      CREATE INDEX IF NOT EXISTS study_cards_message ON study_cards(messageId);
      CREATE INDEX IF NOT EXISTS study_cards_document ON study_cards(documentId);
    `);
    if (this.get('PRAGMA foreign_key_check')) throw new Error('旧数据库存在无效外键引用。');
    this.db.exec(`PRAGMA user_version=${SCHEMA_VERSION}`);
  }
  run(sql, ...args) {
    return this.db.prepare(sql).run(...args);
  }
  get(sql, ...args) {
    return this.db.prepare(sql).get(...args);
  }
  all(sql, ...args) {
    return this.db.prepare(sql).all(...args);
  }
  transaction(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (e) {
      if (this.db.isTransaction) this.db.exec('ROLLBACK');
      throw e;
    }
  }
  setting(key, fallback) {
    const row = this.get('SELECT value FROM settings WHERE key=?', key);
    return row ? JSON.parse(row.value) : fallback;
  }
  setSetting(key, value) {
    this.run('INSERT OR REPLACE INTO settings VALUES (?,?)', key, JSON.stringify(value));
  }
  conversation(cid) {
    const c = this.get('SELECT * FROM conversations WHERE id=?', cid);
    if (!c) throw new Error('会话已不存在，请重新选择。');
    return c;
  }
  project(pid) {
    const p = this.get('SELECT * FROM projects WHERE id=?', pid);
    if (!p) throw new Error('项目已不存在。');
    return p;
  }
  messages(cid, { includeContext = true, forPrompt = false } = {}) {
    this.conversation(cid);
    const fields = includeContext
      ? `id,conversationId,role,content,status,model,attachments,created,${includeContext === 'compact' ? compactContext : 'context'}`
      : 'id,role,content,status,attachments';
    const filter = forPrompt
      ? "AND (role='user' OR (role='assistant' AND status IN ('complete','stopped','interrupted','error') AND content!=''))"
      : '';
    return this.all(
      `SELECT ${fields} FROM messages WHERE conversationId=? ${filter} ORDER BY rowid`,
      cid,
    ).map((m) => ({
      ...m,
      attachments: JSON.parse(m.attachments),
      ...(includeContext && { context: m.context ? JSON.parse(m.context) : null }),
    }));
  }
  messageContext(cid, mid) {
    const message = this.get(
      'SELECT context FROM messages WHERE conversationId=? AND id=?',
      cid,
      mid,
    );
    if (!message) throw new Error('当前会话中没有这条消息。');
    return message.context ? JSON.parse(message.context) : null;
  }
  close() {
    this.db.close();
  }
}
