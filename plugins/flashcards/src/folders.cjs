'use strict';

const MAX_FOLDER_LENGTH = 80;
const LONE_SURROGATE_RE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

function isWellFormedUnicode(value) {
  if (typeof value.isWellFormed === 'function') return value.isWellFormed();
  return !LONE_SURROGATE_RE.test(value);
}

function normalizeFolder(value) {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') throw new Error('Folder name must be text.');
  if (!isWellFormedUnicode(value)) throw new Error('Folder name must contain valid Unicode.');
  if (/\p{Cc}/u.test(value)) throw new Error('Folder name must not contain control characters.');
  const clean = value.normalize('NFC').trim().replace(/\s+/g, ' ');
  if (clean === '') return undefined;
  if (clean.length > MAX_FOLDER_LENGTH) {
    throw new Error(`Folder name must be at most ${MAX_FOLDER_LENGTH} characters.`);
  }
  return clean;
}

function folderKey(name) {
  if (typeof name !== 'string') return '';
  const clean = name.normalize('NFC').trim().replace(/\s+/g, ' ');
  return clean ? clean.toLowerCase() : '';
}

function resolveCanonicalFolder(decks, rawFolder, excludePredicate = null) {
  const clean = normalizeFolder(rawFolder);
  if (!clean) return undefined;
  const key = folderKey(clean);
  for (const deck of decks ?? []) {
    if (excludePredicate && excludePredicate(deck)) continue;
    if (typeof deck?.folder === 'string' && folderKey(deck.folder) === key) {
      return deck.folder;
    }
  }
  return clean;
}

module.exports = {
  MAX_FOLDER_LENGTH,
  normalizeFolder,
  folderKey,
  resolveCanonicalFolder,
};
