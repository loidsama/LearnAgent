import React, { useEffect, useRef, useState } from 'react';
import { Modal, Button, FormField } from '../../components.jsx';

export function CardEditor({ initial, projectId, documents, cards, save, close }) {
  const [form, setForm] = useState({
    kind: '错题',
    question: '',
    notes: '',
    topics: '',
    documentId: '',
    ...initial,
  });
  const [busy, setBusy] = useState(''),
    [error, setError] = useState('');
  const change = (key, value) => setForm((f) => ({ ...f, [key]: value }));
  const words = [form.question, form.topics, form.notes].join(' ').normalize('NFKC').toLowerCase();
  const related = cards.filter(
    (c) =>
      c.id !== form.id && c.topics.some((t) => words.includes(t.normalize('NFKC').toLowerCase())),
  );
  const run = async (action) => {
    setBusy(action);
    setError('');
    try {
      if (action === 'import') {
        const result = await window.yanstudy.import({ projectId });
        if (result.added[0]) change('documentId', result.added[0]);
        if (result.errors.length) setError(result.errors.join('\n'));
      } else if (action === 'analyze') {
        const result = await window.yanstudy.command('studyAnalyze', { ...form, projectId });
        setForm((f) => ({ ...f, ...result, topics: result.topics.join('、') }));
      } else {
        const id = await window.yanstudy.command('studySave', {
          ...form,
          projectId,
          topics: form.topics
            .split(/[,，、\n]/)
            .map((t) => t.trim())
            .filter(Boolean),
        });
        await save(id);
      }
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy('');
    }
  };
  const started = useRef(false);
  useEffect(() => {
    if (initial.autoAnalyze && !started.current) {
      started.current = true;
      run('analyze');
    }
  }, [initial.autoAnalyze]);
  return (
    <Modal title={form.id ? '编辑复习记录' : '确认复习草稿'} wide onClose={close}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          run('save');
        }}
      >
        <fieldset disabled={!!busy} className="study-fieldset">
          {initial.autoAnalyze && (
            <details>
              <summary>核对原提问与回答</summary>
              <p className="study-original">{initial.question}</p>
              {initial.notes && <p className="study-original">{initial.notes}</p>}
            </details>
          )}
          <div className="study-tools">
            <select
              aria-label="记录类型"
              value={form.kind}
              onChange={(e) => change('kind', e.target.value)}
            >
              <option>错题</option>
              <option>疑问</option>
            </select>
            <input
              aria-label="所属领域"
              list="study-domains"
              placeholder="所属领域（可选）"
              value={form.domain || ''}
              onChange={(e) => change('domain', e.target.value)}
            />
            <datalist id="study-domains">
              {[...new Set(cards.map((c) => c.domain).filter(Boolean))].map((d) => (
                <option key={d} value={d} />
              ))}
            </datalist>
            <select
              aria-label="题目来源资料"
              value={form.documentId}
              onChange={(e) => change('documentId', e.target.value)}
            >
              <option value="">无来源资料</option>
              {documents.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
              {form.documentId && !documents.some((d) => d.id === form.documentId) && (
                <option value={form.documentId}>已选附件</option>
              )}
            </select>
            <Button type="button" onClick={() => run('import')}>
              上传题目
            </Button>
          </div>
          <FormField label="题目或疑问">
            <textarea
              required
              rows={3}
              value={form.question}
              onChange={(e) => change('question', e.target.value)}
            />
          </FormField>
          {form.kind === '错题' && (
            <FormField label="具体错因">
              <input
                value={form.cause || ''}
                onChange={(e) => change('cause', e.target.value)}
                placeholder="例如，把 Cache 行数当成了组数"
              />
            </FormField>
          )}
          <FormField label={form.kind === '错题' ? '订正规则' : '解答或待厘清之处'}>
            <textarea
              required
              rows={4}
              value={form.notes}
              onChange={(e) => change('notes', e.target.value)}
            />
          </FormField>
          {form.kind === '疑问' && (
            <label className="study-resolved">
              <input
                type="checkbox"
                checked={!!form.resolved}
                onChange={(e) => change('resolved', e.target.checked)}
              />
              已弄懂这个疑问
            </label>
          )}
          <FormField label="知识点（用顿号分隔）">
            <input
              required
              value={form.topics}
              onChange={(e) => change('topics', e.target.value)}
              placeholder="例如：页面置换、缺页中断"
            />
          </FormField>
          {!!related.length && (
            <details className="study-related">
              <summary>找到 {related.length} 条相关历史记录</summary>
              {related.map((c) => (
                <div key={c.id}>
                  <strong>{c.question}</strong>
                  <p>{c.notes}</p>
                </div>
              ))}
            </details>
          )}
          {error && (
            <p role="alert" className="message-error">
              {error}
            </p>
          )}
          <div className="modal-actions">
            <Button
              type="button"
              disabled={!form.question.trim() && !form.documentId && !form.notes.trim()}
              onClick={() => run('analyze')}
            >
              {busy === 'analyze' ? '正在归纳…' : '用当前模型归纳'}
            </Button>
            <Button type="submit" className="primary">
              保存到项目记忆
            </Button>
          </div>
        </fieldset>
      </form>
    </Modal>
  );
}
