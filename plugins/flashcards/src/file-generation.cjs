'use strict';
const { createHash } = require('node:crypto');

const { fileInstructions: instructions, filePromptFor: promptFor } = require('./generation-prompts.cjs');
// i18n seam (inc-14 Option A): local EN fallback mirrors messages/en.json pluginFlashcards.
// Generated from the catalog; drift-guard tests pin both sides. Direct test calls without
// a translator keep EN pins green via this default.
const enDefault = (key, values) => {
	const templates = {
		"errors.blankField": "{label} must not be blank.",
		"errors.mustBeObject": "{label} must be an object.",
		"errors.unsupportedFields": "{label} has unsupported fields.",
		"errors.missingRequiredFields": "{label} is missing required fields.",
		"errors.factsArray": "Return a facts array.",
		"errors.duplicateFactStatement": "Duplicate fact statement; return each distinct fact only once.",
		"errors.eachFactNeedsCard": "Each fact needs at least one card.",
		"errors.duplicateQuestionGeneric": "Duplicate question; propose a distinct useful cue.",
		"errors.fileInputNotObject": "File input must be an object.",
		"errors.fileNameControlChars": "File name must not contain control characters.",
		"errors.sourceMarkdownEmpty": "Source Markdown must not be empty.",
		"errors.sourceMarkdownUnicode": "Source Markdown must contain valid Unicode, without unpaired surrogates.",
		"errors.sourceMarkdownLimit": "Source Markdown exceeds the 2 MiB UTF-8 limit.",
		"errors.inputBudget": "Input budget must be a positive safe whole number.",
		"errors.rangesNotArray": "Source ranges must be an array.",
		"errors.rangesInvalidOffsets": "Each source range must have valid, nonempty UTF-16 offsets at Unicode code-point boundaries.",
		"errors.rangesOverlap": "Source ranges must not overlap.",
		"labels.result": "Result",
		"labels.fact": "Fact",
		"labels.card": "Card",
		"labels.factName": "Fact name",
		"labels.factStatement": "Fact statement",
		"labels.questionTwin": "Question",
		"labels.answer": "Answer",
		"labels.fileName": "File name",
	};
	const tpl = templates[key];
	if (tpl === undefined) return key;
	return tpl.replace(/\{(\w+)\}/g, (_, name) => String(values?.[name] ?? `{${name}}`));
};
const textSchema = { type: 'string', minLength: 1, pattern: '\\S' };
const resultSchema = {
  type: 'object', additionalProperties: false, required: ['facts'], properties: {
    facts: { type: 'array', items: {
      type: 'object', additionalProperties: false, required: ['name', 'statement', 'cards'], properties: {
        name: textSchema, statement: textSchema,
        cards: { type: 'array', minItems: 1, items: {
          type: 'object', additionalProperties: false, required: ['question', 'answer'],
          properties: { question: textSchema, answer: textSchema },
        } },
      },
    } },
  },
};
const fail = message => { throw new Error(message); };
function nonblank(value, label, t = enDefault) {
  if (typeof value !== 'string' || !value.trim()) fail(t('errors.blankField', { label }));
}
function object(value, keys, label, t = enDefault) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(t('errors.mustBeObject', { label }));
  if (Object.keys(value).some(key => !keys.includes(key))) fail(t('errors.unsupportedFields', { label }));
  if (keys.some(key => !Object.hasOwn(value, key))) fail(t('errors.missingRequiredFields', { label }));
}
// Worker-validator convention (mirrors backend.cjs): (result, context, translate).
// The context argument predates i18n and stays unused here; tests pass it positionally.
function validateResult(result, context, t = enDefault) {
  object(result, ['facts'], t('labels.result'), t);
  if (!Array.isArray(result.facts)) fail(t('errors.factsArray'));
  const statements = new Set(), questions = new Set();
  for (const fact of result.facts) {
    object(fact, ['name', 'statement', 'cards'], t('labels.fact'), t);
    nonblank(fact.name, t('labels.factName'), t); nonblank(fact.statement, t('labels.factStatement'), t);
    const statement = fact.statement.trim();
    if (statements.has(statement)) fail(t('errors.duplicateFactStatement'));
    statements.add(statement);
    if (!Array.isArray(fact.cards) || !fact.cards.length) fail(t('errors.eachFactNeedsCard'));
    for (const card of fact.cards) {
      object(card, ['question', 'answer'], t('labels.card'), t);
      nonblank(card.question, t('labels.questionTwin'), t); nonblank(card.answer, t('labels.answer'), t);
      const question = card.question.trim();
      if (questions.has(question)) fail(t('errors.duplicateQuestionGeneric'));
      questions.add(question);
    }
  }
}
const high = code => code >= 0xd800 && code <= 0xdbff;
const low = code => code >= 0xdc00 && code <= 0xdfff;
function validUnicode(text) {
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    if (high(code)) { if (!low(text.charCodeAt(++index))) return false; }
    else if (low(code)) return false;
  }
  return true;
}
function validateFileInput(input, t = enDefault) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) fail(t('errors.fileInputNotObject'));
  const { name, markdown } = input;
  nonblank(name, t('labels.fileName'), t);
  if (/\p{Cc}/u.test(name)) fail(t('errors.fileNameControlChars'));
  if (typeof markdown !== 'string' || !markdown.trim()) fail(t('errors.sourceMarkdownEmpty'));
  if (!validUnicode(markdown)) fail(t('errors.sourceMarkdownUnicode'));
  if (Buffer.byteLength(markdown, 'utf8') > 2 * 1024 * 1024) fail(t('errors.sourceMarkdownLimit'));
  const fingerprint = createHash('sha256').update(JSON.stringify([name, markdown]), 'utf8').digest('hex');
  return { name, markdown, fingerprint };
}
const estimate = prompt => Math.ceil(Buffer.byteLength(instructions + JSON.stringify(resultSchema) + prompt, 'utf8') / 3) + 256;
function prepareFileChunks(options, t = enDefault) {
  const { name, markdown } = validateFileInput(options, t);
  const { chunkBudget, ranges } = options;
  if (!Number.isSafeInteger(chunkBudget) || chunkBudget < 1) fail(t('errors.inputBudget'));
  const boundary = offset => !(offset > 0 && offset < markdown.length && high(markdown.charCodeAt(offset - 1)) && low(markdown.charCodeAt(offset)));
  if (ranges !== undefined && !Array.isArray(ranges)) fail(t('errors.rangesNotArray'));
  const spans = ranges === undefined ? [{ start: 0, end: markdown.length }] : ranges.map(range => {
    if (!range || !Number.isSafeInteger(range.start) || !Number.isSafeInteger(range.end) || range.start < 0 || range.end <= range.start || range.end > markdown.length || !boundary(range.start) || !boundary(range.end)) fail(t('errors.rangesInvalidOffsets'));
    return { start: range.start, end: range.end };
  });
  const ordered = [...spans].sort((a, b) => a.start - b.start);
  if (ordered.some((span, index) => index && span.start < ordered[index - 1].end)) fail(t('errors.rangesOverlap'));
  const plan = (start, end) => {
    const input = { name, markdown: markdown.slice(start, end) }, prompt = promptFor(input);
    return { start, end, input, prompt, tokens: estimate(prompt) };
  };
  // Match core extraction's source-only chars/4 budget. Filename, JSON
  // escaping, instructions and schema remain in the full-request estimate.
  const characterAllowance = chunkBudget * 4;
  const chunks = [];
  for (const span of spans) {
    let start = span.start;
    while (start < span.end) {
      let end = Math.min(span.end, start + characterAllowance);
      if (!boundary(end)) end--;
      if (end < span.end) {
        const prefix = markdown.slice(start, end);
        let paragraphEnd = -1;
        for (const match of prefix.matchAll(/\r?\n[ \t]*\r?\n/g)) paragraphEnd = match.index + match[0].length;
        const newlineEnd = Math.max(prefix.lastIndexOf('\n'), prefix.lastIndexOf('\r')) + 1;
        const preferred = paragraphEnd > 0 ? paragraphEnd : newlineEnd;
        if (preferred > 0) end = start + preferred;
      }
      chunks.push(plan(start, end)); start = end;
    }
  }
  return chunks;
}

module.exports = { instructions, resultSchema, validateResult, validateFileInput, prepareFileChunks };
