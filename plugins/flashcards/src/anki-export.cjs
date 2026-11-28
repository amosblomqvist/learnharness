'use strict';

const ANKI_HEADERS = Object.freeze([
  '#separator:tab',
  '#html:true',
  '#guid column:1',
  '#deck column:4',
  '#tags column:5',
]);

function escapeHtml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function sanitizeAnkiTag(raw) {
  return String(raw ?? '')
    .replace(/[^\p{L}\p{N}_:/-]+/gu, '_')
    .replace(/^_+|_+$/g, '');
}

function sanitizeAnkiSlug(raw) {
  const slug = String(raw ?? '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}_-]+/gu, '_')
    .replace(/^_+|_+$/g, '');
  return slug || 'deck';
}

function tsvCell(value) {
  const clean = String(value ?? '').replace(/[\t\r\n]+/g, ' ').trim();
  return clean.includes('"') ? `"${clean.replace(/"/g, '""')}"` : clean;
}

function findClosingDisplayMath(src, start) {
  for (let j = start; j < src.length - 1; j++) {
    if (src[j] === '\\') { j++; continue; }
    if (src[j] === '$' && src[j + 1] === '$') return j;
  }
  return -1;
}

function findClosingInlineMath(src, start) {
  for (let j = start; j < src.length; j++) {
    const ch = src[j];
    if (ch === '\n') return -1;
    if (ch === '\\') {
      if (j + 1 < src.length && src[j + 1] !== '\n') j++;
      continue;
    }
    if (ch === '$') {
      if (src[j + 1] === '$') { j++; continue; }
      const prev = src[j - 1];
      const after = src[j + 1];
      if (!/\s/.test(prev) && !(after !== undefined && after >= '0' && after <= '9')) {
        return j;
      }
    }
  }
  return -1;
}

function formatAnkiField(raw) {
  const src = String(raw ?? '').replace(/\r\n?/g, '\n');
  let out = '';
  let i = 0;

  while (i < src.length) {
    if (src.startsWith('```', i)) {
      const afterOpen = i + 3;
      const close = src.indexOf('```', afterOpen);
      if (close !== -1) {
        const nl = src.indexOf('\n', afterOpen);
        const bodyStart = nl !== -1 && nl < close ? nl + 1 : afterOpen;
        let body = src.slice(bodyStart, close);
        if (body.endsWith('\n')) body = body.slice(0, -1);
        out += `<pre><code>${escapeHtml(body).replace(/\t/g, '    ').replace(/\n/g, '&#10;')}</code></pre>`;
        i = close + 3;
        continue;
      }
      out += '```';
      i += 3;
      continue;
    }

    const ch = src[i];

    if (ch === '`') {
      const close = src.indexOf('`', i + 1);
      if (close > i + 1) {
        const body = src.slice(i + 1, close);
        out += `<code>${escapeHtml(body).replace(/\t/g, '    ').replace(/\n/g, ' ')}</code>`;
        i = close + 1;
        continue;
      }
      out += '`';
      i += 1;
      continue;
    }

    if (ch === '\\' && src[i + 1] === '$') {
      out += '$';
      i += 2;
      continue;
    }

    if (ch === '$' && src[i + 1] === '$') {
      const close = findClosingDisplayMath(src, i + 2);
      if (close > i + 2) {
        const inner = escapeHtml(src.slice(i + 2, close)).replace(/[\t\n]/g, ' ');
        out += `\\[${inner}\\]`;
        i = close + 2;
        continue;
      }
      out += '$$';
      i += 2;
      continue;
    }

    if (ch === '$') {
      const next = src[i + 1];
      if (next !== undefined && next !== '$' && !/\s/.test(next)) {
        const close = findClosingInlineMath(src, i + 1);
        if (close > i + 1) {
          const inner = escapeHtml(src.slice(i + 1, close)).replace(/\t/g, ' ');
          out += `\\(${inner}\\)`;
          i = close + 1;
          continue;
        }
      }
      out += '$';
      i += 1;
      continue;
    }

    if (ch === '\n') out += '<br>';
    else if (ch === '\t') out += '    ';
    else if (ch === '&') out += '&amp;';
    else if (ch === '<') out += '&lt;';
    else if (ch === '>') out += '&gt;';
    else if (ch === '"') out += '&quot;';
    else out += ch;
    i += 1;
  }

  return out;
}

function formatTags(tags) {
  const seen = new Set();
  const out = [];
  for (const raw of ['learnharness', ...(tags ?? [])]) {
    const clean = sanitizeAnkiTag(raw);
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  }
  return out.join(' ');
}

function buildAnkiTsv(cards) {
  const lines = [...ANKI_HEADERS];
  for (const card of cards) {
    lines.push([
      tsvCell(card.guid),
      formatAnkiField(card.front),
      formatAnkiField(card.back),
      tsvCell(card.deck),
      tsvCell(formatTags(card.tags)),
    ].join('\t'));
  }
  return `${lines.join('\n')}\n`;
}

module.exports = {
  ANKI_HEADERS,
  escapeHtml,
  sanitizeAnkiTag,
  sanitizeAnkiSlug,
  tsvCell,
  formatAnkiField,
  buildAnkiTsv,
};
