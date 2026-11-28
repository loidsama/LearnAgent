import test from 'node:test';
import assert from 'node:assert/strict';
import { sse, CompatibleProvider, validateProvider } from '../core/provider.mjs';
import { config, fixture } from './helpers.mjs';

function response(parts) {
  return new Response(
    new ReadableStream({
      start(c) {
        for (const p of parts) c.enqueue(p);
        c.close();
      },
    }),
    { headers: { 'content-type': 'text/event-stream' } },
  );
}
const encode = (text) => new TextEncoder().encode(text);
test('SSE 解析跨数据包中文、CRLF、多行 data 和 DONE', async () => {
  const bytes = encode('data: 你好\r\n\r\ndata: 第一行\r\ndata: 第二行\r\n\r\ndata: [DONE]\n\n');
  const chunks = Array.from(bytes, (b) => new Uint8Array([b]));
  const results = [];
  for await (const data of sse(response(chunks).body)) results.push(data);
  assert.deepEqual(results, ['你好', '第一行\n第二行', '[DONE]']);
});
test('兼容接口正确传递模型、密钥、视觉内容和增量文本', async () => {
  let request;
  const provider = new CompatibleProvider(async (url, init) => {
    request = { url, ...init };
    return response([
      encode(
        'data: {"choices":[{"delta":{"content":"回答"},"finish_reason":null}]}\n\ndata: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
      ),
    ]);
  });
  let text = '';
  const messages = [
    {
      role: 'user',
      content: [{ type: 'image_url', image_url: { url: 'data:image/png;base64,AA==' } }],
    },
  ];
  await provider.stream(
    config,
    'test-secret',
    messages,
    [],
    new AbortController().signal,
    (d) => (text += d),
  );
  assert.equal(text, '回答');
  assert.equal(request.headers.Authorization, 'Bearer test-secret');
  assert.equal(request.url, `${config.baseUrl}/chat/completions`);
  assert.deepEqual(JSON.parse(request.body).messages, messages);
  assert.equal(request.redirect, 'error');
});
test('拆分的工具调用参数可重组', async () => {
  const events = [
    {
      choices: [
        {
          delta: {
            tool_calls: [
              {
                index: 0,
                id: 'call1',
                function: { name: 'search_materials', arguments: '{"query":' },
              },
            ],
          },
        },
      ],
    },
    {
      choices: [
        {
          delta: { tool_calls: [{ index: 0, function: { arguments: '"极限"}' } }] },
          finish_reason: 'tool_calls',
        },
      ],
    },
  ];
  const provider = new CompatibleProvider(async () =>
    response(events.map((e) => encode(`data: ${JSON.stringify(e)}\n\n`))),
  );
  const result = await provider.stream(config, '', [], [], new AbortController().signal, () => {});
  assert.equal(result.calls[0].function.arguments, '{"query":"极限"}');
});
test('HTTP 错误不暴露远端响应中的密钥／敏感正文', async () => {
  const provider = new CompatibleProvider(async () => new Response('secret-echo', { status: 401 }));
  await assert.rejects(
    provider.test(config, 'test-secret'),
    (e) => /鉴权/.test(e.message) && !e.message.includes('secret'),
  );
});
test('异常中断和不兼容响应给出可操作错误', async () => {
  const provider = new CompatibleProvider(async () =>
    response([encode('data: {"choices":[{"delta":{"content":"半句"}}]}\n\n')]),
  );
  await assert.rejects(provider.test(config, ''), /连接提前中断/);
  const json = new CompatibleProvider(
    async () => new Response('{}', { headers: { 'content-type': 'application/json' } }),
  );
  await assert.rejects(json.test(config, ''), /SSE/);
});
test('取消请求转换为明确停止状态', async () => {
  const provider = new CompatibleProvider(async (_url, init) => {
    init.signal.throwIfAborted();
  });
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    provider.stream(config, '', [], [], controller.signal, () => {}),
    /已停止/,
  );
});
test('地址与模型容量校验；本机 HTTP 可用，远程必须 HTTPS', () => {
  assert.ok(validateProvider(config));
  assert.ok(validateProvider({ ...config, baseUrl: 'https://example.com/v1' }));
  for (const baseUrl of [
    'http://example.com/v1',
    'file:///tmp/a',
    'https://key:secret@example.com',
    'https://example.com?key=x',
  ])
    assert.throws(() => validateProvider({ ...config, baseUrl }));
  assert.throws(
    () => validateProvider({ ...config, contextWindow: 2, outputTokens: 4 }),
    /上下文容量/,
  );
});
test('API 基地址更改时，测试和保存都要求重新输入或移除已保存的密钥', async (t) => {
  const { service, store } = fixture(':memory:', {
    test: async (_config, key) => key,
  });
  t.after(() => store.close());

  const id = await service.saveProvider({ ...config, apiKey: 'stub' });
  const current = { ...config, id, baseUrl: `${config.baseUrl}/` };
  assert.equal(await service.testProvider(current), 'stub');
  await service.saveProvider(current);

  const changed = { ...config, id, baseUrl: `${config.baseUrl}/other` };
  await assert.rejects(service.testProvider(changed), /API 基地址已更改/);
  await assert.rejects(service.saveProvider(changed), /API 基地址已更改/);
  assert.equal(service.providerConfig(id).baseUrl, config.baseUrl);

  assert.equal(await service.testProvider({ ...changed, apiKey: 'new-stub' }), 'new-stub');
  await service.saveProvider({ ...changed, apiKey: 'new-stub' });
  assert.equal(await service.testProvider(changed), 'new-stub');

  assert.equal(await service.testProvider({ ...current, clearKey: true }), '');
  await service.saveProvider({ ...current, clearKey: true });
  assert.equal(service.providerConfig(id).secret, '');
});
test('支持 max_completion_tokens，输出截断不伪装成完整回答', async () => {
  let body;
  const provider = new CompatibleProvider(async (_url, init) => {
    body = JSON.parse(init.body);
    return response([
      encode(
        'data: {"choices":[{"delta":{"content":"部分"}}]}\n\ndata: {"choices":[{"delta":{},"finish_reason":"length"}]}\n\n',
      ),
    ]);
  });
  await assert.rejects(
    provider.stream(
      { ...config, outputParameter: 'max_completion_tokens' },
      '',
      [],
      [],
      new AbortController().signal,
      () => {},
    ),
    /最大输出长度/,
  );
  assert.equal(body.max_completion_tokens, config.outputTokens);
  assert.equal(body.max_tokens, undefined);
});

test('最后一帧同时包含文字与截断原因时保留尾部文字', async () => {
  const provider = new CompatibleProvider(async () =>
    response([
      encode('data: {"choices":[{"delta":{"content":"最后半句"},"finish_reason":"length"}]}\n\n'),
    ]),
  );
  let text = '';
  await assert.rejects(
    provider.stream(config, '', [], [], new AbortController().signal, (delta) => {
      text += delta;
    }),
    /最大输出长度/,
  );
  assert.equal(text, '最后半句');
});

test('无输出的临时 HTTP 错误最多重试一次，请求体保持一致', async () => {
  const bodies = [];
  const provider = new CompatibleProvider(
    async (_url, init) => {
      bodies.push(init.body);
      if (bodies.length === 1) return new Response(null, { status: 503 });
      return response([
        encode('data: {"choices":[{"delta":{"content":"恢复"}}]}\n\ndata: [DONE]\n\n'),
      ]);
    },
    { retryDelayMs: 0 },
  );
  const result = await provider.stream(config, '', [], [], new AbortController().signal, () => {});
  assert.equal(result.content, '恢复');
  assert.equal(bodies.length, 2);
  assert.equal(bodies[0], bodies[1]);

  let attempts = 0;
  const unavailable = new CompatibleProvider(
    async () => {
      attempts++;
      throw new TypeError('transport failure');
    },
    { retryDelayMs: 0 },
  );
  await assert.rejects(unavailable.test(config, ''), { code: 'network_error' });
  assert.equal(attempts, 2);
});

test('收到文字或工具增量后断线不重试', async () => {
  for (const delta of [
    { content: '部分回答' },
    { tool_calls: [{ index: 0, id: 'call1', function: { name: 'search_materials' } }] },
  ]) {
    let attempts = 0;
    let text = '';
    const provider = new CompatibleProvider(
      async () => {
        attempts++;
        return response([encode(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`)]);
      },
      { retryDelayMs: 0 },
    );
    await assert.rejects(
      provider.stream(config, '', [], [], new AbortController().signal, (chunk) => {
        text += chunk;
      }),
      { code: 'network_error' },
    );
    assert.equal(attempts, 1);
    assert.equal(text, delta.content ?? '');
  }
});

test('请求超时和用户取消使用不同原因，取消退避不会启动下一次请求', async (t) => {
  const keepAlive = setTimeout(() => {}, 1000);
  t.after(() => clearTimeout(keepAlive));
  let attempts = 0;
  const stalled = new CompatibleProvider(
    async (_url, { signal }) => {
      attempts++;
      return new Promise((_, reject) =>
        signal.addEventListener('abort', () => reject(signal.reason), { once: true }),
      );
    },
    { timeoutMs: 20 },
  );
  await assert.rejects(stalled.test(config, ''), { code: 'timeout' });
  assert.equal(attempts, 1);

  const controller = new AbortController();
  const waiting = new CompatibleProvider(async () => {
    attempts++;
    setTimeout(() => controller.abort(), 5);
    return new Response(null, { status: 503 });
  });
  await assert.rejects(
    waiting.stream(config, '', [], [], controller.signal, () => {}),
    { code: 'cancelled' },
  );
  assert.equal(attempts, 2);
});

test('等待密钥加密期间删除配置不会被迟到的保存复原', async (t) => {
  const { service, store } = fixture();
  t.after(() => store.close());
  const id = await service.saveProvider(config);
  const { promise, resolve } = Promise.withResolvers();
  service.vault.encrypt = () => promise;
  const pending = service.saveProvider({ ...config, id, apiKey: 'test-key' });
  service.command('deleteProvider', { id });
  resolve('stub-cipher');
  await assert.rejects(pending, /模型配置已修改或删除/);
  assert.equal(service.snapshot().providers.length, 0);
  assert.equal(service.snapshot().settings.activeProvider, null);
});
