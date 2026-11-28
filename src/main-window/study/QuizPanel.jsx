import React, { useState } from 'react';
import { Button, MessageBody } from '../../components.jsx';
export function QuizPanel({ projectId, history, refresh, onRecord, writing }) {
  const [quiz, setQuiz] = useState(null),
    [answers, setAnswers] = useState({}),
    [count, setCount] = useState(3),
    [focus, setFocus] = useState('');
  const [busy, setBusy] = useState(''),
    [error, setError] = useState('');
  async function request(action, args = {}) {
    setBusy(action);
    setError('');
    try {
      const q = await window.yanstudy.command(action, { projectId, ...args });
      setQuiz(q);
      if (action !== 'studyGrade') setAnswers({});
      await refresh();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy('');
    }
  }
  return (
    <section aria-label="在线自测">
      <div className="study-block">
        <h2>按薄弱点出题</h2>
        <p className="help">
          当前模型根据本项目的错题、疑问和历史提问出题，提交后逐题给分并解释失分原因。
        </p>
        <form
          className="study-tools"
          onSubmit={(e) => {
            e.preventDefault();
            request('studyGenerate', { count, focus });
          }}
        >
          <label>
            题数{' '}
            <input
              aria-label="题数"
              type="number"
              min="1"
              max="10"
              required
              value={count}
              onChange={(e) => setCount(e.target.value)}
            />
          </label>
          <input
            aria-label="练习侧重"
            value={focus}
            onChange={(e) => setFocus(e.target.value)}
            placeholder="选填，例如：重点练翻译"
          />
          <Button disabled={!!busy} className="primary" type="submit">
            {busy === 'studyGenerate' ? '正在出题…' : '生成自测'}
          </Button>
        </form>
      </div>
      {error && (
        <p role="alert" className="message-error">
          {error}
        </p>
      )}
      {quiz && (
        <form
          className="study-block"
          onSubmit={(e) => {
            e.preventDefault();
            request('studyGrade', { id: quiz.id, answers });
          }}
        >
          <h2>
            {quiz.submission ? '批改结果' : '本次自测'}{' '}
            {quiz.submission && (
              <small>
                平均{' '}
                {Math.round(
                  quiz.submission.reduce((n, r) => n + r.score, 0) / quiz.questions.length,
                )}{' '}
                分
              </small>
            )}
          </h2>
          {quiz.questions.map((q, i) => {
            const r = quiz.submission?.[i];
            return (
              <section className="quiz-item" key={quiz.id + q.id}>
                <small>
                  第 {i + 1} 题 · {q.type} · {q.topic}
                </small>
                <MessageBody content={q.prompt} onError={(e) => setError(e.message)} />
                {!!q.options.length && (
                  <ul>
                    {q.options.map((option, index) => (
                      <li key={index}>{option}</li>
                    ))}
                  </ul>
                )}
                {r ? (
                  <>
                    <p>
                      <strong>{r.score} / 100</strong> · 我的答案：{r.answer}
                    </p>
                    <p>{r.feedback}</p>
                    <details>
                      <summary>参考答案与给分点</summary>
                      <p>{q.rubric}</p>
                    </details>
                    {r.score < 100 && (
                      <Button
                        type="button"
                        disabled={!writing}
                        onClick={() =>
                          onRecord({
                            question:
                              q.prompt + (q.options.length ? '\n' + q.options.join('\n') : ''),
                            topics: q.topic,
                            cause: r.feedback,
                            notes:
                              '我的答案：' +
                              r.answer +
                              '\n批改：' +
                              r.feedback +
                              '\n参考：' +
                              q.rubric,
                          })
                        }
                      >
                        记入错题本
                      </Button>
                    )}
                  </>
                ) : (
                  <textarea
                    aria-label={'第 ' + (i + 1) + ' 题答案'}
                    placeholder={
                      q.options.length ? '填写所选选项，可补充理由' : '写下答案和解题过程'
                    }
                    required
                    disabled={!!busy}
                    rows={q.options.length ? 2 : 4}
                    value={answers[q.id] || ''}
                    onChange={(e) => setAnswers((a) => ({ ...a, [q.id]: e.target.value }))}
                  />
                )}
              </section>
            );
          })}
          {!quiz.submission && (
            <Button type="submit" className="primary" disabled={!!busy}>
              {busy === 'studyGrade' ? '正在批改…' : '提交给当前模型批改'}
            </Button>
          )}
        </form>
      )}
      {!!history.length && (
        <div className="study-block">
          <h3>自测记录</h3>
          {history.map((h) => (
            <button
              key={h.id}
              disabled={!!busy}
              className="study-row"
              onClick={() => request('studyQuiz', { id: h.id })}
            >
              {new Date(h.created).toLocaleString('zh-CN')} · {h.count} 题{' '}
              <small>{h.graded ? '已批改' : '待作答'}</small>
            </button>
          ))}
        </div>
      )}
    </section>
  );
}
