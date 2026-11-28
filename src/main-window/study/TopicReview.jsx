import React from 'react';
import { MessageBody } from '../../components.jsx';

const names = {
  card: '同题考点',
  segment: '同段资料',
  curated: '迁移练习',
  model: '模型建议',
  sequence: '讲义顺序',
};

export function TopicReview({ node, links, cards, documents, saved, select, openCard, openDoc }) {
  const savedCardId = saved?.cardId;
  const documentName = (id) => documents.find((d) => d.id === id)?.name || '资料';
  const rows = node.cards.map((id) => cards.get(id)).filter(Boolean);
  const renderCard = (card) => (
    <div key={card.id}>
      <button className="study-row" onClick={() => openCard(card.id)}>
        <small>
          {card.id === savedCardId ? '刚保存 · ' : ''}
          {card.kind}
        </small>
        {card.question}
        {card.cause && <span>{card.cause}</span>}
      </button>
      {card.id === savedCardId && (
        <>
          <strong>{card.kind === '错题' ? '订正规则' : '解答或待厘清之处'}</strong>
          <MessageBody content={card.notes} />
          {saved.matches.map((m) => (
            <button
              className="study-row"
              key={m.documentId + ':' + m.ordinal}
              onClick={() => openDoc(m.documentId, m.ordinal)}
            >
              {m.name} · {m.location}
            </button>
          ))}
        </>
      )}
    </div>
  );
  const mine = rows
    .filter((c) => !c.isExample)
    .sort((a, b) => Number(b.id === savedCardId) - Number(a.id === savedCardId));
  const samples = rows.filter((c) => c.isExample);
  function relation({ other, edge }) {
    const practice =
      edge.kinds.some((kind) => kind === 'sequence' || kind === 'curated') &&
      [...cards.values()].find((c) => c.isExample && c.topics.includes(other));
    return (
      <div className="topic-relation" key={other}>
        <button className="topic-link" onClick={() => select(other)}>
          {other} ›
        </button>
        {edge.evidence.map((item, i) => (
          <div key={i}>
            <small>{names[item.kind] || '关联'}</small>{' '}
            {item.kind === 'card' ? (
              <button onClick={() => openCard(item.cardId)}>
                同题涉及两项考点 · {cards.get(item.cardId)?.question}
              </button>
            ) : item.kind === 'segment' ? (
              <button onClick={() => openDoc(item.documentId, item.ordinal)}>
                共同出现于 {documentName(item.documentId)} · {item.location}
              </button>
            ) : item.kind === 'sequence' ? (
              <span>
                {item.from === node.id ? '下一节' : '上一节'} · {item.reason}
              </span>
            ) : (
              <span>{item.reason || '旧关联未记录具体理由。'}</span>
            )}
          </div>
        ))}
        {practice && (
          <button className="study-row" onClick={() => openCard(practice.id)}>
            对照练习 · {practice.question}
          </button>
        )}
      </div>
    );
  }
  return (
    <>
      <h3>我的记录 · {mine.length}</h3>
      {mine.map(renderCard)}
      {!mine.length && <p className="help">这个考点还没有个人记录。</p>}
      {samples.length > 0 && (
        <details open={samples.some((c) => c.id === savedCardId) || undefined}>
          <summary>示例练习（{samples.length}）</summary>
          {samples.map(renderCard)}
        </details>
      )}
      <h3>为什么关联</h3>
      {links.slice(0, 5).map(relation)}
      {!links.length && <p className="help">暂未找到与其他考点的关联。</p>}
      {links.length > 5 && (
        <details>
          <summary>其余 {links.length - 5} 个关联</summary>
          {links.slice(5).map(relation)}
        </details>
      )}
      <h3>讲义与资料片段 · {node.passages.length}</h3>
      {node.passages.map((p) => (
        <button
          key={p.documentId + ':' + p.ordinal}
          className="study-row"
          onClick={() => openDoc(p.documentId, p.ordinal)}
        >
          {documentName(p.documentId)}
          <small>{p.location}</small>
        </button>
      ))}
    </>
  );
}
