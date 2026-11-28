export const RECALL_DEFAULTS = {
  memory: {
    // Strict by default: a memory must share weighted terms with the question.
    minMatched: 1,
    minCoverage: 0.15,
    budgetRatio: 0.35,
    entryRatio: 0.15,
    topicWeight: 2,
    // Length normalization for ranking: longer memories do not accumulate raw term counts.
    bm25: { k1: 1.2, b: 0.75 },
    // When nothing matches, at most this many recently updated entries are still injected.
    fallbackLimit: 0,
  },
  materials: {
    // A single distinctive term in a short query typically scores 0.10–0.15 here.
    minCoverage: 0.1,
    budgetRatio: 0.45,
    perDocumentRatio: 0.5,
    bm25: { k1: 1.2, b: 0.75 },
  },
  query: {
    // Short or referring questions fall back to the previous user message's terms.
    expandBelow: 4,
    previousWeight: 0.5,
    previousChars: 240,
  },
};

export const RECALL_FIELDS = [
  { path: ['memory', 'minMatched'], label: '记忆最少命中词项数', min: 1, max: 5, int: true },
  { path: ['memory', 'minCoverage'], label: '记忆相关性门槛', min: 0, max: 0.8 },
  { path: ['memory', 'budgetRatio'], label: '记忆注入预算占比', min: 0.1, max: 0.6 },
  { path: ['memory', 'entryRatio'], label: '单条记忆上限占比', min: 0.02, max: 0.3 },
  { path: ['memory', 'topicWeight'], label: '主题命中权重', min: 1, max: 3 },
  { path: ['memory', 'fallbackLimit'], label: '保底条数', min: 0, max: 1, int: true },
  { path: ['memory', 'bm25', 'k1'], label: '记忆 BM25 k1', min: 0.1, max: 3 },
  { path: ['memory', 'bm25', 'b'], label: '记忆 BM25 b', min: 0, max: 1 },
  { path: ['materials', 'minCoverage'], label: '资料相关性门槛', min: 0, max: 0.8 },
  { path: ['materials', 'budgetRatio'], label: '资料注入预算占比', min: 0.1, max: 0.7 },
  { path: ['materials', 'perDocumentRatio'], label: '单份资料上限占比', min: 0.1, max: 1 },
  { path: ['materials', 'bm25', 'k1'], label: '资料 BM25 k1', min: 0.1, max: 3 },
  { path: ['materials', 'bm25', 'b'], label: '资料 BM25 b', min: 0, max: 1 },
  { path: ['query', 'expandBelow'], label: '追问扩展词项阈值', min: 0, max: 10, int: true },
  { path: ['query', 'previousWeight'], label: '上一条问题权重', min: 0, max: 1 },
  { path: ['query', 'previousChars'], label: '上一条问题截断长度', min: 0, max: 1000, int: true },
];
