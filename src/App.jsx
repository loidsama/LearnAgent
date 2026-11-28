import React, { lazy, Suspense, useState, useEffect, useRef } from 'react';
import {
  Icon,
  Button,
  Modal,
  Toggle,
  FormField,
  MessageBody,
  ImageCropper,
} from './components.jsx';
import { useAppState, useStore } from './shared/store/appStore.jsx';
import { SettingsDialog } from './main-window/settings/SettingsDialog.jsx';
import { RecallPanel } from './main-window/chat/RecallPanel.jsx';
import { ContextDebugDialog } from './main-window/chat/ContextDebugDialog.jsx';
import { StudyPage } from './main-window/study/StudyPage.jsx';
import { MaterialsPage } from './main-window/materials/MaterialsPage.jsx';
const DocumentPreview = lazy(() => import('./main-window/materials/DocumentPreview.jsx'));

const api = window.yanstudy;
const statusText = {
  streaming: '生成中',
  error: '生成失败',
  stopped: '已停止',
  interrupted: '上次生成被中断',
  superseded: '此前版本',
};
const percent = (value) => (Number.isFinite(value) ? `${Math.round(value * 1000) / 10}%` : '—');

function RecallMissHint({ message, onOpen }) {
  const policy = message.context ?? {};
  const memoryMiss = !policy.memories?.length && policy.memoryCandidates > 0;
  const materialMiss = policy.recallDebug?.materials?.total > 0 && !policy.sources?.length;
  if (!memoryMiss && !materialMiss) return null;
  return (
    <p className="context-hint recall-miss">
      {memoryMiss && (
        <>
          本次未注入记忆：候选 {policy.memoryCandidates} 条，最高覆盖率{' '}
          {percent(policy.memoryBestCoverage)}
          {policy.recallDebug?.memory?.minCoverage !== undefined &&
            `（门槛 ${percent(policy.recallDebug.memory.minCoverage)}）`}
          。可在“设置 → 检索”调整门槛，或改写记忆主题后重试。
        </>
      )}
      {materialMiss && <>资料候选 {policy.recallDebug.materials.total} 个片段均未注入。</>}
      <button type="button" className="link-button" onClick={onOpen}>
        查看召回诊断
      </button>
    </p>
  );
}

export default function App() {
  const store = useStore();
  const appState = useAppState();
  const state = appState.snapshot || {
    projects: [],
    conversations: [],
    providers: [],
    settings: {},
    ui: { floatingBall: true, floatingWidth: 420, floatingHeight: 560 },
  };
  const cid = appState.activeConversationId;
  const detail = appState.detail;
  const runs = appState.runs;
  const [projectId, setProjectId] = useState(null);
  const [study, setStudy] = useState(null);
  const [materials, setMaterials] = useState(false);
  const [origin, setOrigin] = useState(null);
  const [drafts, setDrafts] = useState({});
  const [selections, setSelections] = useState({});
  const [error, setError] = useState(''),
    [notice, setNotice] = useState(''),
    [panel, setPanel] = useState(null),
    [form, setForm] = useState({});
  const memoryRequest = useRef(0);
  const memoryLoad = useRef(0);
  const memorySaving = useRef(false);
  const [memories, setMemories] = useState(null),
    [memoryScope, setMemoryScope] = useState(null),
    [memoryDraft, setMemoryDraft] = useState(null);
  const [screens, setScreens] = useState(null),
    [debugMessage, setDebugMessage] = useState(null),
    [cropTarget, setCropTarget] = useState(null),
    [busyImage, setBusyImage] = useState(false),
    [clipboardImage, setClipboardImage] = useState(null),
    [viewDoc, setViewDoc] = useState(null),
    [search, setSearch] = useState(''),
    [working, setWorking] = useState(false);
  const scrollRef = useRef(null),
    stickRef = useRef(true),
    seenClipboard = useRef(new Set());
  const setCid = (id) => (id ? store.openConversation(id) : store.clearConversation());
  const draft = drafts[cid] || '';
  const selected = (selections[cid] || []).filter((id) =>
    detail?.documents.some((d) => d.id === id),
  );
  const project = state.projects.find((p) => p.id === projectId);
  const memoryProject = state.projects.find((p) => p.id === memoryScope);
  const current = detail?.conversation;
  const activeProvider = state.providers.find((p) => p.id === state.settings.activeProvider);
  const fail = (e) => setError(e.message || String(e));
  const perform = async (fn) => {
    try {
      return await fn();
    } catch (e) {
      fail(e);
      return undefined;
    }
  };
  const refresh = () => store.refreshSnapshot();
  const refreshDetail = (target = cid) => store.refreshDetail(target);
  const mutate = (action, args) => store.mutate(action, args);
  useEffect(() => {
    if (stickRef.current && scrollRef.current)
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
  }, [detail]);
  const openConversation = (c) => {
    closePanel();
    setDebugMessage(null);
    setViewDoc(null);
    setStudy(null);
    setMaterials(false);
    setOrigin(null);
    stickRef.current = true;
    setCid(c.id);
    setProjectId(c.projectId);
    setError('');
  };
  const createConversation = () => {
    setStudy(null);
    setMaterials(false);
    setOrigin(null);
    return perform(() => store.createConversation(projectId));
  };
  useEffect(() => {
    if (!study && origin && detail?.conversation.id === origin.cid)
      document.getElementById('msg-' + origin.mid)?.scrollIntoView({ block: 'center' });
  }, [origin, detail, study]);
  const setDraft = (value) => setDrafts((d) => ({ ...d, [cid]: value }));
  const setSelected = (value) => setSelections((s) => ({ ...s, [cid]: value }));
  const send = (regenerate = false) =>
    perform(async () => {
      if (!cid || runs[cid]) return;
      const target = cid;
      const accepted = await store.send({
        conversationId: target,
        content: draft,
        attachments: selected,
        regenerate,
      });
      if (accepted && !regenerate) {
        setDrafts((d) => (d[target] === draft ? { ...d, [target]: '' } : d));
        setSelections((s) => ({
          ...s,
          [target]: (s[target] || []).filter((id) => !selected.includes(id)),
        }));
      }
      stickRef.current = true;
    });
  const closePanel = () => {
    memoryRequest.current++;
    if (panel === 'screen') api.dismissScreens().catch(fail);
    setCropTarget(null);
    setPanel(null);
    setNotice('');
  };
  const memoryList = async (scope, request) => {
    const load = ++memoryLoad.current;
    try {
      const rows = await api.command('memories', { projectId: scope });
      if (request === memoryRequest.current && load === memoryLoad.current) setMemories(rows);
    } catch (error) {
      if (request === memoryRequest.current && load === memoryLoad.current) fail(error);
    }
  };
  const openMemory = (value = null, scope = projectId) =>
    perform(async () => {
      const request = ++memoryRequest.current;
      setMemories(null);
      setNotice('');
      setMemoryScope(scope);
      setMemoryDraft(value);
      setPanel('memory');
      await memoryList(scope, request);
    });
  const openProposal = (p) =>
    perform(async () => {
      if (p.action === 'forget') {
        const request = ++memoryRequest.current;
        try {
          const list = await api.command('memories', { projectId: p.projectId });
          if (request !== memoryRequest.current || store.getState().activeConversationId !== cid)
            return;
          const m = list.find((x) => x.id === p.memoryId);
          if (!m) throw new Error('这条记忆已经不存在，无需再次删除。');
          await openMemory({ ...m, expires: m.expires?.slice(0, 10) || '' }, p.projectId);
        } catch (error) {
          if (request === memoryRequest.current) fail(error);
        }
      } else await openMemory({ topic: p.topic, content: p.content, expires: '' }, p.projectId);
    });
  useEffect(() => {
    if (panel !== 'memory') return;
    return api.onDataChanged((change) => {
      if (change.memoryProjectId === memoryScope) memoryList(memoryScope, memoryRequest.current);
    });
  }, [panel, memoryScope]);
  useEffect(() => {
    if (!appState.ready) return;
    if (projectId && !project) {
      setProjectId(null);
      setMaterials(false);
      setStudy(null);
    }
    if (panel === 'memory' && memoryScope && !memoryProject) closePanel();
  }, [appState.ready, projectId, project, panel, memoryScope, memoryProject]);
  const importFiles = (asProject = false) =>
    perform(async () => {
      setWorking(true);
      try {
        const result = await api.import(asProject ? { projectId } : { conversationId: cid });
        if (!asProject)
          setSelections((s) => ({
            ...s,
            [cid]: [...new Set([...(s[cid] || []), ...result.added])],
          }));
        await refreshDetail();
        if (result.errors.length) setError(result.errors.join('\n'));
      } finally {
        setWorking(false);
      }
    });
  const confirmDelete = (kind, item) => {
    setForm({ kind, ...item });
    setPanel('delete');
  };
  const refreshClipboard = () =>
    api.clipboardImage().then(
      (image) =>
        setClipboardImage(image && !seenClipboard.current.has(image.signature) ? image : null),
      () => setClipboardImage(null),
    );
  useEffect(() => {
    if (!cid || clipboardImage) {
      if (!cid) setClipboardImage(null);
      return undefined;
    }
    // Clipboard content is only inspected while this window is focused, and only for images.
    // Polling stops as soon as a hint is shown, so a still clipboard is not re-read forever.
    refreshClipboard();
    window.addEventListener('focus', refreshClipboard);
    const timer = setInterval(refreshClipboard, 3000);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', refreshClipboard);
    };
  }, [cid, clipboardImage]);
  const attachClipboardImage = () =>
    perform(async () => {
      if (!cid) return;
      setBusyImage(true);
      try {
        const { id: did, signature } = await api.attachClipboard({ conversationId: cid });
        seenClipboard.current.add(signature);
        setClipboardImage(null);
        setSelections((s) => ({ ...s, [cid]: [...new Set([...(s[cid] || []), did])] }));
        await refreshDetail();
      } finally {
        setBusyImage(false);
      }
    });
  const openLatestDebug = () => {
    const latest = [...(detail?.messages ?? [])]
      .reverse()
      .find((message) => message.role === 'assistant' && message.context);
    if (latest) setDebugMessage(latest);
    else fail(new Error('还没有可查看的生成记录，请先发送一条消息。'));
  };
  const openScreenCrop = (source) =>
    perform(async () => {
      setBusyImage(true);
      try {
        setCropTarget(await api.screenPreview({ sourceId: source.id }));
      } finally {
        setBusyImage(false);
      }
    });
  const attachScreen = (crop) =>
    perform(async () => {
      if (!cropTarget) return;
      setBusyImage(true);
      try {
        const did = await api.attachScreen({
          sourceId: cropTarget.id,
          conversationId: cid,
          crop,
        });
        setSelections((s) => ({ ...s, [cid]: [...new Set([...(s[cid] || []), did])] }));
        await refreshDetail();
        closePanel();
        setViewDoc({ id: did, name: '屏幕截图', scope: { conversationId: cid } });
      } finally {
        setBusyImage(false);
      }
    });
  const visibleConversations = state.conversations.filter(
    (c) => c.projectId === projectId && c.name.toLowerCase().includes(search.toLowerCase()),
  );
  const personalAllowed = !!state.settings.personalMemory && (!project || !!project.allowPersonal);

  return (
    <div className="app">
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-mark">
            <Icon name="book" size={23} />
          </div>
          <div>
            <strong>研伴</strong>
            <small>让思考，持续发生</small>
          </div>
        </div>
        <Button className="new-chat" icon="plus" onClick={createConversation}>
          新对话 <kbd>＋</kbd>
        </Button>
        <div className="nav-heading">
          <span>学习空间</span>
          <Button
            icon="plus"
            title="新建项目"
            aria-label="新建项目"
            onClick={() => {
              setForm({ name: '', instructions: '', allowPersonal: false });
              setPanel('project');
            }}
          />
        </div>
        <nav className="projects" aria-label="项目导航">
          <button
            className={`nav-item ${!projectId ? 'active' : ''}`}
            onClick={() => {
              closePanel();
              setDebugMessage(null);
              setViewDoc(null);
              setStudy(null);
              setMaterials(false);
              setProjectId(null);
              setCid(null);
            }}
          >
            <Icon name="chat" />
            <span>普通会话</span>
          </button>
          {state.projects.map((p) => (
            <button
              key={p.id}
              className={`nav-item ${projectId === p.id ? 'active' : ''}`}
              onClick={() => {
                closePanel();
                setDebugMessage(null);
                setViewDoc(null);
                setStudy(null);
                setMaterials(false);
                setProjectId(p.id);
                setCid(null);
              }}
            >
              <Icon name="folder" />
              <span>{p.name}</span>
            </button>
          ))}
        </nav>
        <div className="nav-heading">
          <span>会话记录</span>
          <span className="count">{visibleConversations.length}</span>
        </div>
        <input
          className="search"
          aria-label="搜索会话"
          placeholder="搜索当前空间的会话…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <nav className="conversations" aria-label="会话记录">
          {visibleConversations.map((c) => (
            <div key={c.id} className={`conversation-row ${cid === c.id ? 'selected' : ''}`}>
              <button className="conversation-name" onClick={() => openConversation(c)}>
                <span>{c.name}</span>
                {runs[c.id] && <i className="pulse-dot" />}
              </button>
              <Button
                icon="edit"
                className="mini"
                title="重命名会话"
                aria-label={`重命名 ${c.name}`}
                onClick={() => {
                  setForm(c);
                  setPanel('rename');
                }}
              />
              <Button
                icon="trash"
                className="mini"
                title="删除会话"
                aria-label={`删除 ${c.name}`}
                onClick={() => confirmDelete('Conversation', c)}
              />
            </div>
          ))}
          {!visibleConversations.length && <p className="nav-empty">从一段新对话开始</p>}
        </nav>
        <div className="sidebar-bottom">
          <Button icon="memory" onClick={() => openMemory()}>
            记忆管理
          </Button>
          <Button
            icon="settings"
            onClick={() => {
              setPanel('settings');
            }}
          >
            设置
          </Button>
          <div className="local-status">
            <i />
            记录保存在本机
          </div>
        </div>
      </aside>

      <main className="main">
        <header className="topbar">
          <div>
            <div className="breadcrumb">
              学习空间 <span>/</span> {project?.name || '普通会话'}
            </div>
            <h1>
              {materials && project
                ? '资料管理'
                : study && project
                  ? '学科复习'
                  : current?.name || project?.name || '今天，想学点什么？'}
            </h1>
          </div>
          <div className="header-actions">
            {project && (
              <Button
                icon="folder"
                onClick={() => {
                  setMaterials(materials ? false : true);
                  setStudy(null);
                }}
              >
                {materials ? '返回学习空间' : '资料管理'}
              </Button>
            )}
            {project && (
              <Button
                icon="book"
                onClick={() => {
                  setMaterials(false);
                  setStudy(study ? null : {});
                }}
              >
                {study ? '返回学习空间' : '学科复习'}
              </Button>
            )}
            {project && (
              <Button
                icon="edit"
                title="项目设置"
                onClick={() => {
                  setForm(project);
                  setPanel('project');
                }}
              >
                项目设置
              </Button>
            )}
            <select
              aria-label="当前模型"
              value={state.settings.activeProvider || ''}
              onChange={(e) =>
                perform(() => mutate('settings', { activeProvider: e.target.value }))
              }
            >
              <option value="" disabled>
                配置模型后开始
              </option>
              {state.providers.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} · {p.model}
                </option>
              ))}
            </select>
          </div>
        </header>
        {(error || appState.error) && (
          <div className="error-banner" role="alert">
            <span>{error || appState.error}</span>
            <Button
              icon="close"
              aria-label="关闭错误提示"
              onClick={() => {
                setError('');
                store.setError('');
              }}
            />
          </div>
        )}
        {materials && project ? (
          <MaterialsPage key={project.id} project={project} preview={setViewDoc} />
        ) : study && project ? (
          <StudyPage
            key={project.id}
            project={project}
            initial={study}
            writing={state.settings.memoryWriting}
            preview={setViewDoc}
            openMessage={(target, mid) => {
              openConversation({ id: target, projectId });
              stickRef.current = false;
              setOrigin({ cid: target, mid });
            }}
          />
        ) : (
          <>
            {cid && (
              <div className="scope-bar">
                <span className="scope-label">
                  <Icon name="memory" size={15} />
                  本次记忆范围
                </span>
                {project && (
                  <Toggle
                    checked={current?.projectMemory}
                    onChange={(v) =>
                      perform(() =>
                        mutate('conversationMemory', {
                          id: cid,
                          projectMemory: v,
                        }),
                      )
                    }
                  >
                    项目记忆
                  </Toggle>
                )}
                <Toggle
                  checked={personalAllowed && current?.personalMemory}
                  disabled={!personalAllowed}
                  onChange={(v) =>
                    perform(() =>
                      mutate('conversationMemory', {
                        id: cid,
                        personalMemory: v,
                      }),
                    )
                  }
                >
                  个人记忆{!personalAllowed && '（未开放）'}
                </Toggle>
                <button className="text-button" onClick={() => openMemory()}>
                  管理
                </button>
                <span className="scope-note">关闭不删除历史</span>
              </div>
            )}
            <div
              className="chat-scroll"
              ref={scrollRef}
              onScroll={(e) => {
                const el = e.currentTarget;
                stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 100;
              }}
            >
              {!detail?.messages.length ? (
                <div className="welcome">
                  <div className="welcome-symbol">
                    <Icon name="book" size={38} />
                  </div>
                  <span className="eyebrow">一点理解，积累成更远的路</span>
                  <h2>
                    {project ? `在「${project.name}」里继续思考` : '把问题写下来，我们一起理清'}
                  </h2>
                  <p>
                    讨论一道题，读懂一份资料，或延续上次的思路。
                    <br />
                    按你的节奏展开，不必遵循固定的学习流程。
                  </p>
                  <div className="welcome-cards">
                    <button
                      onClick={() =>
                        cid ? document.getElementById('composer')?.focus() : createConversation()
                      }
                    >
                      <Icon name="chat" />
                      <strong>开始一段对话</strong>
                      <span>从你正在思考的问题出发</span>
                    </button>
                    <button onClick={() => (cid ? setPanel('materials') : createConversation())}>
                      <Icon name="file" />
                      <strong>带着资料提问</strong>
                      <span>文字、PDF 和图片都可以</span>
                    </button>
                    <button onClick={() => openMemory()}>
                      <Icon name="memory" />
                      <strong>让重要的事留下来</strong>
                      <span>你决定记住什么、用在哪里</span>
                    </button>
                  </div>
                  {!cid && (
                    <Button className="primary" icon="plus" onClick={createConversation}>
                      新建{project ? '项目' : ''}对话
                    </Button>
                  )}
                </div>
              ) : (
                <div className="messages">
                  {detail.messages.map((m) => (
                    <article
                      key={m.id}
                      id={'msg-' + m.id}
                      className={`message ${m.role} ${m.status === 'superseded' ? 'superseded' : ''} ${origin?.mid === m.id ? 'study-origin' : ''}`}
                    >
                      <div className="message-avatar">
                        {m.role === 'user' ? '你' : <Icon name="book" size={19} />}
                      </div>
                      <div className="message-main">
                        <div className="message-byline">
                          <strong>{m.role === 'user' ? '你' : '研伴'}</strong>
                          {m.model && <span>{m.model}</span>}
                          <time>
                            {new Date(m.created).toLocaleTimeString('zh-CN', {
                              hour: '2-digit',
                              minute: '2-digit',
                            })}
                          </time>
                          {statusText[m.status] && (
                            <span className="status-tag">{statusText[m.status]}</span>
                          )}
                        </div>
                        {!!m.attachments.length && (
                          <div className="chips">
                            {m.attachments.map((did) => (
                              <button
                                key={did}
                                className="chip"
                                onClick={() =>
                                  setViewDoc({
                                    id: did,
                                    name: detail.documents.find((d) => d.id === did)?.name,
                                    scope: { conversationId: cid },
                                  })
                                }
                              >
                                <Icon name="file" size={14} />
                                {detail.documents.find((d) => d.id === did)?.name || '资料已移除'}
                              </button>
                            ))}
                          </div>
                        )}
                        {m.role === 'assistant' && (
                          <RecallMissHint message={m} onOpen={() => setDebugMessage(m)} />
                        )}
                        <RecallPanel
                          memories={m.context?.memories}
                          candidates={m.context?.memoryCandidates}
                          filtered={m.context?.memoryFiltered}
                          omitted={m.context?.omittedMemories}
                          onInspect={(scope, memory) =>
                            memory?.studyCard && project
                              ? setStudy({ id: memory.id })
                              : openMemory(
                                  null,
                                  scope === 'project' ? (current?.projectId ?? projectId) : null,
                                )
                          }
                        />
                        <div className="markdown">
                          {m.content ? (
                            <MessageBody content={m.content} onError={fail} />
                          ) : m.status === 'streaming' ? (
                            <span className="thinking">
                              {runs[cid] || '正在准备回答'}
                              <span> ● ● ●</span>
                            </span>
                          ) : (
                            <span className="muted">尚未生成回答</span>
                          )}
                        </div>
                        {m.context?.error && <div className="message-error">{m.context.error}</div>}
                        {m.context?.compressed && (
                          <small className="context-hint">
                            较早历史已按模型容量整理为相关原文摘录，完整记录仍保留。
                          </small>
                        )}
                        {m.context?.omittedImages > 0 && (
                          <small className="context-hint">
                            较早的 {m.context.omittedImages}{' '}
                            张图片未纳入本次上下文；如需继续看图，请在资料中重新勾选。
                          </small>
                        )}
                        {m.context?.omittedMemories > 0 && (
                          <small className="context-hint">
                            本次容量不足，{m.context.omittedMemories} 条记忆未注入。
                          </small>
                        )}
                        {!!m.context?.sources?.length && (
                          <details className="sources">
                            <summary>本次提供的资料片段 · {m.context.sources.length}</summary>
                            {m.context.sources.map((s, i) => (
                              <button
                                key={i}
                                onClick={() =>
                                  setViewDoc({
                                    id: s.documentId,
                                    name: s.name,
                                    location: s.location,
                                    scope: { conversationId: cid },
                                  })
                                }
                              >
                                {s.name} · {s.location}
                              </button>
                            ))}
                          </details>
                        )}
                        {m.context?.proposals?.map((p, i) => (
                          <div className="proposal" key={i}>
                            <span>
                              {p.action === 'forget' ? '待确认删除：' : '待确认的记忆：'}
                              {p.topic}
                            </span>
                            <Button onClick={() => openProposal(p)}>
                              {p.action === 'forget' ? '查看并删除' : '查看并保存'}
                            </Button>
                            <small>未确认前不会修改持久记忆</small>
                          </div>
                        ))}
                        {(!!m.content || !!m.attachments.length) && m.status !== 'streaming' && (
                          <div className="message-actions">
                            {project && m.role === 'user' && (
                              <Button
                                icon="book"
                                disabled={!state.settings.memoryWriting}
                                onClick={() => {
                                  const tail = detail.messages.slice(
                                    detail.messages.findIndex((row) => row.id === m.id) + 1,
                                  );
                                  const reply = tail.find(
                                    (row) =>
                                      row.role === 'user' ||
                                      (row.role === 'assistant' && row.status === 'complete'),
                                  );
                                  setStudy({
                                    draft: {
                                      autoAnalyze: true,
                                      kind: '疑问',
                                      question: m.content,
                                      notes: reply?.role === 'assistant' ? reply.content : '',
                                      messageId: m.id,
                                      documentId: m.attachments[0] || '',
                                    },
                                  });
                                }}
                              >
                                记入复习
                              </Button>
                            )}
                            <Button
                              icon="copy"
                              onClick={() =>
                                perform(() => navigator.clipboard.writeText(m.content))
                              }
                            >
                              复制
                            </Button>
                            <Button
                              icon="memory"
                              disabled={!state.settings.memoryWriting}
                              onClick={() =>
                                openMemory({ topic: '', content: m.content, expires: '' })
                              }
                            >
                              存为记忆
                            </Button>
                            {m.role === 'assistant' && m.context && (
                              <Button icon="code" onClick={() => setDebugMessage(m)}>
                                上下文
                              </Button>
                            )}
                          </div>
                        )}
                      </div>
                    </article>
                  ))}
                  {!runs[cid] && detail.messages.some((m) => m.role === 'user') && (
                    <Button className="regenerate" icon="refresh" onClick={() => send(true)}>
                      重新生成最近回答
                    </Button>
                  )}
                </div>
              )}
            </div>
            {cid && (
              <div className="composer-area">
                <div className="composer-card">
                  {clipboardImage && !runs[cid] && (
                    <div className="clipboard-hint">
                      <button
                        type="button"
                        className="clipboard-add"
                        disabled={busyImage}
                        onClick={attachClipboardImage}
                      >
                        <img src={clipboardImage.preview} alt="" />
                        <span>
                          剪贴板中有图片（{clipboardImage.width}×{clipboardImage.height}）·
                          添加为参考图
                        </span>
                      </button>
                      <Button
                        aria-label="忽略剪贴板图片"
                        icon="close"
                        onClick={() => {
                          seenClipboard.current.add(clipboardImage.signature);
                          setClipboardImage(null);
                        }}
                      />
                    </div>
                  )}
                  {!!selected.length && (
                    <div className="chips">
                      {selected.map((did) => (
                        <button
                          key={did}
                          className="chip"
                          onClick={() => setSelected(selected.filter((x) => x !== did))}
                        >
                          {detail?.documents.find((d) => d.id === did)?.name || '附件'}{' '}
                          <Icon name="close" size={12} />
                        </button>
                      ))}
                    </div>
                  )}
                  <textarea
                    id="composer"
                    aria-label="消息"
                    placeholder="输入你的问题，或添加资料一起讨论…"
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    onPaste={(e) => {
                      const data = e.clipboardData;
                      if (!data) return;
                      const hasText = data.getData('text/plain');
                      const hasImage = [...(data.items ?? [])].some((item) =>
                        item.type.startsWith('image/'),
                      );
                      if (hasText || !(hasImage || clipboardImage)) return;
                      // Screenshot-only clipboards become reference images instead of empty text.
                      e.preventDefault();
                      attachClipboardImage();
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                        e.preventDefault();
                        if ((draft.trim() || selected.length) && !runs[cid]) send();
                      }
                    }}
                  />
                  <div className="composer-tools">
                    <div>
                      <Button
                        icon="plus"
                        title="添加会话附件"
                        disabled={working}
                        onClick={() => importFiles(false)}
                      >
                        {working ? '正在解析…' : '附件'}
                      </Button>
                      <Button icon="file" onClick={() => setPanel('materials')}>
                        资料
                      </Button>
                      <Button icon="code" onClick={openLatestDebug}>
                        上下文
                      </Button>
                      <Button
                        icon="screen"
                        onClick={() =>
                          perform(async () => {
                            setCropTarget(null);
                            setScreens(null);
                            setPanel('screen');
                            setScreens(await api.screens());
                          })
                        }
                      >
                        截取屏幕
                      </Button>
                    </div>
                    {runs[cid] ? (
                      <Button
                        className="stop-button"
                        icon="stop"
                        onClick={() => perform(() => api.stop(cid))}
                      >
                        停止
                      </Button>
                    ) : (
                      <Button
                        className="send-button"
                        icon="send"
                        aria-label="发送消息"
                        disabled={(!draft.trim() && !selected.length) || working}
                        onClick={() => send()}
                      />
                    )}
                  </div>
                </div>
                <div className="composer-footer">
                  <span>{runs[cid] || 'Enter 发送 · Shift + Enter 换行'}</span>
                  <span>AI 回答可能有误，请结合原始资料判断</span>
                </div>
              </div>
            )}
          </>
        )}
      </main>

      {panel === 'project' && (
        <Modal title={form.id ? '项目设置' : '新建学习项目'} onClose={closePanel}>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              perform(async () => {
                if (form.id) await mutate('editProject', form);
                else {
                  const pid = await api.command('createProject', form);
                  await refresh();
                  setStudy(null);
                  setProjectId(pid);
                  setCid(null);
                }
                closePanel();
              });
            }}
          >
            <FormField label="项目名称">
              <input
                autoFocus
                required
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
              />
            </FormField>
            <FormField label="项目指令（可选）" hint="只对本项目的回答生效。">
              <textarea
                value={form.instructions || ''}
                onChange={(e) => setForm({ ...form, instructions: e.target.value })}
                placeholder="例如：推导公式时说明符号的含义"
              />
            </FormField>
            <Toggle
              checked={form.allowPersonal}
              onChange={(v) => setForm({ ...form, allowPersonal: v })}
            >
              允许本项目使用个人记忆
            </Toggle>
            <p className="help">
              仍需打开个人记忆总开关及会话开关。其他项目的资料、记忆和会话不会被读取。
            </p>
            <div className="modal-actions">
              {form.id && (
                <Button
                  type="button"
                  className="danger"
                  onClick={() => confirmDelete('Project', form)}
                >
                  删除项目
                </Button>
              )}
              <Button className="primary" type="submit">
                保存项目
              </Button>
            </div>
          </form>
        </Modal>
      )}
      {panel === 'rename' && (
        <Modal title="重命名会话" onClose={closePanel}>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              perform(async () => {
                await mutate('renameConversation', form);
                closePanel();
              });
            }}
          >
            <FormField label="会话名称">
              <input
                required
                autoFocus
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
              />
            </FormField>
            <div className="modal-actions">
              <Button className="primary" type="submit">
                保存名称
              </Button>
            </div>
          </form>
        </Modal>
      )}
      {panel === 'delete' && (
        <Modal title="确认删除" onClose={closePanel}>
          <p>确定删除「{form.name || form.topic}」？</p>
          <p className="help">
            {form.kind === 'Project'
              ? '项目内的会话、资料和项目记忆也会一并删除，无法撤销。'
              : form.kind === 'Memory'
                ? '后续请求不再注入这条持久记忆。已有会话中出现过的文字仍属于历史记录。'
                : '删除后无法撤销。已保存的其他内容不受影响。'}
          </p>
          <div className="modal-actions">
            <Button onClick={closePanel}>取消</Button>
            <Button
              className="danger solid"
              onClick={() =>
                perform(async () => {
                  const wasCid = cid;
                  await api.command(`delete${form.kind}`, { ...form, conversationId: wasCid });
                  if (form.kind === 'Document')
                    setSelections((s) =>
                      Object.fromEntries(
                        Object.entries(s).map(([key, ids]) => [
                          key,
                          ids.filter((x) => x !== form.id),
                        ]),
                      ),
                    );
                  await refresh();

                  closePanel();
                })
              }
            >
              删除
            </Button>
          </div>
        </Modal>
      )}

      {panel === 'settings' && (
        <SettingsDialog
          providers={state.providers}
          activeProvider={activeProvider}
          ui={state.ui}
          recall={state.settings.recall}
          onClose={closePanel}
          mutate={mutate}
          refresh={refresh}
          fail={fail}
          confirmDelete={confirmDelete}
          updateUiSettings={(patch) => store.updateUiSettings(patch)}
          resetFloatingPosition={() => store.resetFloatingPosition()}
        />
      )}

      {panel === 'memory' && (
        <Modal title="记忆管理" wide onClose={closePanel}>
          <div className="memory-controls">
            <Toggle
              checked={state.settings.personalMemory}
              onChange={(v) => perform(() => mutate('settings', { personalMemory: v }))}
            >
              启用个人记忆
            </Toggle>
            <Toggle
              checked={state.settings.memoryWriting}
              onChange={(v) => perform(() => mutate('settings', { memoryWriting: v }))}
            >
              允许保存记忆
            </Toggle>
          </div>
          <p className="help">
            仅由你主动保存或确认草稿。不自动写入每条对话；关闭使用不删除记录。相同主题请编辑旧条目，避免冲突。记忆删除不会擦除已有会话历史。
          </p>
          <div className="tabs">
            <button
              className={memoryScope === null ? 'active' : ''}
              onClick={() => openMemory(null, null)}
            >
              个人记忆 · 跨会话
            </button>
            {project && (
              <button
                className={memoryScope === projectId ? 'active' : ''}
                onClick={() => openMemory(null, projectId)}
              >
                项目记忆 · {project.name}
              </button>
            )}
          </div>
          <div className="memory-layout">
            <div className="memory-list">
              <Button
                icon="plus"
                disabled={!state.settings.memoryWriting}
                onClick={() => setMemoryDraft({ topic: '', content: '', expires: '' })}
              >
                添加记忆
              </Button>
              {memories?.map((m) => (
                <button
                  key={m.id}
                  className={`memory-item ${memoryDraft?.id === m.id ? 'active' : ''}`}
                  onClick={() => setMemoryDraft({ ...m, expires: m.expires?.slice(0, 10) || '' })}
                >
                  <strong>{m.topic}</strong>
                  <p>{m.content}</p>
                  <small>
                    {m.expires
                      ? `${new Date(m.expires) <= new Date() ? '已过期' : '有效至'} ${m.expires.slice(0, 10)}`
                      : '长期有效'}
                  </small>
                </button>
              ))}
              {memories === null && <p className="empty-note">正在读取记忆…</p>}
              {memories?.length === 0 && (
                <p className="empty-note">
                  这个范围还没有记忆。
                  <br />
                  只留下你希望持续使用的信息。
                </p>
              )}
            </div>
            <div className="memory-editor">
              {memoryDraft ? (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    perform(async () => {
                      if (memorySaving.current) return;
                      memorySaving.current = true;
                      const request = memoryRequest.current;
                      try {
                        const mid = await api.command('saveMemory', {
                          ...memoryDraft,
                          projectId: memoryScope,
                          expires: memoryDraft.expires
                            ? `${memoryDraft.expires}T23:59:59.999`
                            : null,
                        });
                        if (request !== memoryRequest.current) return;
                        setMemoryDraft((draft) =>
                          draft === memoryDraft ? { ...draft, id: mid } : draft,
                        );
                        setNotice('记忆已保存，后续请求将遵循当前开关。');
                        await memoryList(memoryScope, request);
                      } catch (error) {
                        if (request === memoryRequest.current) fail(error);
                      } finally {
                        memorySaving.current = false;
                      }
                    });
                  }}
                >
                  <span className="eyebrow">
                    保存到：{memoryScope ? `项目 · ${memoryProject?.name ?? '已删除'}` : '个人记忆'}
                  </span>
                  <FormField label="主题" hint="例如「回答风格」「目标院校」。同一范围的主题唯一。">
                    <input
                      required
                      value={memoryDraft.topic}
                      onChange={(e) => setMemoryDraft({ ...memoryDraft, topic: e.target.value })}
                    />
                  </FormField>
                  <FormField label="记忆内容">
                    <textarea
                      className="memory-text"
                      required
                      value={memoryDraft.content}
                      onChange={(e) => setMemoryDraft({ ...memoryDraft, content: e.target.value })}
                    />
                  </FormField>
                  <FormField label="过期日期（可选）">
                    <input
                      type="date"
                      value={memoryDraft.expires}
                      onChange={(e) => setMemoryDraft({ ...memoryDraft, expires: e.target.value })}
                    />
                  </FormField>
                  {notice && <p className="success">{notice}</p>}
                  <div className="modal-actions">
                    {memoryDraft.id && (
                      <Button
                        type="button"
                        className="danger"
                        onClick={() =>
                          confirmDelete('Memory', { ...memoryDraft, projectId: memoryScope })
                        }
                      >
                        删除记忆
                      </Button>
                    )}
                    <Button
                      className="primary"
                      type="submit"
                      disabled={!state.settings.memoryWriting}
                    >
                      确认保存
                    </Button>
                  </div>
                </form>
              ) : (
                <div className="empty-note">
                  <Icon name="memory" size={32} />
                  <p>选择一条记忆查看或编辑</p>
                  <small>
                    项目记忆只在本项目生效。
                    <br />
                    过期条目保留可见，但不会注入回答。
                  </small>
                </div>
              )}
            </div>
          </div>
        </Modal>
      )}

      {panel === 'archive' && (
        <Modal title="加入项目知识库" onClose={() => setPanel('materials')}>
          <p>
            将「{form.name}
            」保存到项目知识库并建立本地索引。项目中的对话可自动检索，命中的文字可能随提问发给当前模型。删除原会话后仍会保留这份副本。
          </p>
          <FormField label="目标项目">
            <select
              value={form.targetProject}
              disabled={!!form.sourceProject}
              onChange={(e) => setForm({ ...form, targetProject: e.target.value })}
            >
              <option value="">请选择项目</option>
              {state.projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </FormField>
          {!state.projects.length && (
            <p className="help">请先新建一个项目，再回到这里选择入库位置。</p>
          )}
          <div className="modal-actions">
            <Button onClick={() => setPanel('materials')}>取消</Button>
            <Button
              className="primary"
              disabled={!form.targetProject || working}
              onClick={() =>
                perform(async () => {
                  setWorking(true);
                  try {
                    await mutate('archiveDocument', {
                      id: form.id,
                      conversationId: form.conversationId,
                      projectId: form.targetProject,
                    });
                    setPanel('materials');
                  } finally {
                    setWorking(false);
                  }
                })
              }
            >
              确认入库
            </Button>
          </div>
        </Modal>
      )}
      {panel === 'materials' && (
        <Modal title="当前会话与项目资料" wide onClose={closePanel}>
          <p className="help">
            勾选要用于下次提问的资料。已发送的文字附件可加入项目知识库，供项目内各会话自动检索。通过“添加项目资料”导入的文字文档会自动加入本项目检索；项目图片需勾选引用。支持
            TXT / Markdown / CSV / JSON、文本 PDF、PNG / JPEG / WebP。
          </p>
          <div className="materials-actions">
            <Button icon="plus" disabled={working} onClick={() => importFiles(false)}>
              添加会话附件
            </Button>
            {project && (
              <Button icon="folder" disabled={working} onClick={() => importFiles(true)}>
                添加项目资料
              </Button>
            )}
            {working && <span>正在后台解析…</span>}
          </div>
          <div className="documents-list">
            {detail?.documents.map((d) => (
              <div className="document-row" key={d.id}>
                <input
                  type="checkbox"
                  aria-label={`引用 ${d.name}`}
                  checked={!!d.inLibrary || selected.includes(d.id)}
                  disabled={!!d.inLibrary}
                  title={d.inLibrary ? '本项目对话自动检索知识库' : undefined}
                  onChange={(e) =>
                    setSelected(
                      e.target.checked ? [...selected, d.id] : selected.filter((x) => x !== d.id),
                    )
                  }
                />
                <Icon name="file" />
                <button
                  className="document-title"
                  onClick={() =>
                    setViewDoc({
                      id: d.id,
                      name: d.name,
                      scope: d.projectId ? { projectId: d.projectId } : { conversationId: cid },
                    })
                  }
                >
                  <strong>{d.name}</strong>
                  <small>
                    {d.inLibrary
                      ? '项目知识库 · 自动检索'
                      : d.projectId
                        ? '项目资料 · 勾选后引用'
                        : d.archived
                          ? '会话附件 · 已保存知识库副本'
                          : '会话附件 · 仅本会话'}
                    {d.mime.startsWith('image/') && ' · 需要视觉模型'}
                  </small>
                </button>
                {!!d.conversationId &&
                  !d.archived &&
                  !d.mime.startsWith('image/') &&
                  detail.messages.some(
                    (m) => m.role === 'user' && m.attachments.includes(d.id),
                  ) && (
                    <Button
                      onClick={() => {
                        setForm({
                          id: d.id,
                          name: d.name,
                          conversationId: d.conversationId,
                          sourceProject: current.projectId,
                          targetProject: current.projectId || '',
                        });
                        setPanel('archive');
                      }}
                    >
                      加入知识库
                    </Button>
                  )}
                <Button
                  icon="trash"
                  aria-label={`移除 ${d.name}`}
                  onClick={() => confirmDelete('Document', d)}
                />
              </div>
            ))}
            {!detail?.documents.length && (
              <p className="empty-note">还没有资料。添加后可以先预览，再决定是否发送。</p>
            )}
          </div>
          <div className="modal-actions">
            <span className="help">图片直接发送给视觉模型；文字资料按相关片段提供。</span>
            <Button className="primary" onClick={closePanel}>
              完成选择
            </Button>
          </div>
        </Modal>
      )}
      {panel === 'screen' && (
        <Modal title={cropTarget ? '裁切屏幕截图' : '选择屏幕内容'} wide onClose={closePanel}>
          {cropTarget ? (
            <ImageCropper
              source={cropTarget}
              busy={busyImage}
              onCancel={() => setCropTarget(null)}
              onConfirm={attachScreen}
            />
          ) : (
            <>
              <p className="help">
                以下为你点击“截取屏幕”时的本地快照。选定后可裁掉不需要的部分，再作为图片附件预览；只有发送消息时才上传给当前模型，不会持续录屏。
              </p>
              {screens === null ? (
                <p className="empty-note">正在获取屏幕预览…</p>
              ) : (
                <div className="screen-grid">
                  {screens.map((s) => (
                    <button
                      key={s.id}
                      aria-label={`裁切 ${s.name}`}
                      disabled={busyImage}
                      onClick={() => openScreenCrop(s)}
                    >
                      <img src={s.preview} alt={s.name} />
                      <span>{s.name}</span>
                    </button>
                  ))}
                  {screens.length === 0 && (
                    <p>无法获取屏幕，请检查系统屏幕录制权限，或手动上传截图。</p>
                  )}
                </div>
              )}
            </>
          )}
        </Modal>
      )}
      {debugMessage && (
        <ContextDebugDialog
          key={debugMessage.id}
          conversationId={debugMessage.conversationId || cid}
          message={debugMessage}
          onClose={() => setDebugMessage(null)}
        />
      )}
      {viewDoc && (
        <Modal title={viewDoc.name || '资料预览'} wide onClose={() => setViewDoc(null)}>
          <Suspense fallback={<p className="empty-note">正在加载资料预览…</p>}>
            <DocumentPreview doc={viewDoc} />
          </Suspense>
        </Modal>
      )}
    </div>
  );
}
