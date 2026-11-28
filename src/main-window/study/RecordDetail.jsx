import React from 'react';
import { Button, MessageBody } from '../../components.jsx';

// Shared by the record list and the knowledge graph panel, so a node can lead all
// the way back to the original question, message and source slice.
export function RecordDetail({ detail, openCard, openDoc, openMessage, onEdit, writing, onError }) {
  if (!detail) return <p className="help">选择一道题，查看订正、相关旧题和资料原文。</p>;
  return (
    <>
      <small>
        {detail.card.isExample ? '示例 · ' : ''}
        {detail.card.kind} · {detail.card.topics.join(' / ')}
      </small>
      <h2>{detail.card.question}</h2>
      {detail.card.cause && (
        <p className="study-cause">
          <strong>具体错因</strong>　{detail.card.cause}
        </p>
      )}
      <MessageBody content={detail.card.notes} onError={(e) => onError?.(e.message)} />
      <div className="study-tools">
        <Button disabled={!writing} onClick={() => onEdit?.()}>
          编辑记录
        </Button>
        {detail.card.conversationId && (
          <Button onClick={() => openMessage(detail.card.conversationId, detail.card.messageId)}>
            回到原消息
          </Button>
        )}
        {detail.card.documentId && (
          <Button onClick={() => openDoc(detail.card.documentId)}>查看题目来源</Button>
        )}
      </div>
      <h3>同考点与关联考点的旧题 · {detail.related.length}</h3>
      {detail.related.map((c) => (
        <button key={c.id} className="study-row" onClick={() => openCard(c.id)}>
          <small>
            {c.isExample ? '示例练习 · ' : ''}
            {c.topics.join(' / ')}
          </small>
          {c.question}
        </button>
      ))}
      <h3>相关资料片段 · {detail.matches.length}</h3>
      <p className="help">
        本次已检索本项目及其会话中的 {detail.scanned}{' '}
        份资料。图片按文件名、题目笔记和已识别的文字匹配。
      </p>
      {detail.matches.map((m, i) => (
        <div className="study-source" key={m.documentId + i}>
          <button onClick={() => openDoc(m.documentId, m.ordinal)}>
            {m.name} · {m.location}
          </button>
          <p>{m.text}</p>
        </div>
      ))}
      {!detail.matches.length && <p className="help">当前资料中没有达到匹配门槛的片段。</p>}
    </>
  );
}
