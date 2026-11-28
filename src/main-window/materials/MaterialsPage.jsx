import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Button, Icon } from '../../components.jsx';
import './materials.css';

const api = window.yanstudy;

const formatSize = (bytes) => {
  if (!bytes) return '—';
  if (bytes >= 1048576) return `${(bytes / 1048576).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
};
const formatTime = (value) =>
  value
    ? new Date(value).toLocaleString('zh-CN', {
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
      })
    : '—';
const formatKind = (mime) =>
  mime === 'application/pdf'
    ? 'PDF'
    : mime.startsWith('image/')
      ? '图片'
      : mime.startsWith('text/')
        ? '文字'
        : mime;

export function MaterialsPage({ project, preview }) {
  const [rows, setRows] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [filter, setFilter] = useState('');
  const [open, setOpen] = useState('');
  const [chunks, setChunks] = useState({});
  const [confirming, setConfirming] = useState('');
  const request = useRef(0);

  const load = useCallback(async () => {
    const version = ++request.current;
    try {
      const rows = await api.command('projectMaterials', { projectId: project.id });
      if (version === request.current) setRows(rows);
    } catch (error) {
      if (version === request.current) setError(error.message);
    }
  }, [project.id]);
  useEffect(() => {
    load();
    const off = api.onDataChanged((change) => {
      if (
        change.projectId === project.id ||
        change.documentId ||
        change.conversationId ||
        change.memoryProjectId === project.id
      )
        load();
    });
    return () => {
      request.current++;
      off();
    };
  }, [load, project.id]);

  const scopeOf = (row) =>
    row.conversationId ? { conversationId: row.conversationId } : { projectId: project.id };

  async function toggle(row) {
    if (open === row.id) {
      setOpen('');
      return;
    }
    setOpen(row.id);
    setError('');
    if (!chunks[row.id])
      try {
        const outline = await api.command('documentOutline', { id: row.id, ...scopeOf(row) });
        setChunks((all) => ({ ...all, [row.id]: outline.chunks }));
      } catch (e) {
        setError(e.message);
      }
  }
  async function importFiles() {
    setBusy(true);
    setError('');
    try {
      const result = await api.import({ projectId: project.id });
      if (result.errors.length) setError(result.errors.join('\n'));
      await load();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  async function archive(row) {
    setBusy(true);
    setError('');
    try {
      await api.command('archiveDocument', {
        id: row.id,
        conversationId: row.conversationId,
        projectId: project.id,
      });
      await load();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  async function remove(row) {
    setBusy(true);
    setError('');
    try {
      await api.command('deleteProjectDocument', { projectId: project.id, id: row.id });
      setConfirming('');
      setChunks((all) => {
        const next = { ...all };
        delete next[row.id];
        return next;
      });
      await load();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }

  const visible = (rows || []).filter((row) =>
    row.name.toLowerCase().includes(filter.trim().toLowerCase()),
  );
  const stored = (rows || []).filter((row) => row.hasSource).length;

  return (
    <div className="materials-page">
      <div className="materials-head">
        <div>
          <h2>项目资料</h2>
          <p className="help">
            共 {rows?.length || 0} 份资料，其中 {stored}{' '}
            份保存了原文件。原文件存在本机数据库，可逐页查看并定位到命中片段。
          </p>
        </div>
        <div className="materials-actions">
          <input
            aria-label="搜索资料"
            placeholder="搜索文件名"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
          <Button icon="plus" disabled={busy} onClick={importFiles}>
            {busy ? '正在处理…' : '导入资料'}
          </Button>
        </div>
      </div>
      {error && (
        <p role="alert" className="message-error">
          {error}
        </p>
      )}
      {rows === null ? (
        <p className="help">正在读取项目资料…</p>
      ) : (
        <div className="materials-list">
          {visible.map((row) => (
            <div className="material-row" key={row.id}>
              <div className="material-main">
                <button
                  className="material-name"
                  onClick={() => preview({ id: row.id, name: row.name, scope: scopeOf(row) })}
                >
                  <Icon name={row.mime.startsWith('image/') ? 'image' : 'file'} />
                  <span>
                    <strong>{row.name}</strong>
                    <small>
                      {formatKind(row.mime)} · {formatSize(row.size)} · {row.chunkCount} 个片段 ·{' '}
                      {row.scope === 'conversation'
                        ? `会话附件 · ${row.conversationName || '已删除的会话'}`
                        : row.inLibrary
                          ? '项目知识库'
                          : '项目资料'}{' '}
                      · {formatTime(row.created)}
                    </small>
                  </span>
                </button>
                <div className="material-badges">
                  {row.hasSource ? (
                    <span className="badge ok">原文件</span>
                  ) : (
                    <span className="badge warn">无原文件</span>
                  )}
                  {row.archived && <span className="badge">已入知识库</span>}
                </div>
                <div className="material-actions">
                  <Button onClick={() => toggle(row)}>
                    {open === row.id ? '收起片段' : '片段'}
                  </Button>
                  <Button
                    onClick={() =>
                      preview({
                        id: row.id,
                        name: row.name,
                        scope: scopeOf(row),
                      })
                    }
                  >
                    预览原文件
                  </Button>
                  {row.scope === 'conversation' &&
                    !row.archived &&
                    !row.mime.startsWith('image/') && (
                      <Button disabled={busy} onClick={() => archive(row)}>
                        加入知识库
                      </Button>
                    )}
                  {confirming === row.id ? (
                    <>
                      <Button onClick={() => setConfirming('')}>取消</Button>
                      <Button className="danger" disabled={busy} onClick={() => remove(row)}>
                        确认删除
                      </Button>
                    </>
                  ) : (
                    <Button
                      icon="trash"
                      aria-label={`删除 ${row.name}`}
                      onClick={() => setConfirming(row.id)}
                    />
                  )}
                </div>
              </div>
              {open === row.id && (
                <div className="material-chunks">
                  {(chunks[row.id] || []).map((chunk, index) => (
                    <div className="material-chunk" key={index}>
                      <button
                        onClick={() =>
                          preview({
                            id: row.id,
                            name: row.name,
                            scope: scopeOf(row),
                            target: index,
                          })
                        }
                      >
                        <span>{chunk.location}</span>
                        <small>{chunk.text.slice(0, 90)}</small>
                      </button>
                    </div>
                  ))}
                  {!chunks[row.id] && <p className="help">正在读取片段…</p>}
                  {chunks[row.id] && !chunks[row.id].length && (
                    <p className="help">这份资料没有文字片段（图片按题目笔记检索）。</p>
                  )}
                </div>
              )}
            </div>
          ))}
          {!visible.length && (
            <p className="empty-note">
              {filter
                ? '没有匹配的资料。'
                : '还没有资料。导入 TXT、Markdown、CSV、JSON、文本 PDF 或图片后即可在这里管理。'}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
