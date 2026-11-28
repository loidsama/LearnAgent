// Recall scoring, thresholds and budgets for long-term memory and materials.
// Everything tunable lives in RECALL_DEFAULTS and can be overridden through settings.recall.
import { estimate, normalize, terms } from './text.mjs';

import { RECALL_DEFAULTS, RECALL_FIELDS } from './recall-settings.mjs';
export { RECALL_DEFAULTS } from './recall-settings.mjs';

// Query-only fillers. They are never treated as evidence of relevance.
export const STOPWORDS = new Set([
  '怎么',
  '什么',
  '如何',
  '可以',
  '一下',
  '帮我',
  '请问',
  '这道',
  '道题',
  '这题',
  '那道',
  '题目',
  '我们',
  '你们',
  '他们',
  '这个',
  '那个',
  '这些',
  '那些',
  '就是',
  '还是',
  '因为',
  '所以',
  '但是',
  '如果',
  '已经',
  '应该',
  '需要',
  '现在',
  '然后',
  '一个',
  '没有',
  '不是',
  '能否',
  '是否',
  '多少',
  '为什么',
  '什么样',
  'the',
  'and',
  'for',
  'with',
  'this',
  'that',
  'what',
  'how',
  'please',
  'can',
  'you',
  'are',
  'was',
  'will',
  'from',
  'have',
  'about',
]);

const clone = (value) => JSON.parse(JSON.stringify(value));
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

function readPath(source, path) {
  return path.reduce((node, key) => (node == null ? undefined : node[key]), source);
}

function writePath(target, path, value) {
  const last = path.at(-1);
  const parent = path.slice(0, -1).reduce((node, key) => {
    node[key] ??= {};
    return node[key];
  }, target);
  parent[last] = value;
}

const fieldValue = (raw, field) => {
  const number = Number(raw);
  if (!Number.isFinite(number)) return null;
  const bounded = clamp(number, field.min, field.max);
  return field.int ? Math.round(bounded) : Math.round(bounded * 1000) / 1000;
};

// Effective configuration: defaults merged with whatever the user saved.
export function recallConfig(store) {
  const stored = store?.setting?.('recall', {}) ?? {};
  const config = clone(RECALL_DEFAULTS);
  for (const field of RECALL_FIELDS) {
    const value = fieldValue(readPath(stored, field.path), field);
    if (value !== null) writePath(config, field.path, value);
  }
  return config;
}

// Persists a partial patch, clamping it to safe bounds so a typo cannot disable recall.
export function saveRecallSettings(store, patch = {}) {
  const config = recallConfig(store);
  for (const field of RECALL_FIELDS) {
    const raw = readPath(patch, field.path);
    if (raw === undefined || raw === null) continue;
    const value = fieldValue(raw, field);
    if (value === null) throw new Error(`${field.label}需要是数字。`);
    writePath(config, field.path, value);
  }
  store.setSetting('recall', config);
  return config;
}

const toTexts = (input) =>
  (Array.isArray(input) ? input : [{ text: input }]).map((item) =>
    typeof item === 'string'
      ? { text: item, weight: 1 }
      : { text: item.text ?? '', weight: item.weight ?? 1 },
  );

// Weighted query terms: fillers removed, duplicate terms keep their highest weight.
export function queryTerms(input) {
  const weights = new Map();
  for (const { text, weight } of toTexts(input)) {
    for (const term of terms(text ?? '')) {
      if (STOPWORDS.has(term)) continue;
      weights.set(term, Math.max(weights.get(term) ?? 0, weight));
    }
  }
  return [...weights].map(([value, weight]) => ({ value, weight }));
}

// IDF over the candidate corpus keeps generic terms from dominating the coverage score.
export function weightTerms(items, corpus) {
  const normalized = corpus.map((text) => normalize(text));
  const n = normalized.length;
  const idf = new Map();
  let totalWeight = 0;
  let queryWeight = 0;
  for (const item of items) {
    const df = normalized.reduce((count, text) => count + (text.includes(item.value) ? 1 : 0), 0);
    const value = Math.log(1 + (n + 1) / (df + 1));
    idf.set(item.value, value);
    totalWeight += value * item.weight;
    queryWeight += item.weight;
  }
  return { terms: items, idf, totalWeight, queryWeight };
}

export function memoryCorpus(memories) {
  return memories.map((memory) => `${memory.topic}\n${memory.content}`);
}

// Query-side statistics for memories: IDF and length normalisation are for ranking only.
export function prepareMemoryStats(memories, texts) {
  const items = queryTerms(texts);
  const weighted = weightTerms(items, memoryCorpus(memories));
  const lengths = memories.map((memory) => normalize(`${memory.topic}\n${memory.content}`).length);
  const average = lengths.reduce((sum, value) => sum + value, 0) / (lengths.length || 1) || 1;
  return { ...weighted, average };
}

// Admission uses query coverage (how much of the question is present), which is independent
// of memory length and repetition. Ranking uses BM25, which saturates term frequency and
// penalises verbosity so a long memory cannot win by repeating the same words.
export function scoreMemory(memory, stats, config) {
  const topic = normalize(memory.topic);
  const content = normalize(memory.content);
  const length = topic.length + 1 + content.length;
  const { k1, b } = config.memory.bm25;
  const matched = [];
  let coveredWeight = 0;
  let score = 0;
  for (const item of stats.terms) {
    const topicHits = countOccurrences(topic, item.value);
    const contentHits = countOccurrences(content, item.value);
    if (!topicHits && !contentHits) continue;
    const idf = stats.idf.get(item.value) ?? 0;
    const tf = topicHits + contentHits;
    const norm = tf + k1 * (1 - b + (b * length) / stats.average);
    score += idf * item.weight * ((tf * (k1 + 1)) / norm);
    if (topicHits) score += idf * item.weight * (config.memory.topicWeight - 1);
    coveredWeight += item.weight;
    matched.push({ term: item.value, weight: idf * item.weight });
  }
  matched.sort((a, b2) => b2.weight - a.weight);
  const ratio = stats.queryWeight ? coveredWeight / stats.queryWeight : 0;
  return {
    score: Math.round(score * 1000) / 1000,
    coverage: Math.round(ratio * 1000) / 1000,
    matchedCount: matched.length,
    matched: matched.slice(0, 4).map((item) => item.term),
    qualifies: matched.length >= config.memory.minMatched && ratio >= config.memory.minCoverage,
  };
}

// Explicit references may carry detail; standalone topics never inherit the previous query.
export function isFollowUp(content, threshold) {
  const text = normalize(content ?? '').trim();
  if (!threshold) return false;
  if (
    /^(?:请)?(?:接着|继续)(?:[讲说写推导下去一下]*)[。！？!?\s]*$|^(?:上[面述一]|刚才|前面|这一步|这道题|你说的)|^(?:please )?(?:continue|go on)[.!?]*$/iu.test(
      text,
    )
  )
    return true;
  return (
    queryTerms(text).length <= threshold &&
    /^(?:请)?(?:再(?:具体|详细|解释|说|讲|举)|举个例子|为什么[呢呀]?([？?。]|$)|第[一二三四五六七八九十\d]+步|然后呢|具体点)/u.test(
      text,
    )
  );
}

export function recallTexts(history, latestContent, options = RECALL_DEFAULTS.query) {
  const texts = [{ text: latestContent ?? '', weight: 1 }];
  if (!isFollowUp(latestContent, options.expandBelow)) return texts;
  const previous = [...history]
    .reverse()
    .find((message) => message.role === 'user' && message.content);
  const text = previous?.content?.slice(0, options.previousChars);
  if (text && options.previousWeight > 0) texts.push({ text, weight: options.previousWeight });
  return texts;
}

const countOccurrences = (text, term) => {
  let count = 0;
  let from = 0;
  while (from <= text.length) {
    const at = text.indexOf(term, from);
    if (at === -1) return count;
    count++;
    from = at + term.length;
  }
  return count;
};

// A parsed page can be larger than a whole document's allowance on a small model.
function fittingExcerpt(chunk, header, cap, stats, minCoverage) {
  const prefix = header + '（节选）\n';
  const width = Math.floor((cap - estimate(prefix)) / 2);
  if (width < 1) return null;
  const chars = Array.from(chunk.text);
  let best = null;
  let bestWeight = 0;
  for (let offset = 0; offset < chars.length; offset += Math.max(1, Math.floor(width / 2))) {
    const slice = chars.slice(offset, offset + width).join('');
    const text = normalize(slice);
    const weight = stats.terms.reduce(
      (sum, term) => sum + (text.includes(term.value) ? term.weight : 0),
      0,
    );
    if (weight > bestWeight && weight / stats.queryWeight >= minCoverage) {
      best = prefix + slice;
      bestWeight = weight;
    }
    if (offset + width >= chars.length) break;
  }
  return best;
}

// Materials: BM25 ordering with a coverage floor, a per-document cap and a hard budget.
// Returns the selected excerpts plus every candidate's score so the UI can explain a miss.
export function documentRecall(documents, query, capacity, options = {}) {
  const config = options.config ?? RECALL_DEFAULTS;
  const chunks = documents.flatMap((document) =>
    document.chunks.map((chunk) => ({
      ...chunk,
      documentId: document.id,
      name: document.name,
    })),
  );
  const items = chunks.length ? queryTerms(options.texts ?? query) : [];
  const empty = {
    selected: [],
    candidates: [],
    total: chunks.length,
    minCoverage: config.materials.minCoverage,
    budget: Math.max(0, capacity),
    perDocumentCap: Math.max(0, capacity) * config.materials.perDocumentRatio,
  };
  if (!chunks.length || !items.length || capacity <= 0) return empty;
  const stats = weightTerms(
    items,
    chunks.map((chunk) => chunk.text),
  );
  const lengths = chunks.map((chunk) => chunk.text.length);
  const average = lengths.reduce((sum, value) => sum + value, 0) / lengths.length || 1;
  const { k1, b } = config.materials.bm25;
  const scored = chunks.map((chunk) => {
    const text = normalize(chunk.text);
    let bm25 = 0;
    let matched = 0;
    let coverage = 0;
    for (const item of stats.terms) {
      const tf = countOccurrences(text, item.value);
      if (!tf) continue;
      matched++;
      const idf = stats.idf.get(item.value) ?? 0;
      coverage += item.weight;
      bm25 +=
        idf *
        item.weight *
        ((tf * (k1 + 1)) / (tf + k1 * (1 - b + (b * chunk.text.length) / average)));
    }
    return {
      ...chunk,
      bm25: Math.round(bm25 * 100) / 100,
      matched,
      coverage: Math.round((stats.queryWeight ? coverage / stats.queryWeight : 0) * 1000) / 1000,
    };
  });
  const eligible = scored
    .filter((chunk) => chunk.matched > 0 && chunk.coverage >= config.materials.minCoverage)
    .sort((a, b2) => b2.bm25 - a.bm25);
  const perDocumentCap = Math.max(0, capacity) * config.materials.perDocumentRatio;
  const perDocument = new Map();
  const selected = [];
  const reasons = options.diagnostics === false ? null : new Map();
  let used = 0;
  for (const chunk of eligible) {
    const header = `[资料：${chunk.name} · ${chunk.location}]`;
    let text = header + '\n' + chunk.text;
    const documentUsed = perDocument.get(chunk.documentId) ?? 0;
    if (estimate(text) > perDocumentCap) {
      const space = Math.min(capacity - used, perDocumentCap - documentUsed);
      text = fittingExcerpt(chunk, header, space, stats, config.materials.minCoverage) ?? text;
    }
    const cost = estimate(text);
    if (used + cost > capacity) {
      reasons?.set(chunk, 'over-budget');
      continue;
    }
    if (documentUsed + cost > perDocumentCap) {
      reasons?.set(chunk, 'document-cap');
      continue;
    }
    selected.push({ ...chunk, rendered: text });
    reasons?.set(chunk, 'selected');
    used += cost;
    perDocument.set(chunk.documentId, documentUsed + cost);
  }
  const candidates = reasons
    ? scored
        .map((chunk) => ({
          documentId: chunk.documentId,
          name: chunk.name,
          location: chunk.location,
          coverage: chunk.coverage,
          bm25: chunk.bm25,
          matched: chunk.matched,
          outcome: reasons.get(chunk) ?? (chunk.matched > 0 ? 'filtered' : 'no-match'),
        }))
        .sort((a, b2) => b2.bm25 - a.bm25 || b2.coverage - a.coverage)
    : [];
  return {
    selected,
    candidates,
    total: chunks.length,
    minCoverage: config.materials.minCoverage,
    budget: Math.max(0, capacity),
    perDocumentCap,
  };
}

export function documentExcerpts(documents, query, capacity, options = {}) {
  return documentRecall(documents, query, capacity, { ...options, diagnostics: false }).selected;
}
