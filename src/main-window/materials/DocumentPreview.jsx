import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as pdfjs from 'pdfjs-dist/build/pdf.mjs';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { Button } from '../../components.jsx';
import { chunkLocator, highlightRange, pageSegments } from '../../../core/locator.mjs';

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

const TEXT_WINDOW = 140;
const NO_LOCATOR = {
  kind: 'none',
  page: null,
  part: null,
  pageOffset: null,
  offset: null,
  length: 0,
};

// The parser decodes UTF-8 first and falls back to GB18030; the viewer must match it,
// otherwise character offsets would drift from the stored slices.
function decode(bytes) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('gb18030').decode(bytes);
  }
}

function PdfView({ bytes, locator, target }) {
  const [pdf, setPdf] = useState(null);
  const [pageNo, setPageNo] = useState(locator.page || 1);
  const [error, setError] = useState('');
  const [marks, setMarks] = useState([]);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const canvasRef = useRef(null);
  const holderRef = useRef(null);

  useEffect(() => {
    let task;
    let alive = true;
    (async () => {
      try {
        // pdf.js hands the buffer to a worker, so give it a private copy.
        task = pdfjs.getDocument({
          data: new Uint8Array(bytes),
          isEvalSupported: false,
          useSystemFonts: true,
        });
        const loaded = await task.promise;
        if (alive) setPdf(loaded);
      } catch (e) {
        if (alive) setError('PDF 渲染失败：' + e.message);
      }
    })();
    return () => {
      alive = false;
      task?.destroy();
    };
  }, [bytes]);

  useEffect(() => {
    if (pdf && locator.page) setPageNo(locator.page);
  }, [pdf, locator.page]);

  useEffect(() => {
    if (!pdf) return undefined;
    let cancelled = false;
    (async () => {
      try {
        const page = await pdf.getPage(pageNo);
        const base = page.getViewport({ scale: 1 });
        const available = holderRef.current?.clientWidth || 760;
        const scale = Math.max(0.5, Math.min(2.4, (available - 8) / base.width));
        const viewport = page.getViewport({ scale });
        const canvas = canvasRef.current;
        if (!canvas || cancelled) return;
        const dpr = window.devicePixelRatio || 1;
        canvas.width = Math.round(viewport.width * dpr);
        canvas.height = Math.round(viewport.height * dpr);
        canvas.style.width = `${Math.round(viewport.width)}px`;
        canvas.style.height = `${Math.round(viewport.height)}px`;
        setSize({ width: viewport.width, height: viewport.height });
        const context = canvas.getContext('2d');
        await page.render({
          canvasContext: context,
          viewport,
          transform: dpr === 1 ? undefined : [dpr, 0, 0, dpr, 0, 0],
        }).promise;
        if (cancelled) return;
        if (locator.kind !== 'pdf' || locator.page !== pageNo) {
          setMarks([]);
          return;
        }
        const content = await page.getTextContent();
        const { segments, length } = pageSegments(content.items);
        const range = highlightRange(locator, length);
        if (!range || range.to <= range.from) {
          setMarks([]);
          return;
        }
        const rects = [];
        for (const segment of segments) {
          if (segment.end <= range.from || segment.start >= range.to) continue;
          const tx = pdfjs.Util.transform(viewport.transform, segment.item.transform);
          const height = Math.max(8, Math.hypot(tx[2], tx[3]));
          const width = Math.max(3, (segment.item.width || 0) * viewport.scale);
          rects.push({ left: tx[4], top: tx[5] - height, width, height });
        }
        if (!cancelled) setMarks(rects);
      } catch (e) {
        if (!cancelled) setError('PDF 页面渲染失败：' + e.message);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [pdf, pageNo, locator]);

  if (error) return <p className="message-error">{error}</p>;
  return (
    <div className="doc-viewer">
      <div className="doc-toolbar">
        <Button disabled={pageNo <= 1} onClick={() => setPageNo((n) => Math.max(1, n - 1))}>
          上一页
        </Button>
        <span>
          第 {pageNo} / {pdf?.numPages || '—'} 页{target ? ` · 片段位于第 ${locator.page} 页` : ''}
        </span>
        <Button
          disabled={!pdf || pageNo >= pdf.numPages}
          onClick={() => setPageNo((n) => Math.min(pdf?.numPages || 1, n + 1))}
        >
          下一页
        </Button>
        {!!locator.page && locator.page !== pageNo && (
          <Button onClick={() => setPageNo(locator.page)}>回到命中页</Button>
        )}
      </div>
      <div className="pdf-page" ref={holderRef}>
        <canvas ref={canvasRef} style={{ width: size.width, height: size.height }} />
        {marks.map((mark, i) => (
          <i
            key={i}
            className="pdf-mark"
            style={{ left: mark.left, top: mark.top, width: mark.width, height: mark.height }}
          />
        ))}
      </div>
    </div>
  );
}

function TextView({ bytes, locator }) {
  const text = useMemo(() => decode(bytes), [bytes]);
  const lines = useMemo(() => text.split('\n'), [text]);
  const starts = useMemo(() => {
    const offsets = [];
    let cursor = 0;
    for (const line of lines) {
      offsets.push(cursor);
      cursor += line.length + 1;
    }
    return offsets;
  }, [lines]);
  const targetLine = useMemo(() => {
    if (locator.kind !== 'text') return -1;
    const from = locator.offset;
    let found = 0;
    for (let i = 0; i < starts.length; i++) {
      if (starts[i] <= from) found = i;
      else break;
    }
    return found;
  }, [locator, starts]);
  const [start, setStart] = useState(0);
  useEffect(() => {
    setStart(targetLine > 20 ? targetLine - 20 : 0);
  }, [targetLine, text]);
  const end = Math.min(lines.length, start + TEXT_WINDOW);
  const range =
    locator.kind === 'text' ? { from: locator.offset, to: locator.offset + locator.length } : null;

  return (
    <div className="doc-viewer">
      <div className="doc-toolbar">
        <Button disabled={start <= 0} onClick={() => setStart(Math.max(0, start - TEXT_WINDOW))}>
          上一段
        </Button>
        <span>
          第 {start + 1}–{end} 行 / 共 {lines.length} 行
        </span>
        <Button disabled={end >= lines.length} onClick={() => setStart(start + TEXT_WINDOW)}>
          下一段
        </Button>
        {targetLine >= 0 && (
          <Button onClick={() => setStart(Math.max(0, targetLine - 20))}>回到命中行</Button>
        )}
      </div>
      <pre className="text-source">
        {lines.slice(start, end).map((line, offset) => {
          const index = start + offset;
          const from = starts[index];
          if (!range || from + line.length <= range.from || from >= range.to) return `${line}\n`;
          const head = Math.max(0, range.from - from);
          const tail = Math.min(line.length, range.to - from);
          return (
            <React.Fragment key={index}>
              {line.slice(0, head)}
              <mark>{line.slice(head, tail)}</mark>
              {line.slice(tail)}
              {'\n'}
            </React.Fragment>
          );
        })}
      </pre>
    </div>
  );
}

export default function DocumentPreview({ doc }) {
  const [state, setState] = useState({ loading: true });
  const conversationId = doc.scope?.conversationId || null;
  const projectId = doc.scope?.projectId || null;
  useEffect(() => {
    let alive = true;
    setState({ loading: true });
    window.yanstudy
      .command('documentPreview', {
        id: doc.id,
        ...(conversationId ? { conversationId } : {}),
        ...(projectId ? { projectId } : {}),
      })
      .then(
        (data) => alive && setState({ loading: false, data }),
        (e) => alive && setState({ loading: false, error: e.message }),
      );
    return () => {
      alive = false;
    };
  }, [doc.id, conversationId, projectId]);

  // A caller may pass the slice index or the label stored on the message's sources.
  const target = useMemo(() => {
    if (!state.data) return -1;
    if (Number.isInteger(doc.target)) return doc.target;
    if (doc.location) return state.data.chunks.findIndex((c) => c.location === doc.location);
    return -1;
  }, [state.data, doc.target, doc.location]);
  const locator = useMemo(
    () => (state.data ? chunkLocator(state.data.chunks, target) : null),
    [state.data, target],
  );

  if (state.loading) return <p className="empty-note">正在读取原文件…</p>;
  if (state.error) return <p className="message-error">{state.error}</p>;
  const data = state.data;
  const focused = target >= 0 ? target : null;

  if (data.image) {
    return (
      <div className="document-preview">
        <img src={data.image} alt={data.name} />
      </div>
    );
  }
  if (data.hasSource && data.mime === 'application/pdf') {
    return (
      <>
        {focused !== null && locator?.kind === 'pdf' && (
          <p className="help">
            已定位到第 {locator.page} 页 · 段 {locator.part}（黄色为命中片段）
          </p>
        )}
        <PdfView bytes={data.data} locator={locator || NO_LOCATOR} target={focused} />
      </>
    );
  }
  if (data.hasSource && data.mime.startsWith('text/')) {
    return (
      <>
        {focused !== null && locator?.kind === 'text' && (
          <p className="help">已定位到正文 · 段 {locator.part}（黄色为命中片段）</p>
        )}
        <TextView bytes={data.data} locator={locator || NO_LOCATOR} />
      </>
    );
  }
  return (
    <div className="document-preview">
      {!data.hasSource && (
        <p className="help">
          这份资料是在保存原文件之前导入的，只能查看切分后的片段；重新导入同一份文件即可查看原文。
        </p>
      )}
      {data.chunks.map((chunk, i) => (
        <section key={i} className={i === focused ? 'chosen' : ''}>
          <strong>{chunk.location}</strong>
          <pre>{chunk.text}</pre>
        </section>
      ))}
    </div>
  );
}
