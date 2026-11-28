import React, { useState } from 'react';
import { Icon } from '../../components.jsx';

const scopeText = { personal: '个人', project: '项目' };

// Rendered above the answer body, so the retrieval step is visible before any token arrives.
export function RecallPanel({ memories, candidates = 0, filtered = 0, omitted = 0, onInspect }) {
  const [expanded, setExpanded] = useState(true);
  if (!memories?.length) return null;
  const personal = memories.filter((memory) => memory.scope === 'personal').length;
  const project = memories.length - personal;
  const fallback = memories.filter((memory) => memory.reason === 'recency-fallback').length;
  const unmatched = Math.max(0, filtered - fallback);
  const mix = [personal && `个人 ${personal}`, project && `项目 ${project}`]
    .filter(Boolean)
    .join(' · ');

  return (
    <section className="recall" aria-label="本次召回的记忆">
      <header>
        <span className="recall-title">
          <Icon name="memory" size={14} />
          本次召回 {memories.length} 条记忆
        </span>
        {mix && <span className="recall-mix">{mix}</span>}
        <button
          type="button"
          className="recall-toggle"
          aria-expanded={expanded}
          onClick={() => setExpanded((value) => !value)}
        >
          {expanded ? '收起' : '展开'}
        </button>
      </header>
      {expanded && (
        <ul className="recall-list">
          {memories.map((memory) => (
            <li key={memory.id ?? `${memory.scope}-${memory.topic}`}>
              <button
                type="button"
                aria-label={`查看记忆：${memory.topic}`}
                onClick={() => onInspect?.(memory.scope, memory)}
                title={memory.studyCard ? '打开错题与相关资料' : '在记忆管理中查看'}
              >
                <span className="recall-head">
                  <span className={`recall-scope ${memory.scope}`}>
                    {scopeText[memory.scope] || '记忆'}
                  </span>
                  <strong>{memory.topic}</strong>
                  {memory.reason === 'recency-fallback' ? (
                    <span className="recall-fallback">保底 · 无词项重叠</span>
                  ) : (
                    !!memory.matched?.length && (
                      <span className="recall-matched">命中：{memory.matched.join('、')}</span>
                    )
                  )}
                  {memory.expires && (
                    <span className="recall-expires">
                      有效至 {new Date(memory.expires).toLocaleDateString('zh-CN')}
                    </span>
                  )}
                </span>
                <span className="recall-preview">{memory.preview}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <footer>
        以上内容已写入本次请求上下文，回答基于此生成。
        {unmatched > 0 && (
          <span className="recall-filtered">另有 {unmatched} 条与当前问题无词项重叠，未注入。</span>
        )}
        {omitted > 0 && (
          <span className="recall-omitted">
            另有 {omitted} 条记忆（候选共 {candidates} 条）因容量不足未注入。
          </span>
        )}
        {onInspect && (
          <button
            type="button"
            className="recall-manage"
            onClick={() => onInspect(memories[0].scope)}
          >
            打开记忆管理
          </button>
        )}
      </footer>
    </section>
  );
}
