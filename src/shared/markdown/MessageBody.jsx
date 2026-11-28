import React from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';

const api = window.yanstudy;

export function MessageBody({ content, onError }) {
  const formatted = content
    .split(/(```[\s\S]*?```)/g)
    .map((part, index) =>
      index % 2
        ? part
        : part
            .replace(/\\\[([\s\S]*?)\\\]/g, '\n$$$$$1$$$$\n')
            .replace(/\\\(([\s\S]*?)\\\)/g, '$$$1$'),
    )
    .join('');
  return (
    <Markdown
      remarkPlugins={[remarkGfm, remarkMath]}
      rehypePlugins={[rehypeKatex]}
      components={{
        a: ({ href, children }) => (
          <a
            href={href}
            onClick={(event) => {
              event.preventDefault();
              api.external(href).catch(onError);
            }}
          >
            {children}
          </a>
        ),
        img: ({ alt }) => <span className="muted">[远程图片：{alt || '未自动加载'}]</span>,
        pre: ({ children }) => (
          <div className="code-block">
            <button
              className="copy-code"
              onClick={(event) =>
                navigator.clipboard
                  .writeText(event.currentTarget.nextSibling.textContent)
                  .catch(onError)
              }
            >
              复制代码
            </button>
            <pre>{children}</pre>
          </div>
        ),
      }}
    >
      {formatted}
    </Markdown>
  );
}
