import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Icon, Button, MessageBody, ImageCropper } from '../components.jsx';
import { useAppState, useStore } from '../shared/store/appStore.jsx';

const api = window.yanstudy;
const ballSize = 56;
const gap = 8;

export function FloatingApp() {
  const store = useStore();
  const appState = useAppState();
  const snapshot = appState.snapshot;
  const runs = appState.runs;
  const detail = appState.detail;
  const cid = appState.activeConversationId;
  const [layout, setLayout] = useState(null);
  const [collapsed, setCollapsed] = useState(true);
  const [projectId, setProjectId] = useState(null);
  const [drafts, setDrafts] = useState({});
  const [screens, setScreens] = useState(null);
  const [cropTarget, setCropTarget] = useState(null);
  const [busyImage, setBusyImage] = useState(false);
  const [clipboardImage, setClipboardImage] = useState(null);
  const [selections, setSelections] = useState({});
  const draftKey = cid ?? `new:${projectId ?? ''}`;
  const draft = drafts[draftKey] ?? '';
  const attachments = (selections[cid] ?? []).filter((id) =>
    detail?.documents.some((d) => d.id === id),
  );
  const [dragging, setDragging] = useState(false);
  const drag = useRef(null);
  const suppressClick = useRef(false);
  const collapseTimer = useRef(null);
  const inputRef = useRef(null);
  const scrollRef = useRef(null);
  const stickRef = useRef(true);
  const seenClipboard = useRef(new Set());
  const selectedSpace = useRef(false);
  const creatingConversation = useRef(false);

  useEffect(() => {
    const unsubscribe = api.onLayout((payload) => {
      setLayout(payload.layout);
      setCollapsed(payload.collapsed);
      if (!payload.collapsed) setTimeout(() => inputRef.current?.focus(), 80);
    });
    return unsubscribe;
  }, []);

  useEffect(() => {
    if (snapshot && projectId && !snapshot.projects.some((project) => project.id === projectId)) {
      setProjectId(null);
      return;
    }
    if (!snapshot || cid || projectId || selectedSpace.current) return;
    const first = snapshot.conversations[0];
    if (first) {
      selectedSpace.current = true;
      setProjectId(first.projectId);
      store.openConversation(first.id);
    }
  }, [snapshot, cid, projectId, store]);

  useEffect(() => {
    if (stickRef.current && scrollRef.current)
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
  }, [detail]);

  const conversations = useMemo(
    () =>
      (snapshot?.conversations || []).filter(
        (conversation) => conversation.projectId === (projectId || null),
      ),
    [snapshot, projectId],
  );
  const projects = snapshot?.projects || [];
  const running = cid ? runs[cid] : '';

  const expand = async () => {
    clearTimeout(collapseTimer.current);
    const result = await api.expand();
    if (result) setLayout(result);
    setCollapsed(false);
    setTimeout(() => inputRef.current?.focus(), 80);
  };

  const collapse = async () => {
    setCollapsed(true);
    clearTimeout(collapseTimer.current);
    collapseTimer.current = setTimeout(() => api.collapse().catch(store.setError), 150);
  };

  const toggle = () => (collapsed ? expand() : collapse());

  useEffect(() => {
    if (collapsed) return undefined;
    const onKeyDown = (event) => {
      if (event.key === 'Escape') collapse();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [collapsed]);

  const onBallPointerDown = (event) => {
    if (!collapsed) return;
    try {
      event.currentTarget.setPointerCapture?.(event.pointerId);
    } catch {
      // Pointer capture is best effort; dragging still works without it.
    }
    drag.current = {
      moved: false,
      startX: event.screenX,
      startY: event.screenY,
      winX: window.screenX,
      winY: window.screenY,
      lastX: window.screenX,
      lastY: window.screenY,
    };
  };
  const onBallPointerMove = (event) => {
    const state = drag.current;
    if (!state) return;
    const dx = event.screenX - state.startX;
    const dy = event.screenY - state.startY;
    if (Math.abs(dx) < 4 && Math.abs(dy) < 4) return;
    state.moved = true;
    state.lastX = state.winX + dx;
    state.lastY = state.winY + dy;
    setDragging(true);
    api.drag({ x: state.lastX, y: state.lastY }).catch(() => {});
  };
  const onBallPointerUp = () => {
    const state = drag.current;
    drag.current = null;
    setDragging(false);
    if (!state) return;
    if (state.moved)
      api.command('floatingPosition', { x: state.lastX, y: state.lastY }).catch(store.setError);
    else {
      suppressClick.current = true;
      toggle();
    }
  };

  const changeProject = (value) => {
    selectedSpace.current = true;
    const next = value || null;
    setProjectId(next);
    const list = (snapshot?.conversations || []).filter(
      (conversation) => conversation.projectId === next,
    );
    if (list[0]) store.openConversation(list[0].id);
    else store.clearConversation();
  };

  const changeConversation = (value) => {
    selectedSpace.current = true;
    const next = value || null;
    if (next) store.openConversation(next);
    else store.clearConversation();
  };

  const newConversation = async () => {
    if (creatingConversation.current) return;
    creatingConversation.current = true;
    selectedSpace.current = true;
    try {
      const id = await store.createConversation(projectId);
      if (id && !cid && store.getState().activeConversationId === id)
        setDrafts((previous) => ({
          ...previous,
          [id]: previous[draftKey] ?? '',
          [draftKey]: '',
        }));
      return id;
    } finally {
      creatingConversation.current = false;
    }
  };

  const openScreens = async () => {
    const target = cid || (await newConversation());
    if (!target || store.getState().activeConversationId !== target) return;
    setCropTarget(null);
    setScreens([]);
    try {
      setScreens(await api.screens());
    } catch (error) {
      store.setError(error);
      setScreens(null);
    }
  };

  const closeScreens = () => {
    setCropTarget(null);
    setScreens(null);
    api.dismissScreens().catch(() => {});
  };

  const openCrop = async (source) => {
    setBusyImage(true);
    try {
      setCropTarget(await api.screenPreview({ sourceId: source.id }));
    } catch (error) {
      store.setError(error);
    } finally {
      setBusyImage(false);
    }
  };

  const attachCrop = async (crop) => {
    if (!cropTarget || !cid) return;
    const target = cid;
    setBusyImage(true);
    try {
      const id = await api.attachScreen({ sourceId: cropTarget.id, conversationId: target, crop });
      setSelections((s) => ({ ...s, [target]: [...(s[target] || []), id] }));
      closeScreens();
      await store.refreshDetail(target);
    } catch (error) {
      store.setError(error);
    } finally {
      setBusyImage(false);
    }
  };

  const refreshClipboard = () =>
    api.clipboardImage().then(
      (image) =>
        setClipboardImage(image && !seenClipboard.current.has(image.signature) ? image : null),
      () => setClipboardImage(null),
    );

  useEffect(() => {
    if (collapsed || !cid || clipboardImage) {
      if (collapsed || !cid) setClipboardImage(null);
      return undefined;
    }
    refreshClipboard();
    window.addEventListener('focus', refreshClipboard);
    const timer = setInterval(refreshClipboard, 3000);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', refreshClipboard);
    };
  }, [collapsed, cid, clipboardImage]);

  const addClipboardImage = async () => {
    const target = cid || (await newConversation());
    if (!target) return;
    setBusyImage(true);
    try {
      const { id, signature } = await api.attachClipboard({ conversationId: target });
      seenClipboard.current.add(signature);
      setClipboardImage(null);
      setSelections((s) => ({ ...s, [target]: [...(s[target] || []), id] }));
      await store.refreshDetail(target);
    } catch (error) {
      store.setError(error);
    } finally {
      setBusyImage(false);
    }
  };

  const send = async () => {
    if ((!draft.trim() && !attachments.length) || running) return;
    const content = draft.trim();
    const target = cid || (await newConversation());
    if (!target) return;
    stickRef.current = true;
    if (await store.send({ conversationId: target, content, attachments, regenerate: false })) {
      setDrafts((d) => (d[target] === draft ? { ...d, [target]: '' } : d));
      setSelections((s) => ({
        ...s,
        [target]: (s[target] || []).filter((id) => !attachments.includes(id)),
      }));
    }
  };

  const outputStyle = layout ? { height: Math.max(0, layout.ballTop - gap) } : {};
  const inputStyle = layout ? { top: layout.ballTop + ballSize + gap, bottom: 0 } : {};
  const ballStyle = layout ? { left: layout.ballLeft, top: layout.ballTop } : { left: 10, top: 10 };

  return (
    <div
      className={`floating-root ${collapsed ? 'is-collapsed' : 'is-expanded'} ${dragging ? 'is-dragging' : ''}`}
    >
      <button
        type="button"
        className="floating-ball"
        style={ballStyle}
        aria-label={collapsed ? '打开研伴输入' : '收起研伴输入'}
        aria-expanded={!collapsed}
        onPointerDown={onBallPointerDown}
        onPointerMove={onBallPointerMove}
        onPointerUp={onBallPointerUp}
        onClick={() => {
          if (suppressClick.current) {
            suppressClick.current = false;
            return;
          }
          toggle();
        }}
      >
        <Icon name="book" size={24} />
      </button>

      {!collapsed && layout && (
        <>
          <section
            className="floating-output"
            style={outputStyle}
            ref={scrollRef}
            onScroll={(event) => {
              const el = event.currentTarget;
              stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
            }}
          >
            {!detail?.messages.length ? (
              <p className="floating-empty">输入问题，开始一段新对话。</p>
            ) : (
              <div className="floating-messages">
                {detail.messages.map((message) => (
                  <article key={message.id} className={`floating-message ${message.role}`}>
                    {message.role === 'assistant' ? (
                      <>
                        {!!message.context?.memories?.length && (
                          <p className="floating-recall">
                            <Icon name="memory" size={12} />
                            已召回 {message.context.memories.length} 条记忆：
                            {message.context.memories.map((m) => m.topic).join('、')}
                          </p>
                        )}
                        {message.content ? (
                          <MessageBody content={message.content} onError={store.setError} />
                        ) : message.context?.error ? null : message.status === 'streaming' ? (
                          <span className="thinking">正在准备回答</span>
                        ) : (
                          <span className="muted">尚未生成回答</span>
                        )}
                        {message.context?.error && (
                          <p className="floating-error">{message.context.error}</p>
                        )}
                      </>
                    ) : (
                      <p>{message.content}</p>
                    )}
                  </article>
                ))}
              </div>
            )}
          </section>

          <section className="floating-input" style={inputStyle}>
            {appState.error && (
              <p className="floating-error" role="alert">
                {appState.error}
              </p>
            )}
            {!!attachments.length && (
              <div className="floating-chips">
                {attachments.map((id) => (
                  <button
                    key={id}
                    className="chip"
                    onClick={() =>
                      setSelections((s) => ({
                        ...s,
                        [cid]: (s[cid] || []).filter((item) => item !== id),
                      }))
                    }
                  >
                    <Icon name="file" size={12} />
                    {detail?.documents.find((document) => document.id === id)?.name || '屏幕截图'}
                    <Icon name="close" size={12} />
                  </button>
                ))}
              </div>
            )}
            <textarea
              ref={inputRef}
              aria-label="悬浮球消息"
              placeholder="输入问题…"
              value={draft}
              onChange={(event) => {
                const value = event.target.value;
                setDrafts((d) => ({ ...d, [draftKey]: value }));
              }}
              onPaste={(event) => {
                const data = event.clipboardData;
                if (!data) return;
                const hasText = data.getData('text/plain');
                const hasImage = [...(data.items ?? [])].some((item) =>
                  item.type.startsWith('image/'),
                );
                if (hasText || !(hasImage || clipboardImage)) return;
                event.preventDefault();
                addClipboardImage();
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  send();
                }
              }}
            />
            <div className="floating-tools">
              <select
                aria-label="选择项目"
                value={projectId || ''}
                onChange={(event) => changeProject(event.target.value)}
              >
                <option value="">普通会话</option>
                {projects.map((project) => (
                  <option key={project.id} value={project.id}>
                    {project.name}
                  </option>
                ))}
              </select>
              <select
                aria-label="选择对话"
                value={cid || ''}
                onChange={(event) => changeConversation(event.target.value)}
              >
                <option value="">未选择对话</option>
                {conversations.map((conversation) => (
                  <option key={conversation.id} value={conversation.id}>
                    {conversation.name}
                  </option>
                ))}
              </select>
              {clipboardImage && (
                <Button
                  icon="image"
                  title={`剪贴板图片 ${clipboardImage.width}×${clipboardImage.height}`}
                  aria-label="添加剪贴板图片"
                  disabled={busyImage}
                  onClick={addClipboardImage}
                />
              )}
              <Button icon="screen" title="截取屏幕" aria-label="截取屏幕" onClick={openScreens} />
              <Button icon="plus" title="开启新的对话" onClick={newConversation} />
              {running ? (
                <Button icon="stop" onClick={() => store.stop(cid)}>
                  停止
                </Button>
              ) : (
                <Button
                  className="primary"
                  icon="send"
                  aria-label="发送消息"
                  disabled={!draft.trim() && !attachments.length}
                  onClick={send}
                />
              )}
            </div>
          </section>

          {screens && (
            <div className="floating-screen-picker">
              <header>
                <strong>{cropTarget ? '裁切截图' : '选择屏幕内容'}</strong>
                <Button icon="close" aria-label="关闭屏幕选择" onClick={closeScreens} />
              </header>
              {cropTarget ? (
                <div className="floating-cropper">
                  <ImageCropper
                    source={cropTarget}
                    busy={busyImage}
                    onCancel={() => setCropTarget(null)}
                    onConfirm={attachCrop}
                  />
                </div>
              ) : screens.length ? (
                <div className="floating-screen-grid">
                  {screens.map((source) => (
                    <button
                      key={source.id}
                      aria-label={`裁切 ${source.name}`}
                      disabled={busyImage}
                      onClick={() => openCrop(source)}
                    >
                      <img src={source.preview} alt={source.name} />
                      <span>{source.name}</span>
                    </button>
                  ))}
                </div>
              ) : (
                <p className="floating-empty">正在获取屏幕预览…</p>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
