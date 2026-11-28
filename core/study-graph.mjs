import { normalize } from './text.mjs';
import { exampleEvidence } from './study-examples.mjs';

// A project-wide learning map: 领域 groups 考点, 考点 connect to each other only
// when they are genuinely related. Containment is expressed by `domainId`, never
// by an edge, so a parent never draws a line to its own children.
export const UNGROUPED = '未归类';

const MAX_EDGES = 600;
const pair = (a, b) => (a < b ? a + '\u0000' + b : b + '\u0000' + a);

export function buildStudyGraph({ cards = [], documents = [], links = [] }) {
  const topicCards = new Map();
  const topicDocs = new Map();
  const passages = new Map();
  const topicDomain = new Map();
  const domainCards = new Map();
  const cardDomain = new Map();

  const addTo = (map, key, value) => {
    if (!map.has(key)) map.set(key, new Set());
    map.get(key).add(value);
  };
  const claim = (topics, domain) => {
    for (const t of topics) if (!topicDomain.has(t)) topicDomain.set(t, domain);
  };

  // 第一遍只处理已声明领域的记录，为后续记录提供推断依据。
  const resolved = [];
  for (const card of cards) {
    const declared = (card.domain || '').trim();
    const topics = (card.topics || []).map((t) => t.trim()).filter(Boolean);
    resolved.push({ card, declared, topics });
    if (declared)
      claim(
        topics.filter((t) => t !== declared),
        declared,
      );
  }
  // 第二遍：按已有关考点的归属推断领域，仍有歧义就归入未归类。
  for (const item of resolved) {
    const { card, declared, topics } = item;
    let domain = declared;
    if (!domain) {
      const found = new Set(
        topics.map((t) => topicDomain.get(t)).filter((d) => d && d !== UNGROUPED),
      );
      domain = found.size === 1 ? [...found][0] : UNGROUPED;
      claim(topics, domain);
    }
    cardDomain.set(card.id, domain);
    addTo(domainCards, domain, card.id);
    for (const t of topics) {
      if (t === domain) continue;
      addTo(topicCards, t, card.id);
    }
  }

  const edges = new Map();
  const link = (a, b, weight, evidence) => {
    if (!a || !b || a === b) return;
    const key = pair(a, b);
    const current = edges.get(key);
    if (current) {
      current.weight += weight;
      current.evidence.push(evidence);
      return;
    }
    edges.set(key, { source: a, target: b, weight, evidence: [evidence] });
  };

  // 同一条记录里出现的考点互为关联。
  for (const { card, topics } of resolved) {
    const labels = topics.filter((t) => t !== cardDomain.get(card.id));
    for (let i = 0; i < labels.length; i++)
      for (let j = i + 1; j < labels.length; j++)
        link(labels[i], labels[j], card.isExample ? 1 : 3, { kind: 'card', cardId: card.id });
  }

  // 资料片段：模型标注的考点直接采用；正文里出现已有考点名的也算同源，
  // 这样一道题就能回到讲义原文，而不需要事先标注每一段。
  const annotated = new Set();
  for (const doc of documents)
    for (const chunk of doc.chunks || [])
      for (const tag of chunk.concepts || []) if (tag) annotated.add(tag);
  const known = new Set([...topicCards.keys(), ...annotated]);
  for (const doc of documents) {
    for (const [ordinal, chunk] of (doc.chunks || []).entries()) {
      const concepts = [...new Set(chunk.concepts || [])].filter(Boolean);
      const body = normalize(chunk.text || '');
      const hits = [...known].filter((t) => body.includes(normalize(t)));
      const tags = [...new Set([...concepts, ...hits])];
      const passage = { documentId: doc.id, ordinal, location: chunk.location };
      for (const tag of tags) {
        addTo(topicDocs, tag, doc.id);
        if (!passages.has(tag)) passages.set(tag, []);
        passages.get(tag).push(passage);
        if (!topicDomain.has(tag)) topicDomain.set(tag, UNGROUPED);
      }
      // 只有短片段才当作共现，长页面会把整章考点连成一团。
      if (tags.length < 2 || tags.length > 4) continue;
      const weight = Number((1 / Math.sqrt(tags.length - 1)).toFixed(3));
      for (let i = 0; i < tags.length; i++)
        for (let j = i + 1; j < tags.length; j++)
          link(tags[i], tags[j], weight, { kind: 'segment', ...passage });
    }
  }

  // 人工或模型给出的关联。
  for (const row of links) {
    if (!row?.a || !row?.b) continue;
    const reasons = row.kind === 'curated' && exampleEvidence(row.a, row.b);
    for (const evidence of reasons || [{ kind: row.kind, reason: row.reason }])
      link(row.a, row.b, evidence.kind === 'sequence' ? 0.25 : Number(row.weight) || 1.5, evidence);
  }

  // 把资料单独带进图的考点也纳入，再按实际节点过滤边。
  const topics = new Set([...topicCards.keys(), ...topicDocs.keys()]);
  const domainOf = (label) => topicDomain.get(label) || UNGROUPED;
  const domainNames = new Set([...domainCards.keys(), ...[...topics].map(domainOf)]);
  // 考点名与领域同名时它代表的就是这个领域本身，不再重复建节点。
  const topicLabels = [...topics].filter((t) => !domainNames.has(t));
  const visible = new Set(topicLabels);
  for (const [key, edge] of edges)
    if (!visible.has(edge.source) || !visible.has(edge.target)) edges.delete(key);

  const kept = [...edges.values()]
    .sort((a, b) => b.weight - a.weight)
    .slice(0, MAX_EDGES)
    .map((e) => ({
      source: e.source,
      target: e.target,
      weight: Number(e.weight.toFixed(3)),
      kinds: [...new Set(e.evidence.map((item) => item.kind))].sort(),
      evidence: e.evidence,
    }));

  const neighbors = new Map();
  for (const edge of kept) {
    addTo(neighbors, edge.source, edge.target);
    addTo(neighbors, edge.target, edge.source);
  }

  const nodes = [];
  const domains = [];
  const personal = [];
  const byId = new Map(cards.map((c) => [c.id, c]));
  for (const domain of domainNames) {
    const members = topicLabels.filter((t) => domainOf(t) === domain);
    const domainNode = {
      id: 'd:' + domain,
      label: domain,
      kind: 'domain',
      domain,
      cards: [...(domainCards.get(domain) || new Set())],
      documents: [...new Set(members.flatMap((t) => [...(topicDocs.get(t) || new Set())]))],
      neighbors: [],
      topics: members,
    };
    nodes.push(domainNode);
    const mine = domainNode.cards.map((id) => byId.get(id)).filter((c) => !c.isExample);
    if (mine.length) {
      const causes = new Map();
      for (const c of mine) {
        if (c.kind !== '错题' || !c.cause?.trim()) continue;
        const key = normalize(c.cause.trim());
        if (!causes.has(key)) causes.set(key, { label: c.cause.trim(), cards: [] });
        causes.get(key).cards.push(c.id);
      }
      personal.push({
        domain,
        mistakes: mine.filter((c) => c.kind === '错题').map((c) => c.id),
        questions: mine.filter((c) => c.kind === '疑问' && !c.resolved).map((c) => c.id),
        resolved: mine.filter((c) => c.kind === '疑问' && c.resolved).map((c) => c.id),
        repeated: [...causes.values()]
          .filter((group) => group.cards.length > 1)
          .sort((a, b) => b.cards.length - a.cards.length),
      });
    }
    domains.push({
      id: domainNode.id,
      label: domain,
      cards: domainNode.cards.length,
      documents: domainNode.documents.length,
      topics: members.length,
    });
  }
  for (const label of topicLabels) {
    nodes.push({
      id: label,
      label,
      kind: 'topic',
      domain: domainOf(label),
      domainId: 'd:' + domainOf(label),
      cards: [...(topicCards.get(label) || new Set())],
      documents: [...(topicDocs.get(label) || new Set())],
      passages: passages.get(label) || [],
      neighbors: [...(neighbors.get(label) || new Set())],
    });
  }

  // 领域节点只承载归属信息，不参与连线；这里给出它的成员数量供界面显示。
  for (const node of nodes)
    if (node.kind === 'domain') node.degree = node.topics.length;
    else node.degree = node.neighbors.length;

  return {
    personal,
    nodes,
    edges: kept,
    domains: domains.sort((a, b) => b.cards - a.cards || a.label.localeCompare(b.label, 'zh')),
    stats: {
      cards: cards.length,
      topics: topicLabels.length,
      domains: domainNames.size,
      links: kept.length,
      ungrouped: topicLabels.filter((t) => domainOf(t) === UNGROUPED).length,
    },
  };
}
