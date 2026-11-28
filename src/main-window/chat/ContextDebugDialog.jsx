import React, { useEffect, useState } from 'react';
import { Modal, Button } from '../../components.jsx';

const api = window.yanstudy;

const MEMORY_OUTCOME = {
  injected: ['已注入', 'ok'],
  fallback: ['保底注入', 'warn'],
  capacity: ['容量不足', 'warn'],
  filtered: ['低于门槛', 'muted'],
};
const MATERIAL_OUTCOME = {
  selected: ['已注入', 'ok'],
  filtered: ['低于门槛', 'muted'],
  'no-match': ['无词项重叠', 'muted'],
  'over-budget': ['超出预算', 'warn'],
  'document-cap': ['单份上限', 'warn'],
};
const ROLE_LABEL = { system: '系统提示', user: '用户', assistant: '助手', tool: '工具' };
const pct = (value) => `${Math.round((value ?? 0) * 1000) / 10}%`;
const decimal = (value) => `${Math.round((value ?? 0) * 100) / 100}`;
const textOf = (content) =>
  Array.isArray(content)
    ? content
        .map((part) => part.text ?? '')
        .filter(Boolean)
        .join('\n')
    : (content ?? '');

function Badge({ outcome, labels }) {
  const [label, tone] = labels[outcome] ?? [outcome, 'muted'];
  return <span className={`debug-badge ${tone}`}>{label}</span>;
}

export function ContextDebugDialog({ conversationId, message, onClose }) {
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    api
      .contextDebug({ conversationId, messageId: message.id })
      .then((value) => active && setResult(value))
      .catch((reason) => active && setError(reason.message || String(reason)));
    return () => {
      active = false;
    };
  }, [conversationId, message.id]);

  const live = result?.live;
  const policy = result?.policy ?? message?.context ?? {};
  const debug = policy.recallDebug;
  const memory = debug?.memory;
  const materials = debug?.materials;
  const memoryCandidates = [...(memory?.candidates ?? [])].sort(
    (a, b) => b.coverage - a.coverage || b.score - a.score,
  );
  const materialCandidates = materials?.candidates ?? [];
  const liveMatch = !!live && live.messageId === message?.id;
  const messages = liveMatch ? live.messages : [];
  const totalCost = messages.reduce((sum, item) => sum + (item.cost ?? 0), 0);

  return (
    <Modal title="上下文与召回诊断" wide onClose={onClose}>
      <p className="help">
        用于排查“为什么没有召回”。召回分数随消息保存；完整上下文只保留最近一次生成（图片以占位符显示）。
      </p>
      <div className="debug-meta">
        <span>模型：{live?.model || message?.model || '—'}</span>
        <span>
          上下文：{live?.contextWindow ?? '—'} / 输出保留：{live?.outputTokens ?? '—'}
        </span>
        {!!messages.length && <span>本次消息估算：{totalCost}</span>}
      </div>

      {!result && !error && <p className="debug-empty">正在读取诊断…</p>}
      {result && !debug && (
        <p className="debug-empty">
          这条消息没有召回诊断数据（可能生成于旧版本）。重新生成或发送新消息后即可查看。
        </p>
      )}
      {result && debug && (
        <>
          <section className="debug-section">
            <h3>本次召回查询</h3>
            <p className="debug-query">
              {(debug?.query?.terms ?? []).length ? (
                debug.query.terms.map((term) => (
                  <span className="debug-term" key={term}>
                    {term}
                  </span>
                ))
              ) : (
                <span className="muted">没有可用词项（问题过短或只有停用词）</span>
              )}
              {debug?.query?.expanded && (
                <span className="debug-note">已追加并降权上一条用户提问</span>
              )}
            </p>
          </section>

          <section className="debug-section">
            <h3>
              记忆候选 · {policy.memoryCandidates ?? 0} 条
              {memory && (
                <span className="debug-threshold">
                  门槛 {pct(memory.minCoverage)} · 预算 {memory.budget} · 单条上限 {memory.entryCap}
                </span>
              )}
            </h3>
            {memoryCandidates.length ? (
              <div className="debug-table-wrap">
                <table className="debug-table">
                  <thead>
                    <tr>
                      <th>范围</th>
                      <th>主题</th>
                      <th>字数</th>
                      <th>BM25</th>
                      <th>覆盖率</th>
                      <th>命中词</th>
                      <th>结果</th>
                    </tr>
                  </thead>
                  <tbody>
                    {memoryCandidates.map((item) => (
                      <tr key={item.id}>
                        <td>{item.scope === 'project' ? '项目' : '个人'}</td>
                        <td className="debug-topic">{item.topic}</td>
                        <td>{item.chars}</td>
                        <td>{decimal(item.score)}</td>
                        <td className={item.coverage < (memory?.minCoverage ?? 0.15) ? 'low' : ''}>
                          {pct(item.coverage)}
                        </td>
                        <td className="debug-matched">{item.matched?.join('、') || '—'}</td>
                        <td>
                          <Badge outcome={item.outcome} labels={MEMORY_OUTCOME} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {(policy.memoryCandidates ?? 0) > memoryCandidates.length && (
                  <p className="debug-footnote">
                    仅显示 {memoryCandidates.length} 条，优先展示已注入的条目。
                  </p>
                )}
              </div>
            ) : (
              <p className="debug-empty">
                本次作用域内没有记忆候选。请检查个人记忆总开关、会话开关与项目是否允许个人记忆。
              </p>
            )}
          </section>

          <section className="debug-section">
            <h3>
              资料候选 · {materials?.total ?? 0} 个片段
              {materials && (
                <span className="debug-threshold">
                  门槛 {pct(materials.minCoverage)} · 预算 {materials.budget} · 单份上限{' '}
                  {Math.round(materials.perDocumentCap)} · 已注入 {materials.selected}
                </span>
              )}
            </h3>
            {materialCandidates.length ? (
              <div className="debug-table-wrap">
                <table className="debug-table">
                  <thead>
                    <tr>
                      <th>资料 · 位置</th>
                      <th>覆盖率</th>
                      <th>BM25</th>
                      <th>命中词数</th>
                      <th>结果</th>
                    </tr>
                  </thead>
                  <tbody>
                    {materialCandidates.map((item, index) => (
                      <tr key={`${item.documentId}-${item.location}-${index}`}>
                        <td className="debug-topic">
                          {item.name} · {item.location}
                        </td>
                        <td
                          className={item.coverage < (materials?.minCoverage ?? 0.1) ? 'low' : ''}
                        >
                          {pct(item.coverage)}
                        </td>
                        <td>{decimal(item.bm25)}</td>
                        <td>{item.matched}</td>
                        <td>
                          <Badge outcome={item.outcome} labels={MATERIAL_OUTCOME} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {(materials?.total ?? 0) > materialCandidates.length && (
                  <p className="debug-footnote">
                    仅显示前 {materialCandidates.length} 个候选（按 BM25 排序）。
                  </p>
                )}
              </div>
            ) : (
              <p className="debug-empty">本次没有勾选资料，或没有可解析的片段。</p>
            )}
          </section>
        </>
      )}
      <section className="debug-section">
        <h3>实际发送的完整消息{messages.length ? ` · ${messages.length} 条` : ''}</h3>
        {messages.length ? (
          <div className="debug-messages">
            {messages.map((item, index) => (
              <details className="debug-message" key={index} open={index === 0}>
                <summary>
                  <span className={`debug-role ${item.role}`}>
                    {ROLE_LABEL[item.role] || item.role}
                  </span>
                  <span>{item.cost ?? 0} 估算</span>
                  {!!item.tool_calls?.length && <span>工具调用 {item.tool_calls.length}</span>}
                </summary>
                <pre>{textOf(item.content) || '（空）'}</pre>
              </details>
            ))}
          </div>
        ) : (
          <p className="debug-empty">
            {error
              ? `读取失败：${error}`
              : '完整上下文只保留最近一次生成；该消息不是最近一次，或应用已重启。召回分数仍可在上方查看。'}
          </p>
        )}
      </section>

      <div className="modal-actions">
        <span className="help">这里只读展示，不会重新发送或修改任何内容。</span>
        <Button className="primary" onClick={onClose}>
          完成
        </Button>
      </div>
    </Modal>
  );
}
