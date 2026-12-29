'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  ANKI_HEADERS,
  escapeHtml,
  sanitizeAnkiSlug,
  sanitizeAnkiTag,
  tsvCell,
  formatAnkiField,
  buildAnkiTsv,
} = require('../src/anki-export.cjs');

test('Anki 2.1.54+ headers, 5-column TSV invariant, RFC-4180 quoting and strict tag/slug sanitization', () => {
  assert.deepEqual(ANKI_HEADERS, [
    '#separator:tab',
    '#html:true',
    '#guid column:1',
    '#deck column:4',
    '#tags column:5',
  ]);
  assert.equal(ANKI_HEADERS.some(line => line.startsWith('#notetype:')), false);

  assert.equal(tsvCell('Exam "A"'), '"Exam ""A"""');
  assert.equal(tsvCell('  Line1\tLine2\r\nLine3  '), 'Line1 Line2 Line3');
  assert.equal(tsvCell('lh-c1'), 'lh-c1');

  assert.equal(sanitizeAnkiTag('deck:exam "A"\t\npart 1'), 'deck:exam_A_part_1');
  assert.equal(sanitizeAnkiTag('topic::sub/item-2_ok'), 'topic::sub/item-2_ok');
  assert.equal(sanitizeAnkiTag('  """   '), '');

  assert.equal(sanitizeAnkiSlug('Exam "A" / Part 1'), 'exam_a_part_1');
  assert.equal(sanitizeAnkiSlug('!!!'), 'deck');
  assert.equal(sanitizeAnkiSlug('   """   '), 'deck');
  assert.equal(sanitizeAnkiSlug(''), 'deck');

  const tsv = buildAnkiTsv([
    {
      guid: 'lh-c1',
      front: 'Question 1',
      back: 'Answer 1',
      deck: 'Exam "A"',
      tags: ['deck:other_deck', '  bad "tag"\tname ', '   ', 'learnharness', 'deck:other_deck'],
    },
  ]);

  const lines = tsv.trimEnd().split('\n');
  assert.deepEqual(lines.slice(0, 5), [
    '#separator:tab',
    '#html:true',
    '#guid column:1',
    '#deck column:4',
    '#tags column:5',
  ]);
  assert.equal(lines.length, 6);
  const cols = lines[5].split('\t');
  assert.equal(cols.length, 5);
  for (const cell of cols) {
    assert.equal(/[\r\n]/.test(cell), false, 'no raw CR/LF inside cell');
  }
  assert.equal(cols[0], 'lh-c1');
  assert.equal(cols[1], 'Question 1');
  assert.equal(cols[2], 'Answer 1');
  assert.equal(cols[3], '"Exam ""A"""');
  assert.equal(cols[4], 'learnharness deck:other_deck bad_tag_name');
  assert.equal(cols[4].includes('"'), false);
  for (const tag of cols[4].split(' ')) {
    assert.match(tag, /^[\p{L}\p{N}_:/-]+$/u);
  }
});

test('domain-neutral HTML escaping, tab expansion and CRLF to <br> conversion', () => {
  assert.equal(escapeHtml('a < 10 & b > 5 "ok"'), 'a &lt; 10 &amp; b &gt; 5 &quot;ok&quot;');
  const raw = 'a < 10 & b > 5 "ok"\tval\r\nline2';
  const formatted = formatAnkiField(raw);
  assert.equal(formatted, 'a &lt; 10 &amp; b &gt; 5 &quot;ok&quot;    val<br>line2');
  assert.equal(/["\t\r\n]/.test(formatted), false);
});

test('MathJax conversion, code blocks/inline code with info-string stripping, escaped dollar and currency safety', () => {
  assert.equal(formatAnkiField('$x < y$'), '\\(x &lt; y\\)');
  assert.equal(formatAnkiField('$$\n\\frac{a}{b}\n$$'), '\\[ \\frac{a}{b} \\]');
  assert.equal(formatAnkiField('$$a < b &\nc > "d"$$'), '\\[a &lt; b &amp; c &gt; &quot;d&quot;\\]');
  assert.equal(formatAnkiField('`$code$`'), '<code>$code$</code>');
  assert.equal(formatAnkiField('`$a < b$\t"x"\ny`'), '<code>$a &lt; b$    &quot;x&quot; y</code>');
  assert.equal(formatAnkiField('```js\n$fence$\n```'), '<pre><code>$fence$</code></pre>');
  assert.equal(
    formatAnkiField('```ts\nconst a = $x < 1;\n\treturn a;\n```'),
    '<pre><code>const a = $x &lt; 1;&#10;    return a;</code></pre>'
  );
  assert.equal(formatAnkiField('\\$5'), '$5');
  assert.equal(formatAnkiField('Costs $5 and $10'), 'Costs $5 and $10');
  assert.equal(formatAnkiField('$5 to $10'), '$5 to $10');
  assert.equal(formatAnkiField('Costs $5 and $x$'), 'Costs $5 and \\(x\\)');
  assert.equal(formatAnkiField('Save $10 on $a + b$'), 'Save $10 on \\(a + b\\)');
  assert.equal(formatAnkiField('$5-$10 and $x$'), '$5-$10 and \\(x\\)');
  assert.equal(formatAnkiField('$2x + 1$ and $1 + 2 = 3$'), '\\(2x + 1\\) and \\(1 + 2 = 3\\)');
  assert.equal(formatAnkiField('Math $a + b$ and Costs $5 and $10 and \\$20'), 'Math \\(a + b\\) and Costs $5 and $10 and $20');
});

test('unclosed delimiters fall back literally with zero forward swallowing', () => {
  assert.equal(formatAnkiField('```unclosed\n$x$'), '```unclosed<br>\\(x\\)');
  assert.equal(formatAnkiField('`unclosed $x$'), '`unclosed \\(x\\)');
  assert.equal(formatAnkiField('$$unclosed\n$x$'), '$$unclosed<br>\\(x\\)');
  assert.equal(formatAnkiField('$unclosed\n$x$'), '$unclosed<br>\\(x\\)');
  assert.equal(formatAnkiField('$unclosed and $$x$$'), '$unclosed and \\[x\\]');
  assert.equal(formatAnkiField('$unclosed and $$x$$ and $y$'), '$unclosed and \\[x\\] and \\(y\\)');
  assert.equal(formatAnkiField('$$\n\\frac{a}{b}\n\\$$'), '$$<br>\\frac{a}{b}<br>$$');
});
