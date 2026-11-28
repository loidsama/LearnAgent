// Text measurement and tokenization shared by context assembly and retrieval.
// Deliberately conservative heuristic for mixed Chinese, code and image inputs.
// The configured context window belongs to the selected model, not the product.
export const estimate = (value) =>
  Math.ceil(
    Buffer.byteLength(typeof value === 'string' ? value : JSON.stringify(value), 'utf8') / 2,
  ) + 12;
export const messageCost = (m) =>
  typeof m.content === 'string'
    ? estimate(m.content)
    : (m.content ?? []).reduce(
        (n, p) => n + (p.type === 'image_url' ? 4096 : estimate(p.text ?? '')),
        12,
      );
export const normalize = (text) => text.normalize('NFKC').toLowerCase();
export function terms(text) {
  const s = normalize(text);
  return [
    ...new Set([
      ...(s.match(/[a-z0-9_]{2,}/g) ?? []),
      ...[...s.matchAll(/[\p{Script=Han}]+/gu)].flatMap((m) =>
        [...m[0]].slice(0, -1).map((_, i) => m[0].slice(i, i + 2)),
      ),
    ]),
  ];
}
export function relevance(text, query) {
  const t = normalize(text);
  return terms(query).reduce((n, w) => n + (t.includes(w) ? 1 : 0), 0);
}
// Recalled entries are explained to the user by the terms that actually matched.
export function matchedTerms(text, query, limit = 4) {
  const t = normalize(text);
  return terms(query)
    .filter((w) => t.includes(w))
    .slice(0, limit);
}
export const clip = (text, max = 120) => {
  const value = String(text ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  return value.length > max ? `${value.slice(0, max)}…` : value;
};
