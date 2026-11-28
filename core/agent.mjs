import { id, now } from './store.mjs';
import {
  buildContext,
  scopedDocuments,
  estimate,
  messageCost,
  allowedMemories,
  topicKey,
} from './context.mjs';
import { libraryMatches } from './library.mjs';
import { documentExcerpts, recallConfig } from './retrieval.mjs';
import { GenerationError, MAX_TOOL_CALLS_PER_ROUND } from './provider.mjs';

const MAX_TOOL_ROUNDS = 4;
const MAX_TOOL_CALLS = 8;
const MAX_TOOL_FAILURES = 2;
const RUN_TIMEOUT_MS = 300_000;
const CHECKPOINT_MS = 200;

const searchTool = {
  type: 'function',
  function: {
    name: 'search_materials',
    description: '搜索当前会话已提交或选中的资料，以及本项目知识库中的文字资料。',
    parameters: {
      type: 'object',
      properties: { query: { type: 'string', maxLength: 500 } },
      required: ['query'],
      additionalProperties: false,
    },
  },
};
const memoryTool = {
  type: 'function',
  function: {
    name: 'propose_memory',
    description: '仅在用户明确要求记住信息时提出记忆草稿，必须等待用户在界面确认，不能直接保存。',
    parameters: {
      type: 'object',
      properties: {
        topic: { type: 'string', maxLength: 200 },
        content: { type: 'string', maxLength: 4000 },
      },
      required: ['topic', 'content'],
      additionalProperties: false,
    },
  },
};
const forgetTool = {
  type: 'function',
  function: {
    name: 'propose_forget_memory',
    description:
      '用户要求不再记住某项信息时，按当前可用记忆的精确主题提出删除建议。用户必须确认删除；不能清除历史记录。',
    parameters: {
      type: 'object',
      properties: { topic: { type: 'string', maxLength: 200 } },
      required: ['topic'],
      additionalProperties: false,
    },
  },
};
const parseToolArgs = (call, schema) => {
  if (!schema || typeof call.function?.arguments !== 'string') return null;
  let args;
  try {
    args = JSON.parse(call.function.arguments);
  } catch {
    return null;
  }
  if (!args || typeof args !== 'object' || Array.isArray(args)) return null;
  const fields = Object.entries(schema.properties);
  if (Object.keys(args).length !== fields.length) return null;
  const values = fields.map(([key, { maxLength }]) => {
    const value = Object.hasOwn(args, key) && typeof args[key] === 'string' ? args[key].trim() : '';
    return value && value.length <= maxLength ? [key, value] : null;
  });
  return values.includes(null) ? null : Object.fromEntries(values);
};
const toolSignature = (name, args) =>
  JSON.stringify([
    name,
    args.query?.normalize('NFKC').toLowerCase().replace(/\s+/g, ' '),
    args.topic && topicKey(args.topic),
    args.content?.normalize('NFKC'),
  ]);
const stopReason = (code, message) => new GenerationError(code, message);
const accessChanged = () =>
  stopReason('access_changed', '会话权限、资料或模型配置已变更，已停止并保留收到的内容。');
const contextSummary = (policy) => ({
  ...policy,
  recallDebug: policy.recallDebug && {
    ...policy.recallDebug,
    memory: { ...policy.recallDebug.memory, candidates: undefined },
    materials: { ...policy.recallDebug.materials, candidates: undefined },
  },
});

function affected(scope, cid, state) {
  const policy = state.context?.policy ?? state.policy;
  return (
    !scope ||
    scope.conversationId === cid ||
    (scope.projectId && scope.projectId === state.projectId) ||
    (scope.providerId && scope.providerId === state.providerId) ||
    (scope.documentId &&
      (state.context?.documents.some((d) => d.id === scope.documentId) ||
        state.documentIds?.includes(scope.documentId) ||
        policy?.sources?.some((s) => s.documentId === scope.documentId))) ||
    (scope.personalMemory && state.personalEligible) ||
    (scope.memoryWriting && state.toolsEnabled) ||
    (Object.hasOwn(scope, 'memoryProjectId') &&
      (scope.memoryProjectId === null
        ? policy?.personal
        : scope.memoryProjectId === state.projectId && policy?.project))
  );
}
const sanitizeMessages = (messages) =>
  messages.map((message) => ({
    role: message.role,
    cost: messageCost(message) + estimate(message.tool_calls ?? ''),
    ...(message.tool_calls ? { tool_calls: message.tool_calls } : {}),
    ...(message.tool_call_id ? { tool_call_id: message.tool_call_id } : {}),
    content: Array.isArray(message.content)
      ? message.content.map((part) =>
          part.type === 'image_url'
            ? {
                type: 'image_url',
                text: `[图片已省略：base64 ${String(part.image_url?.url ?? '').length} 字符]`,
              }
            : { type: part.type, text: part.text ?? '' },
        )
      : message.content,
  }));

export class Agent {
  constructor(service, emit) {
    this.service = service;
    this.store = service.store;
    this.emit = emit;
    this.runs = new Map();
    // Last assembled prompt per conversation, for the in-app context inspector.
    this.lastContexts = new Map();
    service.onInvalidate = (scope) => this.invalidate(scope);
  }
  cancel(cid) {
    this.runs.get(cid)?.controller.abort(stopReason('cancelled', '已手动停止，已保留收到的内容。'));
  }
  cancelAll() {
    for (const cid of this.runs.keys()) this.cancel(cid);
  }
  shutdown() {
    for (const run of this.runs.values()) {
      run.controller.abort(stopReason('interrupted', '应用已退出，已保留收到的内容。'));
      run.checkpoint?.();
    }
  }
  debug(conversationId) {
    return this.lastContexts.get(conversationId) ?? null;
  }
  rememberContext(conversationId, run, messages, policy, config) {
    this.lastContexts.set(conversationId, {
      conversationId,
      messageId: run.id,
      projectId: run.projectId,
      providerId: run.providerId,
      personalEligible: run.personalEligible,
      toolsEnabled: run.toolsEnabled,
      documentIds: run.context.documents.map((d) => d.id),
      at: now(),
      model: config.model,
      contextWindow: config.contextWindow,
      outputTokens: config.outputTokens,
      policy,
      messages: sanitizeMessages(messages),
    });
    while (this.lastContexts.size > 10)
      this.lastContexts.delete(this.lastContexts.keys().next().value);
  }
  invalidate(scope) {
    for (const [cid, run] of this.runs)
      if (affected(scope, cid, run)) run.controller.abort(accessChanged());
    for (const [cid, context] of this.lastContexts)
      if (affected(scope, cid, context)) this.lastContexts.delete(cid);
  }
  start({ conversationId, content = '', attachments = [], regenerate = false, requestId = null }) {
    const s = this.store;
    const c = s.conversation(conversationId);
    if (
      requestId !== null &&
      (typeof requestId !== 'string' || !requestId || requestId.length > 128)
    )
      throw new Error('提交标识无效，请重新发送。');
    const submission = s.transaction(() => {
      if (requestId) {
        const previous = s.get(
          'SELECT id FROM messages WHERE conversationId=? AND requestId=?',
          conversationId,
          requestId,
        );
        if (previous) return { messageId: previous.id, duplicate: true };
      }
      if (this.runs.has(conversationId)) throw new Error('当前会话正在生成，请先停止。');
      let chosen;
      if (regenerate) {
        const latest = s.get(
          "SELECT rowid,attachments FROM messages WHERE conversationId=? AND role='user' ORDER BY rowid DESC LIMIT 1",
          conversationId,
        );
        if (!latest) throw new Error('没有可以重新生成的用户消息。');
        chosen = scopedDocuments(s, conversationId, JSON.parse(latest.attachments), {
          allowMissing: true,
          metadataOnly: true,
        }).map((d) => d.id);
        s.run(
          "UPDATE messages SET status='superseded' WHERE conversationId=? AND rowid>? AND role='assistant'",
          conversationId,
          latest.rowid,
        );
      } else {
        if (typeof content !== 'string' || !Array.isArray(attachments))
          throw new Error('消息或附件参数无效。');
        if (!content.trim() && !attachments.length) throw new Error('请输入内容或添加附件。');
        chosen = [...new Set(attachments)];
        scopedDocuments(s, conversationId, chosen, { metadataOnly: true });
        s.run(
          'INSERT INTO messages (id,conversationId,role,content,status,attachments,created) VALUES (?,?,?,?,?,?,?)',
          id(),
          conversationId,
          'user',
          content,
          'complete',
          JSON.stringify(chosen),
          now(),
        );
        s.run(
          'UPDATE conversations SET updated=?,name=? WHERE id=?',
          now(),
          c.name === '新对话' ? content.trim().slice(0, 30) || '附件问答' : c.name,
          conversationId,
        );
      }
      const messageId = id();
      s.run(
        'INSERT INTO messages (id,conversationId,role,content,status,created,requestId) VALUES (?,?,?,?,?,?,?)',
        messageId,
        conversationId,
        'assistant',
        '',
        'streaming',
        now(),
        requestId,
      );
      return { messageId, chosen };
    });
    const { messageId, duplicate, chosen } = submission;
    if (duplicate) return { messageId, duplicate };
    const run = {
      id: messageId,
      projectId: c.projectId,
      controller: new AbortController(),
      personalEligible:
        !!c.personalMemory && (!c.projectId || !!s.project(c.projectId).allowPersonal),
    };
    this.runs.set(conversationId, run);
    this.execute(conversationId, chosen, run).catch(() => {});
    return { messageId };
  }
  async execute(cid, selected, run) {
    const s = this.store;
    let text = '';
    let persistedAt = 0;
    let pendingCheckpoint;
    let policy;
    const signal = run.controller.signal;
    const deadline = setTimeout(
      () => run.controller.abort(stopReason('timeout', '本次生成超过 5 分钟，已保留收到的内容。')),
      RUN_TIMEOUT_MS,
    );
    let expiryTimer;
    run.checkpoint = () => {
      clearTimeout(pendingCheckpoint);
      pendingCheckpoint = undefined;
      try {
        s.run('UPDATE messages SET content=? WHERE id=?', text, run.id);
        persistedAt = Date.now();
      } catch {
        run.controller.abort(stopReason('storage_error', '本地回答保存失败，请检查磁盘后重试。'));
      }
    };
    const send = (data) => this.emit({ conversationId: cid, messageId: run.id, ...data });
    try {
      const config = this.service.providerConfig();
      run.providerId = config.id;
      run.toolsEnabled = !!config.tools;
      s.run('UPDATE messages SET model=? WHERE id=?', config.model, run.id);
      const tools = config.tools
        ? [searchTool, forgetTool, ...(s.setting('memoryWriting', true) ? [memoryTool] : [])]
        : [];
      const context = buildContext(
        s,
        cid,
        { ...config, contextWindow: config.contextWindow - estimate(tools) },
        selected,
      );
      policy = context.policy;
      run.context = context;
      const expiry = Math.min(
        ...policy.memories.filter((m) => m.expires).map((m) => Date.parse(m.expires)),
        Infinity,
      );
      const expire = () => {
        this.lastContexts.delete(cid);
        run.controller.abort(
          stopReason('access_changed', '本次召回的记忆已过期，已停止并保留收到的内容。'),
        );
      };
      const guard = () => {
        if (!signal.aborted && Date.now() >= expiry) expire();
        signal.throwIfAborted();
      };
      if (expiry - Date.now() <= RUN_TIMEOUT_MS)
        expiryTimer = setTimeout(expire, Math.max(0, expiry - Date.now()));
      s.run('UPDATE messages SET context=? WHERE id=?', JSON.stringify(policy), run.id);
      const secret = await this.service.secret(config);
      guard();
      const messages = context.messages;
      const schemas = new Map(tools.map((t) => [t.function.name, t.function.parameters]));
      const seen = new Set();
      let toolRounds = 0;
      let callCount = 0;
      let failures = 0;
      const recalled = policy.memories.length;
      const fallback = policy.memories.filter((m) => m.reason === 'recency-fallback').length;
      const recallNote = recalled
        ? fallback === recalled
          ? '无词项匹配，已注入最近 1 条保底记忆 · '
          : `已召回 ${recalled} 条记忆 · `
        : '';
      send({
        type: 'status',
        text: `${recallNote}${
          policy.compressed ? '正在生成 · 已按模型容量整理较早历史' : '正在生成'
        }`,
        context: contextSummary(policy),
        // Sent before the first token so the recall step is visible ahead of the answer.
        recall: policy.memories,
      });
      const inputBudget = config.contextWindow - config.outputTokens - estimate(tools);
      const inputCost = () =>
        messages.reduce((n, m) => n + messageCost(m) + estimate(m.tool_calls ?? ''), 0);
      while (true) {
        guard();
        this.rememberContext(cid, run, messages, policy, config);
        const result = await this.service.provider.stream(
          config,
          secret,
          messages,
          tools,
          signal,
          (delta) => {
            guard();
            text += delta;
            const wait = CHECKPOINT_MS - (Date.now() - persistedAt);
            if (wait <= 0) run.checkpoint();
            else if (!pendingCheckpoint) pendingCheckpoint = setTimeout(run.checkpoint, wait);
            send({ type: 'delta', text });
          },
        );
        guard();
        if (!result.calls.length) break;
        if (!config.tools)
          throw new GenerationError(
            'tool_arguments',
            '模型返回了未启用的工具调用，请检查服务兼容性。',
          );
        toolRounds++;
        callCount += result.calls.length;
        if (
          toolRounds > MAX_TOOL_ROUNDS ||
          callCount > MAX_TOOL_CALLS ||
          result.calls.length > MAX_TOOL_CALLS_PER_ROUND
        )
          throw new GenerationError(
            'tool_limit',
            `已达到本次工具调用上限（${MAX_TOOL_ROUNDS} 轮、合计 ${MAX_TOOL_CALLS} 次、单轮 ${MAX_TOOL_CALLS_PER_ROUND} 次）。`,
          );
        const callIds = new Set(result.calls.map((call) => call?.id));
        if (
          callIds.size !== result.calls.length ||
          [...callIds].some((key) => typeof key !== 'string' || !key.trim())
        )
          throw new GenerationError('tool_arguments', '模型返回的工具调用标识缺失或重复。');
        const batch = result.calls.map((call) => {
          const name = call.function?.name;
          const args = parseToolArgs(call, schemas.get(name));
          if (args) {
            const signature = toolSignature(name, args);
            if (seen.has(signature))
              throw new GenerationError('tool_repeat', '模型重复调用同一工具，已停止以避免循环。');
            seen.add(signature);
          }
          return { call, name, args };
        });
        messages.push({
          role: 'assistant',
          content: result.content || null,
          tool_calls: result.calls,
        });
        for (const { call, name, args } of batch) {
          guard();
          let output;
          if (!args) {
            failures++;
            if (failures >= MAX_TOOL_FAILURES)
              throw new GenerationError(
                'tool_arguments',
                '模型连续两次提交无效或未获授权的工具参数。',
              );
            output = '工具参数无效或工具未获授权。请按声明的参数格式重试，或直接回答。';
            send({ type: 'status', text: '工具参数无效，等待模型修正' });
          } else if (name === 'search_materials') {
            send({ type: 'status', text: '正在查找本次可用资料' });
            const capacity = inputBudget - inputCost() - 256;
            const excerpts = documentExcerpts(
              [
                ...context.documents,
                ...libraryMatches(s, run.projectId, args.query, context.documents),
              ],
              args.query,
              Math.max(0, capacity / 2),
              { config: recallConfig(s) },
            );
            output = excerpts.map((x) => x.rendered).join('\n\n') || '没有可用的匹配资料片段。';
            for (const { documentId, name, location } of excerpts) {
              if (
                !policy.sources.some(
                  (source) => source.documentId === documentId && source.location === location,
                )
              )
                policy.sources.push({ documentId, name, location });
            }
            s.run('UPDATE messages SET context=? WHERE id=?', JSON.stringify(policy), run.id);
            send({ type: 'context', context: contextSummary(policy) });
          } else if (name === 'propose_memory') {
            // A tool can only suggest. The renderer offers explicit editing and confirmation.
            const proposal = {
              topic: args.topic,
              content: args.content,
              projectId: s.conversation(cid).projectId,
            };
            policy.proposals = [...(policy.proposals ?? []), proposal];
            s.run('UPDATE messages SET context=? WHERE id=?', JSON.stringify(policy), run.id);
            send({ type: 'proposal', proposal, context: contextSummary(policy) });
            output = '已展示记忆草稿，尚未保存；请告知用户需在界面确认。';
          } else {
            const matches = allowedMemories(s, s.conversation(cid), args.topic).memories;
            const proposals = matches.map((memory) => ({
              action: 'forget',
              memoryId: memory.id,
              projectId: memory.projectId,
              topic: memory.topic,
            }));
            if (proposals.length) {
              policy.proposals = [...(policy.proposals ?? []), ...proposals];
              s.run('UPDATE messages SET context=? WHERE id=?', JSON.stringify(policy), run.id);
              for (const proposal of proposals)
                send({ type: 'proposal', proposal, context: contextSummary(policy) });
            }
            output = proposals.length
              ? '已展示待确认的删除建议，尚未删除。请用户在记忆管理中确认。'
              : '当前启用范围内没有该主题的记忆。请用户在记忆管理中查看或删除条目。';
          }
          if (args) failures = 0;
          messages.push({ role: 'tool', tool_call_id: call.id, content: output });
        }
        if (inputCost() >= inputBudget)
          throw new GenerationError(
            'context_limit',
            '工具结果已接近模型上下文容量，请缩小资料范围后重试。',
          );
      }
      s.run("UPDATE messages SET content=?,status='complete' WHERE id=?", text, run.id);
      send({ type: 'done', text });
    } catch (error) {
      const reason = signal.aborted ? signal.reason : error;
      const code =
        reason instanceof GenerationError
          ? reason.code
          : String(reason.code).includes('SQLITE')
            ? 'storage_error'
            : 'generation_error';
      const status =
        code === 'interrupted'
          ? 'interrupted'
          : ['cancelled', 'access_changed'].includes(code)
            ? 'stopped'
            : 'error';
      const message =
        code === 'storage_error' ? '本地回答保存失败，请检查磁盘后重试。' : reason.message;
      let persisted = true;
      try {
        s.run(
          'UPDATE messages SET content=?,status=?,context=? WHERE id=?',
          text,
          status,
          JSON.stringify({ ...policy, error: message, errorCode: code }),
          run.id,
        );
      } catch {
        persisted = false;
      }
      send({
        type: 'error',
        text,
        status,
        error: persisted || code === 'storage_error' ? message : `${message} 本地保存失败。`,
        errorCode: code,
        persisted,
      });
    } finally {
      clearTimeout(deadline);
      clearTimeout(expiryTimer);
      clearTimeout(pendingCheckpoint);
      this.runs.delete(cid);
      send({ type: 'settled' });
    }
  }
}
