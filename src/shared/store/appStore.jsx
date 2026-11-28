import React, { createContext, useContext, useEffect, useState, useSyncExternalStore } from 'react';

const initialState = {
  snapshot: null,
  detail: null,
  activeConversationId: null,
  runs: {},
  error: '',
  ready: false,
};

export function createAppStore(api) {
  let state = initialState;
  let detailRequest = 0;
  let snapshotRequest = 0;
  let selectionVersion = 0;
  let refreshTimer = null;
  const progress = new Map();
  const listeners = new Set();
  const update = (patch) =>
    setState(typeof patch === 'function' ? patch(state) : { ...state, ...patch });
  const subscribe = (listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  const setState = (next) => {
    state = next;
    for (const listener of listeners) listener();
  };
  const setError = (error) => update({ error: error.message || String(error) });
  const perform = async (fn) => {
    try {
      return await fn();
    } catch (error) {
      setError(error);
      return undefined;
    }
  };

  const refreshSnapshot = async () =>
    perform(async () => {
      const request = ++snapshotRequest;
      const version = selectionVersion;
      const snapshot = await api.command('snapshot');
      if (request !== snapshotRequest) return;
      for (const [cid, event] of progress)
        if (event.persisted === false && !snapshot.conversations.some((c) => c.id === cid))
          progress.delete(cid);
      const active = state.activeConversationId;
      if (
        version === selectionVersion &&
        active &&
        !snapshot.conversations.some((c) => c.id === active)
      )
        clearConversation();
      update({ snapshot, ready: true });
      return snapshot;
    });

  const withProgress = (detail) => {
    const event = progress.get(detail.conversation.id);
    if (!event) return detail;
    return {
      ...detail,
      messages: detail.messages.map((message) => {
        if (message.id !== event.messageId) return message;
        const next = { ...message };
        if (event.context) next.context = event.context;
        if (event.text !== undefined) next.content = event.text;
        if (event.status) next.status = event.status;
        if (event.error)
          next.context = { ...next.context, error: event.error, errorCode: event.errorCode };
        return next;
      }),
    };
  };

  const refreshDetail = async (id = state.activeConversationId) => {
    if (!id || id !== state.activeConversationId) return;
    const request = ++detailRequest;
    try {
      const detail = await api.command('detail', { id });
      if (state.activeConversationId === id && request === detailRequest)
        update({ detail: withProgress(detail) });
      return detail;
    } catch (error) {
      if (state.activeConversationId === id && request === detailRequest) setError(error);
    }
  };

  const openConversation = (id) => {
    selectionVersion++;
    detailRequest++;
    setState({ ...state, activeConversationId: id, detail: null, runs: state.runs });
    if (id) refreshDetail(id);
  };

  const clearConversation = () => openConversation(null);

  const mutate = async (action, args) => {
    if (action === 'conversationMemory' && state.detail?.conversation?.id === args.id)
      update({
        detail: {
          ...state.detail,
          conversation: { ...state.detail.conversation, ...args },
        },
      });
    if (action === 'settings' && args.recall === undefined)
      update({
        snapshot: { ...state.snapshot, settings: { ...state.snapshot.settings, ...args } },
      });
    try {
      const result = await api.command(action, args);
      await refreshSnapshot();
      if (state.activeConversationId) await refreshDetail();
      return result;
    } catch (error) {
      await refreshSnapshot();
      if (state.activeConversationId) await refreshDetail();
      throw error;
    }
  };

  const createConversation = (projectId) =>
    perform(async () => {
      const version = ++selectionVersion;
      const id = await api.command('createConversation', { projectId: projectId || null });
      if (version === selectionVersion) openConversation(id);
      await refreshSnapshot();
      return id;
    });

  const send = (input) =>
    perform(async () => {
      const target = input.conversationId;
      if (!target || state.runs[target]) return;
      update({ runs: { ...state.runs, [target]: '准备上下文' }, error: '' });
      try {
        const accepted = await api.send({
          ...input,
          requestId: input.requestId ?? crypto.randomUUID(),
        });
        const event = progress.get(target);
        if (accepted.duplicate && (!event || event.persisted === false)) clearRun(target);
        if (state.activeConversationId === target) {
          await refreshDetail(target);
          await refreshSnapshot();
        }
        return true;
      } catch (error) {
        const event = progress.get(target);
        if (!event || event.persisted === false) clearRun(target);
        throw error;
      }
    });

  const stop = (id = state.activeConversationId) => perform(() => api.stop(id));

  const resetFloatingPosition = () => perform(() => api.resetFloatingPosition());

  const updateUiSettings = (patch) =>
    perform(async () => {
      const ui = await api.command('uiSettings', patch);
      if (state.snapshot)
        update({
          snapshot: {
            ...state.snapshot,
            ui: {
              ...state.snapshot.ui,
              floatingBall: ui.floatingBall,
              floatingWidth: ui.floatingWidth,
              floatingOutputHeight: ui.floatingOutputHeight,
              floatingInputHeight: ui.floatingInputHeight,
            },
          },
        });
      return ui;
    });

  const clearRun = (id) =>
    update({ runs: Object.fromEntries(Object.entries(state.runs).filter(([key]) => key !== id)) });

  const applyEvent = (event) => {
    const cid = event.conversationId;
    const previous = progress.get(cid);
    if (event.type === 'settled') {
      if (previous && previous.messageId !== event.messageId) return;
      if (previous?.persisted !== false) progress.delete(cid);
      clearRun(cid);
      refreshSnapshot();
      if (state.activeConversationId === cid) refreshDetail(cid);
      return;
    }
    progress.set(cid, {
      ...(previous?.messageId === event.messageId ? previous : {}),
      messageId: event.messageId,
      ...(event.context && { context: event.context }),
      ...(event.type === 'delta' && { text: event.text, status: 'streaming' }),
      ...(event.type === 'done' && { text: event.text, status: 'complete' }),
      ...(event.type === 'error' && {
        text: event.text,
        status: event.status ?? 'error',
        error: event.error,
        errorCode: event.errorCode,
        persisted: event.persisted,
      }),
    });
    update({
      runs: {
        ...state.runs,
        [cid]: event.type === 'status' ? event.text : state.runs[cid] || '正在生成',
      },
    });
    if (state.activeConversationId !== cid) return;
    if (state.detail) update({ detail: withProgress(state.detail) });
    if (previous?.messageId !== event.messageId || event.type === 'proposal') refreshDetail(cid);
  };

  const scheduleRefresh = () => {
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(async () => {
      await refreshSnapshot();
      if (state.activeConversationId) refreshDetail(state.activeConversationId);
    }, 60);
  };

  const start = () => {
    refreshSnapshot();
    const subscriptions = [];
    const subscribeAgent = api.onEvent || api.onAgentEvent;
    if (subscribeAgent) subscriptions.push(subscribeAgent(applyEvent));
    if (api.onDataChanged) subscriptions.push(api.onDataChanged(scheduleRefresh));
    return () => {
      clearTimeout(refreshTimer);
      for (const unsubscribe of subscriptions) unsubscribe?.();
    };
  };

  return {
    getState: () => state,
    subscribe,
    start,
    setError,
    refreshSnapshot,
    refreshDetail,
    openConversation,
    clearConversation,
    mutate,
    createConversation,
    send,
    stop,
    updateUiSettings,
    resetFloatingPosition,
  };
}

const StoreContext = createContext(null);

export function StoreProvider({ api, children }) {
  const [store] = useState(() => createAppStore(api));
  useEffect(() => store.start(), [store]);
  return <StoreContext.Provider value={store}>{children}</StoreContext.Provider>;
}

export function useStore() {
  const store = useContext(StoreContext);
  if (!store) throw new Error('StoreProvider is missing');
  return store;
}

export function useAppState() {
  const store = useStore();
  return useSyncExternalStore(store.subscribe, store.getState, store.getState);
}
