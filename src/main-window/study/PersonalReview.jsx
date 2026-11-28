import React from 'react';

export function PersonalReview({ groups, cards, openRecord, openTopic }) {
  const records = new Map(cards.map((card) => [card.id, card]));
  const list = (ids) =>
    ids.map((id) => {
      const card = records.get(id);
      return (
        <div className="review-item" key={id}>
          <button className="review-question" onClick={() => openRecord(card)}>
            {card.question}
          </button>
          {card.cause && <p>{card.cause}</p>}
          <div className="graph-chips">
            {card.topics.map((topic) => (
              <button key={topic} onClick={() => openTopic(topic)}>
                {topic}
              </button>
            ))}
          </div>
        </div>
      );
    });
  return (
    <section aria-label="我的复习难点">
      <h2>我的复习难点</h2>
      {!groups.length && (
        <p className="help">
          还没有个人记录。在项目聊天中点“记入复习”，或在错题与疑问页录入第一题。
        </p>
      )}
      <div className="review-domains">
        {groups.map((group) => (
          <article className="study-block" key={group.domain}>
            <h3>{group.domain}</h3>
            <p className="help">
              {group.mistakes.length} 道错题 · {group.questions.length} 个待解疑问
            </p>
            {group.repeated.map(({ label, cards }) => (
              <details className="review-repeat" key={label}>
                <summary>
                  反复错因 · {label}（{cards.length} 次）
                </summary>
                {list(cards)}
              </details>
            ))}
            {group.mistakes.length > 0 && (
              <>
                <h4>我的错题</h4>
                {list(group.mistakes)}
              </>
            )}
            {group.questions.length > 0 && (
              <>
                <h4>待解疑问</h4>
                {list(group.questions)}
              </>
            )}
            {group.resolved.length > 0 && (
              <details>
                <summary>已弄懂的疑问（{group.resolved.length}）</summary>
                {list(group.resolved)}
              </details>
            )}
          </article>
        ))}
      </div>
    </section>
  );
}
