import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Button } from '../../components.jsx';
import { CardEditor } from './CardEditor.jsx';
import { KnowledgeGraph } from './KnowledgeGraph.jsx';
import { QuizPanel } from './QuizPanel.jsx';
import { RecordDetail } from './RecordDetail.jsx';
import './study.css';

export function StudyPage({ project, initial, writing, preview, openMessage }) {
  const projectId = project.id;
  const [tab, setTab] = useState('错题与疑问'),
    [data, setData] = useState(null),
    [detail, setDetail] = useState(null);
  const [editor, setEditor] = useState(initial?.draft || null),
    [filter, setFilter] = useState(''),
    [error, setError] = useState('');
  const [savedId, setSavedId] = useState(null);
  const [graphEntry, setGraphEntry] = useState(null);
  const selected = useRef(null),
    request = useRef(0),
    listRequest = useRef(0);
  const refresh = useCallback(async () => {
    const seq = ++listRequest.current;
    const next = await window.yanstudy.command('studyOverview', { projectId });
    if (seq === listRequest.current) setData(next);
  }, [projectId]);
  const openCard = useCallback(
    async (id, { keepTab = false } = {}) => {
      const seq = ++request.current;
      selected.current = id;
      setDetail(null);
      if (!keepTab) setTab('错题与疑问');
      setError('');
      try {
        const next = await window.yanstudy.command('studyDetail', { projectId, id });
        if (seq === request.current) setDetail(next);
      } catch (e) {
        if (seq === request.current) setError(e.message);
      }
    },
    [projectId],
  );
  useEffect(() => {
    const update = () => refresh().catch((e) => setError(e.message));
    update();
    if (initial?.id) openCard(initial.id);
    return window.yanstudy.onDataChanged((change) => {
      if (
        change.projectId === projectId ||
        change.memoryProjectId === projectId ||
        change.documentId ||
        change.conversationId
      ) {
        update();
        if (selected.current) openCard(selected.current, { keepTab: true });
      }
    });
  }, [projectId, initial, refresh, openCard]);
  // Opens the original file; `target` is the slice index that matched this card.
  function openDoc(id, target) {
    const summary = data?.documents.find((d) => d.id === id);
    preview({
      id,
      name: summary?.name,
      scope: { projectId },
      ...(Number.isInteger(target) ? { target } : {}),
    });
  }
  const closeDetail = useCallback(() => {
    request.current++;
    selected.current = null;
    setDetail(null);
  }, []);
  function navigate(t) {
    request.current++;
    selected.current = null;
    setDetail(null);
    setTab(t);
    setGraphEntry(null);
    setError('');
  }
  const rows =
    data?.cards.filter((c) =>
      [c.kind, c.domain, c.question, c.cause, c.notes, ...c.topics]
        .join(' ')
        .toLowerCase()
        .includes(filter.trim().toLowerCase()),
    ) || [];
  return (
    <div className="study-page">
      <nav aria-label="复习导航" className="study-tabs">
        {['错题与疑问', '知识图谱', '在线自测'].map((t) => (
          <button
            aria-pressed={tab === t}
            className={tab === t ? 'chosen' : ''}
            key={t}
            onClick={() => navigate(t)}
          >
            {t}
          </button>
        ))}
      </nav>
      {error && (
        <p role="alert" className="message-error">
          {error}
        </p>
      )}
      {tab === '错题与疑问' && savedId && detail?.card.id === savedId && (
        <div className="study-saved" role="status">
          <strong>已归入</strong>
          {data?.graph.nodes
            .filter((n) => n.kind === 'topic' && n.cards.includes(savedId))
            .map((n) => (
              <button
                key={n.id}
                onClick={() => {
                  navigate('知识图谱');
                  setGraphEntry({ topic: n.id, cardId: savedId, matches: detail.matches });
                }}
              >
                {n.domain} › {n.label} <span>查看这个考点</span>
              </button>
            ))}
        </div>
      )}
      {!data ? (
        <p>正在读取项目…</p>
      ) : tab === '知识图谱' ? (
        <KnowledgeGraph
          entry={graphEntry}
          projectId={projectId}
          data={data}
          detail={detail}
          openCard={(id) => openCard(id, { keepTab: true })}
          openDoc={openDoc}
          openMessage={openMessage}
          writing={writing}
          closeDetail={closeDetail}
          onEdit={() =>
            detail && setEditor({ ...detail.card, topics: detail.card.topics.join('、') })
          }
          onError={setError}
          refresh={refresh}
        />
      ) : tab === '在线自测' ? (
        <QuizPanel
          projectId={projectId}
          history={data.quizzes}
          refresh={refresh}
          onRecord={setEditor}
          writing={writing}
        />
      ) : (
        <>
          <div className="study-tools">
            <input
              aria-label="搜索错题与疑问"
              placeholder="搜索题目、错因或知识点"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
            />
            <Button className="primary" disabled={!writing} onClick={() => setEditor({})}>
              记录错题或疑问
            </Button>
          </div>
          {!writing && <p className="help">在记忆管理中启用写入后可保存新记录。</p>}
          <div className="study-columns">
            <section className="study-block">
              <h2>
                复习记录 <small>{rows.length}</small>
              </h2>
              {rows.map((c) => (
                <button
                  key={c.id}
                  className={'study-row ' + (c.id === detail?.card.id ? 'chosen' : '')}
                  onClick={() => openCard(c.id)}
                >
                  <small>
                    {c.kind} · {c.topics.join(' / ')}
                  </small>
                  {c.question}
                </button>
              ))}
              {!rows.length && (
                <p className="help">
                  {filter ? '没有匹配的记录。' : '从一道做错的题开始，也可以在项目对话里保存疑问。'}
                </p>
              )}
            </section>
            <section className="study-block">
              <RecordDetail
                detail={detail}
                openCard={openCard}
                openDoc={openDoc}
                openMessage={openMessage}
                writing={writing}
                onError={setError}
                onEdit={() =>
                  detail &&
                  setEditor({
                    ...detail.card,
                    documentId: detail.card.documentId || '',
                    topics: detail.card.topics.join('、'),
                  })
                }
              />
            </section>
          </div>
        </>
      )}
      {editor && (
        <CardEditor
          initial={editor}
          projectId={projectId}
          documents={data?.documents || []}
          cards={data?.cards || []}
          close={() => setEditor(null)}
          save={async (id) => {
            setEditor(null);
            setSavedId(id);
            await refresh();
            await openCard(id);
          }}
        />
      )}
    </div>
  );
}
