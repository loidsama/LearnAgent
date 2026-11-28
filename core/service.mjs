import { archiveDocument, indexDocument } from './library.mjs';
import { id, now } from './store.mjs';
import { validateProvider } from './provider.mjs';
import { scopedDocuments, topicKey } from './context.mjs';
import { recallConfig, saveRecallSettings } from './retrieval.mjs';
import { studyCommands, studyCommand } from './study.mjs';

const required = (value, label) => {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`请填写${label}。`);
  return value.trim();
};
const UI_DEFAULTS = {
  floatingBall: true,
  floatingWidth: 420,
  floatingOutputHeight: 280,
  floatingInputHeight: 180,
  floatingX: null,
  floatingY: null,
};
const FLOATING_BALL_ROW = 56 + 8 * 2;
const clamp = (value, min, max) => Math.min(max, Math.max(min, Math.round(Number(value))));
const finiteOrNull = (value) => (Number.isFinite(value) ? Math.round(value) : null);
export class ApplicationService {
  constructor(store, vault, provider) {
    this.store = store;
    this.vault = vault;
    this.provider = provider;
    this.onInvalidate = () => {};
    this.onChange = () => {};
  }
  uiSettings() {
    const s = this.store;
    // Older installs stored one total height; derive a reasonable split once so
    // users keep a similar layout after the two-height setting is introduced.
    const legacyHeight = Number(s.setting('floatingHeight', NaN));
    const outputFallback = Number.isFinite(legacyHeight)
      ? clamp(legacyHeight - FLOATING_BALL_ROW - UI_DEFAULTS.floatingInputHeight, 160, 640)
      : UI_DEFAULTS.floatingOutputHeight;
    return {
      floatingBall: !!s.setting('floatingBall', UI_DEFAULTS.floatingBall),
      floatingWidth: clamp(s.setting('floatingWidth', UI_DEFAULTS.floatingWidth), 320, 720),
      floatingOutputHeight: clamp(s.setting('floatingOutputHeight', outputFallback), 160, 640),
      floatingInputHeight: clamp(
        s.setting('floatingInputHeight', UI_DEFAULTS.floatingInputHeight),
        140,
        400,
      ),
      floatingX: finiteOrNull(s.setting('floatingX', UI_DEFAULTS.floatingX)),
      floatingY: finiteOrNull(s.setting('floatingY', UI_DEFAULTS.floatingY)),
    };
  }
  saveUiSettings(patch = {}) {
    const s = this.store;
    s.transaction(() => {
      if (patch.floatingBall !== undefined) {
        if (typeof patch.floatingBall !== 'boolean') throw new Error('悬浮球开关无效。');
        s.setSetting('floatingBall', patch.floatingBall);
      }
      for (const [key, min, max] of [
        ['floatingWidth', 320, 720],
        ['floatingOutputHeight', 160, 640],
        ['floatingInputHeight', 140, 400],
      ]) {
        if (patch[key] === undefined) continue;
        const value = Number(patch[key]);
        if (!Number.isFinite(value)) throw new Error('悬浮球尺寸无效。');
        s.setSetting(key, clamp(value, min, max));
      }
      if (patch.floatingX !== undefined || patch.floatingY !== undefined) {
        const current = this.uiSettings();
        const read = (value, fallback) => {
          if (value === undefined) return fallback;
          if (value === null) return null;
          const number = finiteOrNull(Number(value));
          if (number === null) throw new Error('悬浮球位置无效。');
          return number;
        };
        s.setSetting('floatingX', read(patch.floatingX, current.floatingX));
        s.setSetting('floatingY', read(patch.floatingY, current.floatingY));
      }
    });
    const value = this.uiSettings();
    this.onChange({ ui: true, value });
    return value;
  }
  snapshot() {
    const s = this.store;
    const ui = this.uiSettings();
    return {
      projects: s.all('SELECT * FROM projects ORDER BY created'),
      conversations: s.all('SELECT * FROM conversations ORDER BY updated DESC'),
      providers: s.all(
        "SELECT id,name,baseUrl,model,vision,tools,contextWindow,outputTokens,outputParameter,(secret != '') AS hasKey FROM providers ORDER BY rowid",
      ),
      settings: {
        personalMemory: s.setting('personalMemory', false),
        memoryWriting: s.setting('memoryWriting', true),
        activeProvider: s.setting('activeProvider', null),
        recall: recallConfig(s),
      },
      ui: {
        floatingBall: ui.floatingBall,
        floatingWidth: ui.floatingWidth,
        floatingOutputHeight: ui.floatingOutputHeight,
        floatingInputHeight: ui.floatingInputHeight,
      },
    };
  }
  detail(cid) {
    const s = this.store;
    const c = s.conversation(cid);
    const documents = s.all(
      `SELECT d.id,d.projectId,d.conversationId,d.name,d.mime,d.created,
        length(d.data) AS size, (d.data IS NOT NULL) AS hasSource,
        (d.projectId IS NOT NULL AND d.mime NOT LIKE 'image/%') AS inLibrary,
        EXISTS(SELECT 1 FROM library_files WHERE sourceId=d.id) AS archived
        FROM documents d WHERE conversationId=? OR projectId=? ORDER BY created`,
      cid,
      c.projectId,
    );
    return { conversation: c, messages: s.messages(cid, { includeContext: 'compact' }), documents };
  }
  providerConfig(pid) {
    const p = this.store.get(
      'SELECT * FROM providers WHERE id=?',
      pid ?? this.store.setting('activeProvider', ''),
    );
    if (!p) throw new Error('请先在设置中添加模型服务并选择模型。');
    return p;
  }
  async secret(config) {
    return config.secret ? this.vault.decrypt(config.secret) : '';
  }
  #prepareProviderEdit(input) {
    const p = validateProvider({
      ...input,
      contextWindow: Number(input.contextWindow),
      outputTokens: Number(input.outputTokens),
    });
    const existing = p.id ? this.providerConfig(p.id) : null;
    const apiKey = p.clearKey ? '' : p.apiKey?.trim() || '';
    const retained = p.clearKey || apiKey ? null : existing;
    if (retained?.secret && retained.baseUrl !== p.baseUrl)
      throw new Error('API 基地址已更改。请填写新地址的密钥，或勾选移除已保存的密钥。');
    return { p, existing, apiKey, retained };
  }
  async saveProvider(input) {
    const s = this.store;
    const { p, existing, apiKey, retained } = this.#prepareProviderEdit(input);
    const secret = apiKey ? await this.vault.encrypt(apiKey) : (retained?.secret ?? '');
    const pid = existing?.id ?? id();
    s.transaction(() => {
      if (
        existing &&
        JSON.stringify(s.get('SELECT * FROM providers WHERE id=?', pid)) !==
          JSON.stringify(existing)
      )
        throw new Error('模型配置已修改或删除，请刷新后重试。');
      s.run(
        `INSERT INTO providers(id,name,baseUrl,model,vision,tools,contextWindow,outputTokens,secret,outputParameter)
        VALUES (?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET
        name=excluded.name,baseUrl=excluded.baseUrl,model=excluded.model,vision=excluded.vision,
        tools=excluded.tools,contextWindow=excluded.contextWindow,outputTokens=excluded.outputTokens,
        secret=excluded.secret,outputParameter=excluded.outputParameter`,
        pid,
        p.name.trim(),
        p.baseUrl,
        p.model.trim(),
        Number(!!p.vision),
        Number(!!p.tools),
        p.contextWindow,
        p.outputTokens,
        secret,
        p.outputParameter,
      );
      if (!s.setting('activeProvider', null)) s.setSetting('activeProvider', pid);
    });
    this.onInvalidate({ providerId: pid });
    this.onChange({ providerId: pid });
    return pid;
  }
  async testProvider(input) {
    const { p, apiKey, retained } = this.#prepareProviderEdit(input);
    const secret = apiKey || (retained ? await this.secret(retained) : '');
    return this.provider.test(p, secret);
  }
  saveMemory(input, saveRelated) {
    const s = this.store;
    if (!s.setting('memoryWriting', true))
      throw new Error('记忆写入已关闭；可在记忆管理中重新启用。');
    const projectId = input.projectId || null;
    if (projectId) s.project(projectId);
    const topic = required(input.topic, '记忆主题'),
      content = required(input.content, '记忆内容');
    const normalized = topicKey(topic);
    const existing = input.id ? s.get('SELECT * FROM memories WHERE id=?', input.id) : null;
    if (input.id && !existing) throw new Error('该记忆已删除，请刷新后重试。');
    if (existing && existing.projectId !== projectId)
      throw new Error('不能通过编辑改变记忆归属，请在目标范围主动新建。');
    const conflict = s.get(
      'SELECT * FROM memories WHERE projectId IS ? AND normalizedTopic=?',
      projectId,
      normalized,
    );
    if (conflict && conflict.id !== input.id)
      throw new Error('该范围已有同主题记忆，请编辑现有条目以明确替换旧内容。');
    let expires = input.expires || null;
    if (expires) {
      if (Number.isNaN(Date.parse(expires))) throw new Error('过期日期无效。');
      expires = new Date(expires).toISOString();
    }
    const mid = existing?.id ?? id();
    s.transaction(() => {
      s.run(
        `INSERT INTO memories(id,projectId,topic,normalizedTopic,content,expires,created,updated)
        VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET
       topic=excluded.topic, normalizedTopic=excluded.normalizedTopic, content=excluded.content,
       expires=excluded.expires, updated=excluded.updated`,
        mid,
        projectId,
        topic,
        normalized,
        content,
        expires,
        existing?.created ?? now(),
        now(),
      );
      saveRelated?.(mid);
    });
    this.onInvalidate({ memoryProjectId: projectId });
    this.onChange({ memoryProjectId: projectId, memoryId: mid });
    return mid;
  }
  addDocument(scope, parsed) {
    const projectId = scope.projectId || null,
      conversationId = scope.conversationId || null;
    if (!!projectId === !!conversationId) throw new Error('资料必须属于一个项目或会话。');
    if (projectId) this.store.project(projectId);
    else this.store.conversation(conversationId);
    const docId = id();
    this.store.transaction(() => {
      this.store.run(
        'INSERT INTO documents VALUES (?,?,?,?,?,?,?,?)',
        docId,
        projectId,
        conversationId,
        parsed.name,
        parsed.mime,
        parsed.data ? Buffer.from(parsed.data) : null,
        JSON.stringify(parsed.chunks),
        now(),
      );
      if (projectId && !parsed.mime.startsWith('image/'))
        indexDocument(this.store, docId, docId, parsed.chunks);
    });
    this.onChange({ documentId: docId, projectId, conversationId });
    return docId;
  }
  document(cid, docId) {
    const [doc] = scopedDocuments(this.store, cid, [docId]);
    if (doc.mime.startsWith('image/')) {
      const { id, name, mime, chunks, image } = this.documentPreview({
        conversationId: cid,
        id: docId,
      });
      return { id, name, mime, chunks, image };
    }
    const { id, name, mime, chunks } = doc;
    return { id, name, mime, chunks, image: null };
  }
  // A document is reachable from its own conversation or from the project it belongs to
  // (including attachments uploaded inside that project's conversations).
  documentWhere({ conversationId, projectId } = {}) {
    const s = this.store;
    if (conversationId) {
      const conversation = s.conversation(conversationId);
      return {
        where: '(d.conversationId=? OR d.projectId=?)',
        params: [conversation.id, conversation.projectId],
      };
    }
    if (projectId) {
      s.project(projectId);
      return {
        where:
          '(d.projectId=? OR d.conversationId IN (SELECT id FROM conversations WHERE projectId=?))',
        params: [projectId, projectId],
      };
    }
    throw new Error('请指定资料所属的会话或项目。');
  }
  documentOutline(args = {}) {
    const { where, params } = this.documentWhere(args);
    const row = this.store.get(
      `SELECT d.id,d.projectId,d.conversationId,d.name,d.mime,d.chunks,d.created,
        length(d.data) AS size, (d.data IS NOT NULL) AS hasSource
        FROM documents d WHERE d.id=? AND ${where}`,
      args.id,
      ...params,
    );
    if (!row) throw new Error('资料不可用或不属于当前项目，请刷新后重试。');
    return {
      ...row,
      size: row.size ?? 0,
      hasSource: !!row.hasSource,
      chunks: JSON.parse(row.chunks),
    };
  }
  // Returns the original bytes so the renderer can show the file itself instead of
  // only the parsed slices. Images keep using a data URL; PDF and text get raw bytes.
  documentPreview(args = {}) {
    const { where, params } = this.documentWhere(args);
    const row = this.store.get(
      `SELECT d.id,d.projectId,d.conversationId,d.name,d.mime,d.chunks,d.created,d.data
        FROM documents d WHERE d.id=? AND ${where}`,
      args.id,
      ...params,
    );
    if (!row) throw new Error('资料不可用或不属于当前项目，请刷新后重试。');
    const image = row.mime.startsWith('image/');
    return {
      id: row.id,
      projectId: row.projectId,
      conversationId: row.conversationId,
      name: row.name,
      mime: row.mime,
      created: row.created,
      chunks: JSON.parse(row.chunks),
      size: row.data ? row.data.length : 0,
      hasSource: !!row.data,
      image:
        image && row.data
          ? `data:${row.mime};base64,${Buffer.from(row.data).toString('base64')}`
          : null,
      data: !image && row.data ? Buffer.from(row.data) : null,
    };
  }
  projectMaterials(projectId) {
    const s = this.store;
    s.project(projectId);
    // A session attachment and its library copy are one source file; the copy is listed.
    const rows = s.all(
      `SELECT d.id,d.projectId,d.conversationId,d.name,d.mime,d.created,
        length(d.data) AS size, (d.data IS NOT NULL) AS hasSource,
        json_array_length(d.chunks) AS chunkCount,
        c.name AS conversationName,
        EXISTS(SELECT 1 FROM library_files f WHERE f.documentId=d.id) AS inLibrary,
        EXISTS(SELECT 1 FROM library_files f WHERE f.sourceId=d.id AND f.documentId!=d.id) AS archived
        FROM documents d LEFT JOIN conversations c ON c.id=d.conversationId
        WHERE (d.projectId=? OR d.conversationId IN (SELECT id FROM conversations WHERE projectId=?))
          AND NOT (d.conversationId IS NOT NULL AND EXISTS(
            SELECT 1 FROM library_files f JOIN documents copy ON copy.id=f.documentId
            WHERE f.sourceId=d.id AND copy.id!=d.id AND copy.projectId=?))
        ORDER BY d.created DESC`,
      projectId,
      projectId,
      projectId,
    );
    return rows.map((row) => ({
      ...row,
      size: row.size ?? 0,
      hasSource: !!row.hasSource,
      inLibrary: !!row.inLibrary,
      archived: !!row.archived,
      scope: row.projectId ? 'project' : 'conversation',
    }));
  }
  command(action, args = {}) {
    const s = this.store;
    if (studyCommands.includes(action)) return studyCommand(this, action, args);
    switch (action) {
      case 'snapshot':
        return this.snapshot();
      case 'uiSettings':
        return args && Object.keys(args).length ? this.saveUiSettings(args) : this.uiSettings();
      case 'floatingPosition':
        return this.saveUiSettings({
          floatingX: args.x ?? null,
          floatingY: args.y ?? null,
        });
      case 'detail':
        return this.detail(args.id);
      case 'createProject': {
        const pid = id();
        s.run(
          'INSERT INTO projects (id,name,instructions,allowPersonal,created) VALUES (?,?,?,?,?)',
          pid,
          required(args.name, '项目名称'),
          args.instructions ?? '',
          Number(!!args.allowPersonal),
          now(),
        );
        this.onChange({ projectId: pid });
        return pid;
      }
      case 'editProject': {
        s.project(args.id);
        const name = required(args.name, '项目名称');
        s.run(
          'UPDATE projects SET name=?,instructions=?,allowPersonal=? WHERE id=?',
          name,
          args.instructions ?? '',
          Number(!!args.allowPersonal),
          args.id,
        );
        this.onInvalidate({ projectId: args.id });
        this.onChange({ projectId: args.id });
        return;
      }
      case 'deleteProject':
        s.project(args.id);
        s.run('DELETE FROM projects WHERE id=?', args.id);
        this.onInvalidate({ projectId: args.id });
        this.onChange({ projectId: args.id });
        return;
      case 'createConversation': {
        if (args.projectId) s.project(args.projectId);
        const cid = id();
        s.run(
          'INSERT INTO conversations (id,projectId,name,created,updated) VALUES (?,?,?,?,?)',
          cid,
          args.projectId || null,
          args.name?.trim() || '新对话',
          now(),
          now(),
        );
        this.onChange({ conversationId: cid, projectId: args.projectId || null });
        return cid;
      }
      case 'renameConversation':
        s.conversation(args.id);
        s.run(
          'UPDATE conversations SET name=?,updated=? WHERE id=?',
          required(args.name, '会话名称'),
          now(),
          args.id,
        );
        this.onChange({ conversationId: args.id });
        return;
      case 'conversationMemory': {
        const current = s.conversation(args.id);
        const personal = Number(
          args.personalMemory === undefined ? current.personalMemory : !!args.personalMemory,
        );
        const project = Number(
          args.projectMemory === undefined ? current.projectMemory : !!args.projectMemory,
        );
        if (personal === current.personalMemory && project === current.projectMemory) return;
        s.run(
          'UPDATE conversations SET personalMemory=?,projectMemory=? WHERE id=?',
          personal,
          project,
          args.id,
        );
        this.onInvalidate({ conversationId: args.id });
        this.onChange({ conversationId: args.id });
        return;
      }
      case 'deleteConversation':
        s.conversation(args.id);
        s.run('DELETE FROM conversations WHERE id=?', args.id);
        this.onInvalidate({ conversationId: args.id });
        this.onChange({ conversationId: args.id });
        return;
      case 'settings': {
        const personalChanged =
          args.personalMemory !== undefined &&
          !!args.personalMemory !== s.setting('personalMemory', false);
        const writingChanged =
          args.memoryWriting !== undefined &&
          !!args.memoryWriting !== s.setting('memoryWriting', true);
        const providerChanged =
          args.activeProvider !== undefined &&
          args.activeProvider !== s.setting('activeProvider', null);
        s.transaction(() => {
          if (providerChanged) this.providerConfig(args.activeProvider);
          if (args.recall !== undefined) saveRecallSettings(s, args.recall);
          if (personalChanged) s.setSetting('personalMemory', !!args.personalMemory);
          if (writingChanged) s.setSetting('memoryWriting', !!args.memoryWriting);
          if (providerChanged) s.setSetting('activeProvider', args.activeProvider);
        });
        if (providerChanged) this.onInvalidate();
        else {
          if (personalChanged) this.onInvalidate({ personalMemory: true });
          if (writingChanged) this.onInvalidate({ memoryWriting: true });
        }
        this.onChange({ settings: true });
        return;
      }
      case 'saveProvider':
        return this.saveProvider(args);
      case 'testProvider':
        return this.testProvider(args);
      case 'deleteProvider': {
        s.transaction(() => {
          s.run('DELETE FROM providers WHERE id=?', args.id);
          if (s.setting('activeProvider', null) === args.id)
            s.setSetting('activeProvider', s.get('SELECT id FROM providers LIMIT 1')?.id ?? null);
        });
        this.onInvalidate({ providerId: args.id });
        this.onChange({ providerId: args.id });
        return;
      }
      case 'memories': {
        if (args.projectId) s.project(args.projectId);
        return s.all(
          'SELECT * FROM memories WHERE projectId IS ? ORDER BY updated DESC',
          args.projectId || null,
        );
      }
      case 'saveMemory':
        return this.saveMemory(args);
      case 'deleteMemory': {
        const projectId = args.projectId || null;
        const result = s.run(
          'DELETE FROM memories WHERE id=? AND projectId IS ?',
          args.id,
          projectId,
        );
        if (result.changes) {
          this.onInvalidate({ memoryProjectId: projectId });
          this.onChange({ memoryProjectId: projectId, memoryId: args.id });
        }
        return;
      }
      case 'document':
        return this.document(args.conversationId, args.id);
      case 'documentOutline':
        return this.documentOutline(args);
      case 'documentPreview':
        return this.documentPreview(args);
      case 'projectMaterials':
        return this.projectMaterials(args.projectId);
      case 'deleteProjectDocument': {
        const { where, params } = this.documentWhere({ projectId: args.projectId });
        const row = this.store.get(
          `SELECT d.id FROM documents d WHERE d.id=? AND ${where}`,
          args.id,
          ...params,
        );
        if (!row) throw new Error('资料不可用或不属于当前项目，请刷新后重试。');
        s.run('DELETE FROM documents WHERE id=?', args.id);
        this.onInvalidate({ documentId: args.id });
        this.onChange({ documentId: args.id, projectId: args.projectId });
        return;
      }
      case 'archiveDocument': {
        const result = archiveDocument(s, args);
        this.onChange({ projectId: args.projectId, conversationId: args.conversationId });
        return result;
      }
      case 'deleteDocument': {
        scopedDocuments(s, args.conversationId, [args.id], { metadataOnly: true });
        s.run('DELETE FROM documents WHERE id=?', args.id);
        this.onInvalidate({ documentId: args.id });
        this.onChange({ documentId: args.id, conversationId: args.conversationId });
        return;
      }
      default:
        throw new Error('不支持的操作。');
    }
  }
}
