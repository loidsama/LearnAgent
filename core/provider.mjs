import { setTimeout as delay } from 'node:timers/promises';

export const MAX_TOOL_CALLS_PER_ROUND = 4;

export class GenerationError extends Error {
  constructor(code, message, { retryable = false } = {}) {
    super(message);
    this.code = code;
    this.retryable = retryable;
  }
}

export function validateProvider(p) {
  let url;
  try {
    url = new URL(p.baseUrl);
  } catch {
    throw new Error('服务地址无效，请填写包含 https:// 的完整 API 基地址。');
  }
  if (url.username || url.password || url.search || url.hash)
    throw new Error('服务地址不能包含凭据、查询参数或片段。');
  if (
    url.protocol !== 'https:' &&
    !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
  )
    throw new Error('远程服务必须使用 HTTPS；本机服务允许 HTTP。');
  if (!p.name?.trim() || !p.model?.trim()) throw new Error('请填写服务名称和模型名称。');
  if (
    !Number.isSafeInteger(p.contextWindow) ||
    !Number.isSafeInteger(p.outputTokens) ||
    p.outputTokens <= 0 ||
    p.contextWindow <= p.outputTokens
  )
    throw new Error('上下文容量必须大于最大输出长度，且均为正整数；请按模型文档设置。');
  if (p.outputParameter && !['max_tokens', 'max_completion_tokens'].includes(p.outputParameter))
    throw new Error('输出参数必须为 max_tokens 或 max_completion_tokens。');
  return {
    ...p,
    outputParameter: p.outputParameter || 'max_tokens',
    baseUrl: url.toString().replace(/\/$/, ''),
  };
}

function apiError(status) {
  if (status === 401 || status === 403) return '鉴权失败，请检查 API 密钥、账户权限和服务地址。';
  if (status === 404) return '未找到接口或模型，请检查 API 基地址（通常含 /v1）和模型名称。';
  if (status === 429) return '服务请求过于频繁或账户额度不足，请稍后重试并检查服务账户。';
  if (status === 400 || status === 422)
    return '服务拒绝了请求，请检查模型的视觉／工具能力、上下文容量及输出参数。';
  return `模型服务异常（HTTP ${status}），请稍后重试或切换服务。`;
}

// Split at SSE event boundaries, not network chunks. Supports CRLF and split UTF-8.
export async function* sse(body) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    while (true) {
      const { value, done } = await reader.read();
      buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
      let match;
      while ((match = /\r?\n\r?\n/.exec(buffer))) {
        const event = buffer.slice(0, match.index);
        buffer = buffer.slice(match.index + match[0].length);
        const data = event
          .split(/\r?\n/)
          .filter((l) => l.startsWith('data:'))
          .map((l) => l.slice(5).trimStart())
          .join('\n');
        if (data) yield data;
      }
      if (done) {
        if (buffer.trim().startsWith('data:')) yield buffer.trim().slice(5).trim();
        break;
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export class CompatibleProvider {
  constructor(fetcher = fetch, { timeoutMs = 180_000, retryDelayMs = 500 } = {}) {
    this.fetcher = fetcher;
    this.timeoutMs = timeoutMs;
    this.retryDelayMs = retryDelayMs;
  }
  async stream(config, secret, messages, tools, signal, onDelta) {
    const timeout = AbortSignal.timeout(this.timeoutMs);
    const combined = AbortSignal.any([signal, timeout]);
    const body = JSON.stringify({
      model: config.model,
      messages,
      stream: true,
      [config.outputParameter || 'max_tokens']: config.outputTokens,
      ...(tools.length ? { tools } : {}),
    });
    try {
      for (let attempt = 0; ; attempt++) {
        let received = false;
        try {
          return await this.request(config, secret, body, combined, onDelta, () => {
            received = true;
          });
        } catch (error) {
          combined.throwIfAborted();
          if (attempt || received || !error.retryable) throw error;
          await delay(this.retryDelayMs, undefined, { signal: combined });
        }
      }
    } catch (error) {
      if (signal.aborted) throw new GenerationError('cancelled', '已停止生成。');
      if (timeout.aborted)
        throw new GenerationError('timeout', '模型服务响应超时，已保留收到的内容。');
      throw error;
    }
  }
  async request(config, secret, body, signal, onDelta, markReceived) {
    const serviceError = (message) => new GenerationError('service_error', message);
    let delivering = false;
    try {
      signal.throwIfAborted();
      const response = await this.fetcher(`${config.baseUrl}/chat/completions`, {
        method: 'POST',
        signal,
        redirect: 'error',
        headers: {
          'Content-Type': 'application/json',
          ...(secret ? { Authorization: `Bearer ${secret}` } : {}),
        },
        body,
      });
      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        throw new GenerationError('service_error', apiError(response.status), {
          retryable: [408, 502, 503, 504].includes(response.status),
        });
      }
      if (!response.body || !response.headers.get('content-type')?.includes('text/event-stream')) {
        await response.body?.cancel().catch(() => {});
        throw serviceError('该接口没有返回 SSE 流，请选择支持 Chat Completions 流式输出的接口。');
      }
      let content = '';
      const calls = new Map();
      let ended = false;
      for await (const data of sse(response.body)) {
        signal.throwIfAborted();
        if (data === '[DONE]') {
          ended = true;
          break;
        }
        let event;
        try {
          event = JSON.parse(data);
        } catch {
          throw serviceError('模型服务返回了无法解析的流式数据，请重试或切换服务。');
        }
        if (!event || event.error)
          throw serviceError('模型服务在生成过程中报告错误，请检查服务配置后重试。');
        const choice = event.choices?.[0];
        if (!choice) continue;
        const delta = choice.delta ?? {};
        if (typeof delta.content === 'string' && delta.content) {
          markReceived();
          content += delta.content;
          delivering = true;
          onDelta(delta.content);
          delivering = false;
        }
        const parts = delta.tool_calls ?? [];
        if (!Array.isArray(parts))
          throw new GenerationError('tool_arguments', '模型返回了无效的工具调用结构。');
        for (const part of parts) {
          markReceived();
          if (!Number.isSafeInteger(part?.index) || part.index < 0)
            throw new GenerationError('tool_arguments', '模型返回了无效的工具调用序号。');
          if (part.index >= MAX_TOOL_CALLS_PER_ROUND)
            throw new GenerationError(
              'tool_limit',
              `单轮工具调用超过 ${MAX_TOOL_CALLS_PER_ROUND} 次。`,
            );
          const call = calls.get(part.index) ?? {
            id: '',
            type: 'function',
            function: { name: '', arguments: '' },
          };
          if (typeof part.id === 'string' && part.id) call.id = part.id;
          if (typeof part.function?.name === 'string') call.function.name += part.function.name;
          if (typeof part.function?.arguments === 'string')
            call.function.arguments += part.function.arguments;
          if (
            call.id.length > 256 ||
            call.function.name.length > 128 ||
            call.function.arguments.length > 16_384
          )
            throw new GenerationError('tool_arguments', '模型返回的工具参数过长。');
          calls.set(part.index, call);
        }
        // Some compatible services include the final text in the finishing frame.
        if (choice.finish_reason === 'length')
          throw new GenerationError(
            'output_limit',
            '已达到所配置的最大输出长度，已保留部分回答。可调大最大输出长度或继续追问。',
          );
        if (choice.finish_reason === 'content_filter')
          throw serviceError('模型服务限制了本次回答，请调整提问或检查服务策略。');
        if (choice.finish_reason) {
          ended = true;
          break;
        }
      }
      if (!ended)
        throw new GenerationError('network_error', '连接提前中断，已保留收到的内容；可重新生成。', {
          retryable: true,
        });
      if (!content && calls.size === 0) throw serviceError('模型返回空内容，请检查模型或重试。');
      return { content, calls: [...calls].sort(([a], [b]) => a - b).map(([, call]) => call) };
    } catch (error) {
      if (!delivering && error instanceof TypeError)
        throw new GenerationError(
          'network_error',
          '无法连接模型服务，请检查网络、服务地址及证书。',
          {
            retryable: true,
          },
        );
      throw error;
    }
  }
  async test(config, secret) {
    await this.stream(
      config,
      secret,
      [{ role: 'user', content: '请回复 OK。' }],
      [],
      new AbortController().signal,
      () => {},
    );
    return '文本连接成功。视觉和工具能力请按服务文档设置，并通过实际输入验证。';
  }
}
