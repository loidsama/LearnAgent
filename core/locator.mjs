// Maps a stored chunk back to its position in the original file.
// Imported by the renderer as well, so this module must stay dependency-free.
//
// Parsing splits text into fixed-size slices and labels each slice:
//   PDF   → "第 3 页 · 段 2"
//   text  → "正文 · 段 7"
// Older databases already contain those labels, so positions are derived from the
// labels plus the preceding slice lengths instead of a schema migration.

const PDF_LABEL = /^第\s*(\d+)\s*页\s*·\s*段\s*(\d+)$/u;
const TEXT_LABEL = /^正文\s*·\s*段\s*(\d+)$/u;

/**
 * @returns {{kind:'pdf'|'text'|'none', page:number|null, part:number|null,
 *   pageOffset:number|null, offset:number|null, length:number}}
 *   `pageOffset` is the character offset inside that page's extracted text;
 *   `offset` is the same value for text files (offset in the whole file).
 */
export function chunkLocator(chunks, index) {
  const chunk = chunks?.[index];
  const length = String(chunk?.text ?? '').length;
  const location = String(chunk?.location ?? '');

  const pdf = PDF_LABEL.exec(location);
  if (pdf) {
    const page = Number(pdf[1]);
    let pageOffset = 0;
    for (let i = 0; i < index; i++) {
      const previous = chunks[i];
      const match = PDF_LABEL.exec(String(previous?.location ?? ''));
      if (match && Number(match[1]) === page) pageOffset += String(previous?.text ?? '').length;
    }
    return { kind: 'pdf', page, part: Number(pdf[2]), pageOffset, offset: pageOffset, length };
  }

  const text = TEXT_LABEL.exec(location);
  if (text) {
    let offset = 0;
    for (let i = 0; i < index; i++) offset += String(chunks[i]?.text ?? '').length;
    return { kind: 'text', page: null, part: Number(text[1]), pageOffset: offset, offset, length };
  }

  return { kind: 'none', page: null, part: null, pageOffset: null, offset: null, length };
}

/**
 * Rebuilds the per-item character ranges of `page.getTextContent()` using the same
 * concatenation rule as the parser (`str + (hasEOL ? '\n' : ' ')`), so a chunk's
 * offset can be mapped back onto rendered glyph positions.
 */
export function pageSegments(items) {
  const segments = [];
  let cursor = 0;
  for (const item of items ?? []) {
    if (typeof item?.str !== 'string') continue;
    const end = cursor + item.str.length;
    segments.push({ start: cursor, end, item });
    // The parser inserts exactly one separator character after every item.
    cursor = end + 1;
  }
  return { segments, length: cursor };
}

/** Character range covered by one chunk on its page, clamped to the page text. */
export function highlightRange(locator, pageLength) {
  if (!locator || locator.pageOffset === null) return null;
  const from = Math.max(0, Math.min(locator.pageOffset, pageLength));
  const to = Math.max(from, Math.min(locator.pageOffset + locator.length, pageLength));
  return { from, to };
}
