'use strict';


const MAX_IMPORT_FILES = 20;
const MAX_IMPORT_FILE_BYTES = 2 * 1024 * 1024;
const MAX_IMPORT_DECKS = 20;
const MAX_IMPORT_CARDS = 500;
const MAX_IMPORT_PAYLOAD_BYTES = 4 * 1024 * 1024;
const SPLIT_SIZE_OPTIONS = Object.freeze([20, 25, 30, 35, 40]);
const DEFAULT_SPLIT_SIZE = 30;
const AUTO_SPLIT_THRESHOLD = 40;

const LONE_SURROGATE_RE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
const EXPLICIT_Q_RE = /^(?:\*\*(Question|Front|Q)(?::\*\*|\*\*:)|(Question|Front|Q):)(?:[ \t]+(.*))?$/i;
const EXPLICIT_A_RE = /^(?:\*\*(Answer|Back|A)(?::\*\*|\*\*:)|(Answer|Back|A):)(?:[ \t]+(.*))?$/i;
const GENERIC_BOLD_LABEL_RE = /^\*\*([^\s*](?:[^*\r\n]*[^\s*])?)(?::\*\*|\*\*:)(?:[ \t]+(.*))?$/;
const SEPARATOR_LINE_RE = /^ {0,3}(?:-[ \t]*){3,}$/;
const H1_RE = /^#[ \t]+(.+?)[ \t]*#*$/;
const H2_RE = /^##[ \t]+(.+?)[ \t]*#*$/;
const H3_RE = /^###[ \t]+(.+?)[ \t]*#*$/;

const PDF_ERROR_MESSAGE = "PDF files cannot be imported directly. Use 'Generate from file…' for PDFs.";
const BINARY_ERROR_MESSAGE = "Binary files cannot be imported directly. Use Markdown (.md), plain text (.txt), or JSON (.json), or use 'Generate from file…'.";
const NO_CARDS_ERROR_MESSAGE = "No structured Q/A cards found — use 'Generate from file…' for AI card generation.";

function isWellFormedUnicode(value) {
  if (typeof value !== 'string') return false;
  if (typeof value.isWellFormed === 'function') return value.isWellFormed();
  return !LONE_SURROGATE_RE.test(value);
}

const normalizeCardKey = text => String(text ?? '').trim().replace(/\s+/g, ' ');

function isMirrorCard(question, answer) {
  return normalizeCardKey(question) === normalizeCardKey(answer);
}

function utf8ByteLength(text) {
  if (typeof Buffer !== 'undefined' && typeof Buffer.byteLength === 'function') {
    return Buffer.byteLength(text, 'utf8');
  }
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(text).length;
  }
  return text.length * 3;
}

function baseDeckNameFromFilename(name) {
  const raw = typeof name === 'string' ? name.trim() : '';
  const leaf = raw.replace(/^.*[/\\]/, '');
  const withoutExt = leaf.replace(/\.[^.]+$/, '').trim();
  return withoutExt || leaf || 'Imported deck';
}

function isPdfNameOrType(name, type) {
  if (typeof type === 'string' && type.toLowerCase() === 'application/pdf') return true;
  if (typeof name === 'string' && /\.pdf$/i.test(name.trim())) return true;
  return false;
}

function detectBinaryHeader(bytes, filename = '', mimeType = '') {
  if (isPdfNameOrType(filename, mimeType)) return PDF_ERROR_MESSAGE;
  if (bytes && bytes.length >= 5) {
    if (
      bytes[0] === 0x25 && // %
      bytes[1] === 0x50 && // P
      bytes[2] === 0x44 && // D
      bytes[3] === 0x46 && // F
      bytes[4] === 0x2D    // -
    ) {
      return PDF_ERROR_MESSAGE;
    }
  }
  if (bytes) {
    const limit = Math.min(bytes.length, 8192);
    for (let i = 0; i < limit; i++) {
      if (bytes[i] === 0x00) return BINARY_ERROR_MESSAGE;
    }
  }
  return null;
}

function validateImportFilesMeta(files) {
  if (!Array.isArray(files) || !files.length) return 'Choose at least one file to import.';
  if (files.length > MAX_IMPORT_FILES) {
    return `You can import at most ${MAX_IMPORT_FILES} files at once (selected ${files.length}).`;
  }
  for (const file of files) {
    if (!file) continue;
    if (isPdfNameOrType(file.name, file.type)) return PDF_ERROR_MESSAGE;
    if (typeof file.size === 'number' && file.size > MAX_IMPORT_FILE_BYTES) {
      return `"${file.name || 'File'}" exceeds the 2 MiB per-file import limit.`;
    }
  }
  return null;
}

function updateFenceState(line, currentFence) {
  if (!currentFence) {
    const bt = /^ {0,3}(`{3,})[^`]*$/.exec(line);
    if (bt) return { char: '`', len: bt[1].length };
    const tl = /^ {0,3}(~{3,}).*$/.exec(line);
    if (tl) return { char: '~', len: tl[1].length };
    return null;
  }
  const closeRe = currentFence.char === '`'
    ? new RegExp(`^ {0,3}\`{${currentFence.len},}[ \\t]*$`)
    : new RegExp(`^ {0,3}~{${currentFence.len},}[ \\t]*$`);
  if (closeRe.test(line)) return null;
  return currentFence;
}

function stripTrailingSeparators(lines) {
  // Track fence depth forward so trailing lines inside an unclosed fence are never stripped.
  const inFence = new Array(lines.length);
  let fence = null;
  for (let i = 0; i < lines.length; i++) {
    const nextFence = updateFenceState(lines[i], fence);
    inFence[i] = fence !== null || nextFence !== null;
    fence = nextFence;
  }
  let end = lines.length;
  while (end > 0) {
    const idx = end - 1;
    if (inFence[idx]) break;
    const line = lines[idx];
    if (line.trim() === '' || SEPARATOR_LINE_RE.test(line)) {
      end--;
    } else {
      break;
    }
  }
  return lines.slice(0, end);
}

function parseCardBlock(blockName, rawLines) {
  const lines = stripTrailingSeparators(rawLines);
  if (!lines.length) return { card: null, sawMarker: false };

  // Pass 1: detect explicit English column-0 Q/A markers outside fenced code blocks.
  let hasExplicit = false;
  let fence = null;
  for (const line of lines) {
    const nextFence = updateFenceState(line, fence);
    const isFenceBoundary = nextFence !== fence;
    const insideFence = fence !== null || isFenceBoundary;
    fence = nextFence;
    if (insideFence) continue;
    if (EXPLICIT_Q_RE.test(line) || EXPLICIT_A_RE.test(line)) {
      hasExplicit = true;
      break;
    }
  }

  // Pass 2: strict 3-state machine (idle -> question -> answer).
  // Once in 'answer', NO further label may open a new field.
  let state = 'idle';
  let sawMarker = false;
  const qLines = [];
  const aLines = [];
  fence = null;

  for (const line of lines) {
    const nextFence = updateFenceState(line, fence);
    const isFenceBoundary = nextFence !== fence;
    const insideFence = fence !== null || isFenceBoundary;
    fence = nextFence;

    if (insideFence) {
      if (state === 'question') qLines.push(line);
      else if (state === 'answer') aLines.push(line);
      continue;
    }

    if (state === 'answer') {
      aLines.push(line);
      continue;
    }

    if (hasExplicit) {
      if (state === 'idle') {
        const mq = EXPLICIT_Q_RE.exec(line);
        if (mq) {
          state = 'question';
          sawMarker = true;
          if (mq[3] !== undefined && mq[3] !== '') qLines.push(mq[3]);
          continue;
        }
        if (EXPLICIT_A_RE.test(line)) {
          sawMarker = true;
        }
        continue;
      }
      if (state === 'question') {
        const ma = EXPLICIT_A_RE.exec(line);
        if (ma) {
          state = 'answer';
          if (ma[3] !== undefined && ma[3] !== '') aLines.push(ma[3]);
          continue;
        }
        qLines.push(line);
        continue;
      }
    } else {
      // Language-agnostic fallback: ONLY column-0 **<Label>:** / **<Label>**: lines.
      // Never matches list items (- **X:**) or blockquotes (> **X:**).
      const mg = GENERIC_BOLD_LABEL_RE.exec(line);
      if (state === 'idle') {
        if (mg) {
          state = 'question';
          sawMarker = true;
          if (mg[2] !== undefined && mg[2] !== '') qLines.push(mg[2]);
        }
        continue;
      }
      if (state === 'question') {
        if (mg) {
          state = 'answer';
          if (mg[2] !== undefined && mg[2] !== '') aLines.push(mg[2]);
          continue;
        }
        qLines.push(line);
        continue;
      }
    }
  }

  const question = qLines.join('\n').trim();
  const answer = aLines.join('\n').trim();
  if (!question || !answer || isMirrorCard(question, answer)) {
    return { card: null, sawMarker };
  }
  const cleanName = typeof blockName === 'string' && blockName.trim()
    ? blockName.trim()
    : deriveCardName(question, answer);
  return {
    card: { name: cleanName, statement: '', question, answer },
    sawMarker: true,
  };
}

function splitLinesBySeparator(lines) {
  const chunks = [];
  let current = [];
  let fence = null;
  for (const line of lines) {
    const nextFence = updateFenceState(line, fence);
    const insideFence = fence !== null || nextFence !== fence;
    fence = nextFence;
    if (!insideFence && SEPARATOR_LINE_RE.test(line)) {
      if (current.some(l => l.trim() !== '')) chunks.push(current);
      current = [];
    } else {
      current.push(line);
    }
  }
  if (current.some(l => l.trim() !== '')) chunks.push(current);
  return chunks;
}

function parseMarkdownImport(name, rawText) {
  const text = String(rawText ?? '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const lines = text.split('\n');

  let docTitle = '';
  const rootLines = [];
  const preambleSubBlocks = [];
  const h2Sections = [];
  let currentH2 = null;
  let currentH3 = null;
  let fence = null;
  // Top-level (# Title) sections: every block remembers the nearest preceding H1 index.
  const h1Titles = [];
  const rootH1 = [];
  let h1Idx = -1;

  for (const line of lines) {
    const nextFence = updateFenceState(line, fence);
    const isFenceBoundary = nextFence !== fence;
    const insideFence = fence !== null || isFenceBoundary;
    fence = nextFence;

    if (!insideFence) {
      const m3 = H3_RE.exec(line);
      if (m3) {
        currentH3 = { title: m3[1].trim(), lines: [], h1: h1Idx };
        if (currentH2) currentH2.subBlocks.push(currentH3);
        else preambleSubBlocks.push(currentH3);
        continue;
      }
      const m2 = H2_RE.exec(line);
      if (m2) {
        currentH2 = { title: m2[1].trim(), directLines: [], subBlocks: [], h1: h1Idx };
        h2Sections.push(currentH2);
        currentH3 = null;
        continue;
      }
      const m1 = H1_RE.exec(line);
      if (m1) {
        if (!docTitle) docTitle = m1[1].trim();
        h1Idx = h1Titles.push(m1[1].trim().normalize('NFC')) - 1;
        // Top-level heading starts fresh context outside previous h3.
        currentH3 = null;
        continue;
      }
    }

    if (currentH3) currentH3.lines.push(line);
    else if (currentH2) currentH2.directLines.push(line);
    else {
      rootLines.push(line);
      rootH1.push(h1Idx);
    }
  }

  const titleBuckets = new Map();
  const addTitled = (card, idx) => {
    if (!titleBuckets.has(idx)) titleBuckets.set(idx, []);
    titleBuckets.get(idx).push(card);
  };
  const cards = [];
  const unsectionedCards = [];
  const headingSections = [];
  let skippedInvalidCount = 0;

  for (const sub of preambleSubBlocks) {
    const parsed = parseCardBlock(sub.title, sub.lines);
    if (parsed.card) {
      cards.push(parsed.card);
      unsectionedCards.push(parsed.card);
      addTitled(parsed.card, sub.h1);
    } else {
      skippedInvalidCount++;
    }
  }

  for (const section of h2Sections) {
    if (section.subBlocks.length > 0) {
      const sectionCards = [];
      for (const sub of section.subBlocks) {
        const parsed = parseCardBlock(sub.title, sub.lines);
        if (parsed.card) {
          cards.push(parsed.card);
          sectionCards.push(parsed.card);
          addTitled(parsed.card, sub.h1);
        } else {
          skippedInvalidCount++;
        }
      }
      if (sectionCards.length > 0) {
        headingSections.push({ title: section.title, cards: sectionCards });
      }
    } else {
      // A ## block with no ### children may directly hold a Q/A card block.
      const parsed = parseCardBlock(section.title, section.directLines);
      if (parsed.card) {
        cards.push(parsed.card);
        unsectionedCards.push(parsed.card);
        addTitled(parsed.card, section.h1);
      } else if (parsed.sawMarker) {
        skippedInvalidCount++;
      }
    }
  }

  if (h2Sections.length === 0 && preambleSubBlocks.length === 0) {
    // Never let one separator-chunk span two # sections.
    let start = 0;
    while (start < rootLines.length) {
      let end = start;
      while (end < rootLines.length && rootH1[end] === rootH1[start]) end++;
      for (const chunk of splitLinesBySeparator(rootLines.slice(start, end))) {
        const parsed = parseCardBlock('', chunk);
        if (parsed.card) {
          cards.push(parsed.card);
          unsectionedCards.push(parsed.card);
          addTitled(parsed.card, rootH1[start]);
        } else if (parsed.sawMarker) {
          skippedInvalidCount++;
        }
      }
      start = end;
    }
  }

  const titleSections = [];
  h1Titles.forEach((title, idx) => {
    const sectionCards = titleBuckets.get(idx);
    if (sectionCards && sectionCards.length > 0) titleSections.push({ title, cards: sectionCards });
  });
  const titlePreambleCards = titleBuckets.get(-1) || [];

  return {
    format: 'markdown',
    fileName: name,
    deckName: docTitle || baseDeckNameFromFilename(name),
    folder: undefined,
    cards,
    unsectionedCards,
    headingSections,
    titleSections,
    titlePreambleCards,
    explicitDecks: [],
    hasExplicitDecks: false,
    hasHeadingSections: headingSections.length > 0,
    hasTitleSections: titleSections.length > 0,
    skippedInvalidCount,
  };
}

function extractJsonCard(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const rawQ = raw.question ?? raw.prompt ?? raw.front;
  const rawA = raw.answer ?? raw.back;
  if (typeof rawQ !== 'string' || typeof rawA !== 'string') return null;
  const question = rawQ.replace(/\r\n?/g, '\n').trim();
  const answer = rawA.replace(/\r\n?/g, '\n').trim();
  if (!question || !answer || isMirrorCard(question, answer)) return null;
  const rawName = raw.name ?? raw.title ?? raw.concept;
  const name = typeof rawName === 'string' && rawName.trim()
    ? rawName.trim()
    : deriveCardName(question, answer);
  const statement = typeof raw.statement === 'string' ? raw.statement.replace(/\r\n?/g, '\n').trim() : '';
  return { name, statement, question, answer };
}

function cleanOptionalText(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function parseJsonImport(name, rawText) {
  const clean = String(rawText ?? '').replace(/^\uFEFF/, '').trim();
  let data;
  try {
    data = JSON.parse(clean);
  } catch (err) {
    throw new Error(`Invalid JSON in "${name || 'file'}": ${err.message}`);
  }

  const fallbackName = baseDeckNameFromFilename(name);
  const cards = [];
  const explicitDecks = [];
  let skippedInvalidCount = 0;
  let deckName = fallbackName;
  let folder;
  let hasExplicitDecks = false;

  if (Array.isArray(data)) {
    for (const item of data) {
      const card = extractJsonCard(item);
      if (card) cards.push(card);
      else skippedInvalidCount++;
    }
  } else if (data && typeof data === 'object') {
    deckName = cleanOptionalText(data.deckName) || cleanOptionalText(data.name) || fallbackName;
    folder = cleanOptionalText(data.folder);
    if (Array.isArray(data.decks)) {
      hasExplicitDecks = true;
      data.decks.forEach((rawDeck, idx) => {
        if (!rawDeck || typeof rawDeck !== 'object' || Array.isArray(rawDeck)) return;
        const dName = cleanOptionalText(rawDeck.name) || cleanOptionalText(rawDeck.deckName) || `${deckName} ${idx + 1}`;
        const dFolder = cleanOptionalText(rawDeck.folder) || folder;
        const dCards = [];
        if (Array.isArray(rawDeck.cards)) {
          for (const item of rawDeck.cards) {
            const card = extractJsonCard(item);
            if (card) {
              dCards.push(card);
              cards.push(card);
            } else {
              skippedInvalidCount++;
            }
          }
        }
        if (dCards.length > 0) {
          explicitDecks.push({
            name: dName,
            ...(dFolder ? { folder: dFolder } : {}),
            cards: dCards,
          });
        }
      });
    } else if (Array.isArray(data.cards)) {
      for (const item of data.cards) {
        const card = extractJsonCard(item);
        if (card) cards.push(card);
        else skippedInvalidCount++;
      }
    }
  }

  return {
    format: 'json',
    fileName: name,
    deckName,
    folder,
    cards,
    unsectionedCards: cards,
    headingSections: [],
    titleSections: [],
    titlePreambleCards: [],
    explicitDecks,
    hasExplicitDecks: hasExplicitDecks && explicitDecks.length > 0,
    hasHeadingSections: false,
    hasTitleSections: false,
    skippedInvalidCount,
  };
}

function parseImportFile(name, text) {
  const str = String(text ?? '');
  if (!isWellFormedUnicode(str)) {
    throw new Error(`"${name || 'File'}" must contain valid Unicode.`);
  }
  const withoutBom = str.replace(/^\uFEFF/, '');
  if (withoutBom.startsWith('%PDF-')) throw new Error(PDF_ERROR_MESSAGE);
  if (withoutBom.includes('\u0000')) throw new Error(BINARY_ERROR_MESSAGE);

  const isJsonExt = typeof name === 'string' && /\.json$/i.test(name.trim());
  if (isJsonExt) return parseJsonImport(name, str);

  const trimmed = withoutBom.trimStart();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && typeof parsed === 'object') {
        return parseJsonImport(name, str);
      }
    } catch {
      // Not valid JSON; treat as Markdown (e.g. a file starting with "[TOC]").
    }
  }
  return parseMarkdownImport(name, str);
}

function balancedSplit(cards, maxSize) {
  if (!Array.isArray(cards) || cards.length === 0) return [];
  if (!maxSize || !Number.isFinite(maxSize) || maxSize < 1 || cards.length <= maxSize) {
    return [cards.slice()];
  }
  const n = cards.length;
  const bucketCount = Math.ceil(n / maxSize);
  const base = Math.floor(n / bucketCount);
  const extra = n % bucketCount;
  const buckets = [];
  let offset = 0;
  for (let i = 0; i < bucketCount; i++) {
    const size = base + (i < extra ? 1 : 0);
    buckets.push(cards.slice(offset, offset + size));
    offset += size;
  }
  return buckets;
}

function asParsedList(parsedFiles) {
  if (!parsedFiles) return [];
  return Array.isArray(parsedFiles) ? parsedFiles : [parsedFiles];
}

function countFilesWithCards(files) {
  return files.filter(f => f?.cards?.length > 0).length;
}

function uniqueDeckName(name, used) {
  const key = n => n.trim().normalize('NFC').toLowerCase();
  if (!used.has(key(name))) {
    used.add(key(name));
    return name;
  }
  let n = 2;
  while (used.has(key(`${name} (${n})`))) n++;
  const next = `${name} (${n})`;
  used.add(key(next));
  return next;
}

// True when some file has >=2 top-level `# Title` sections that each hold cards.
function hasMultipleTitleSections(parsedFiles) {
  return asParsedList(parsedFiles).some(f => Array.isArray(f?.titleSections) && f.titleSections.length >= 2);
}

function defaultSplitMode(parsedFiles) {
  const files = asParsedList(parsedFiles);
  if (files.some(f => f && f.hasExplicitDecks && Array.isArray(f.explicitDecks) && f.explicitDecks.length > 0)) {
    return 'json-decks';
  }
  if (hasMultipleTitleSections(files)) return 'titles';
  if (countFilesWithCards(files) >= 2) return 'files';
  // Balanced/size splitting is never a default: everything stays in ONE deck as received.
  return 'single';
}

function planImportDecks(parsedFiles, options = {}) {
  const files = asParsedList(parsedFiles);
  const hasExplicitDecks = files.some(f => f?.hasExplicitDecks && f.explicitDecks.length > 0);
  const hasHeadingSections = files.some(f => f?.hasHeadingSections && f.headingSections.length > 0);
  const hasTitleSections = files.some(f => f?.hasTitleSections && f.titleSections.length > 0);
  const skippedInvalidCount = files.reduce((sum, f) => sum + (f?.skippedInvalidCount || 0), 0);
  const allCards = files.flatMap(f => f?.cards || []);

  let splitMode = options.splitMode || defaultSplitMode(files);
  if (splitMode === 'json-decks' && !hasExplicitDecks) splitMode = defaultSplitMode(files);
  if (splitMode === 'headings' && !hasHeadingSections) splitMode = 'single';
  if (splitMode === 'titles' && !hasTitleSections) splitMode = 'single';
  if (splitMode === 'files' && countFilesWithCards(files) < 2) splitMode = 'single';
  const skippedEmptyFiles = splitMode === 'files'
    ? files.filter(f => f && !(f.cards?.length > 0)).map(f => f.fileName || f.deckName || 'file')
    : [];

  const maxCardsPerDeck = Number.isInteger(options.maxCardsPerDeck) && options.maxCardsPerDeck > 0
    ? options.maxCardsPerDeck
    : DEFAULT_SPLIT_SIZE;

  const fallbackDeckName = files.find(f => f?.deckName)?.deckName || 'Imported deck';
  const baseName = typeof options.deckName === 'string' && options.deckName.trim()
    ? options.deckName.trim()
    : fallbackDeckName;

  const decks = [];
  if (allCards.length > 0) {
    if (splitMode === 'json-decks') {
      for (const file of files) {
        if (file?.hasExplicitDecks) {
          for (const d of file.explicitDecks) {
            if (d.cards.length > 0) {
              decks.push({
                name: d.name,
                ...(d.folder ? { folder: d.folder } : {}),
                cards: d.cards.slice(),
              });
            }
          }
        } else if (file?.cards?.length > 0) {
          decks.push({ name: file.deckName || baseName, cards: file.cards.slice() });
        }
      }
    } else if (splitMode === 'files') {
      // One deck per file; never auto-split by size, even above AUTO_SPLIT_THRESHOLD.
      const used = new Set();
      for (const file of files) {
        if (!(file?.cards?.length > 0)) continue;
        const name = uniqueDeckName(file.deckName || baseDeckNameFromFilename(file.fileName), used);
        decks.push({
          name,
          ...(file.folder ? { folder: file.folder } : {}),
          cards: file.cards.slice(),
        });
      }
    } else if (splitMode === 'titles') {
      // One deck per `# Title` section, any size (explicit author intent: never auto-split).
      const used = new Set();
      for (const file of files) {
        if (file?.hasTitleSections) {
          if (file.titlePreambleCards?.length > 0) {
            decks.push({
              name: uniqueDeckName(baseDeckNameFromFilename(file.fileName) || file.deckName || baseName, used),
              ...(file.folder ? { folder: file.folder } : {}),
              cards: file.titlePreambleCards.slice(),
            });
          }
          for (const section of file.titleSections) {
            if (section.cards.length === 0) continue;
            decks.push({
              name: uniqueDeckName(section.title.trim().normalize('NFC') || baseName, used),
              ...(file.folder ? { folder: file.folder } : {}),
              cards: section.cards.slice(),
            });
          }
        } else if (file?.cards?.length > 0) {
          decks.push({
            name: uniqueDeckName(file.deckName || baseDeckNameFromFilename(file.fileName), used),
            ...(file.folder ? { folder: file.folder } : {}),
            cards: file.cards.slice(),
          });
        }
      }
    } else if (splitMode === 'headings') {
      for (const file of files) {
        if (file?.hasHeadingSections) {
          if (file.unsectionedCards?.length > 0) {
            decks.push({ name: file.deckName || baseName, cards: file.unsectionedCards.slice() });
          }
          for (const section of file.headingSections) {
            if (section.cards.length > 0) {
              decks.push({ name: section.title, cards: section.cards.slice() });
            }
          }
        } else if (file?.cards?.length > 0) {
          decks.push({ name: file.deckName || baseName, cards: file.cards.slice() });
        }
      }
    } else if (splitMode === 'size') {
      const buckets = balancedSplit(allCards, maxCardsPerDeck);
      if (buckets.length === 1) {
        decks.push({ name: baseName, cards: buckets[0] });
      } else {
        buckets.forEach((cards, i) => {
          decks.push({ name: `${baseName} (${i + 1}/${buckets.length})`, cards });
        });
      }
    } else {
      // 'single'
      decks.push({ name: baseName, cards: allCards.slice() });
    }
  }

  const totalCards = decks.reduce((sum, d) => sum + d.cards.length, 0);
  const deckCount = decks.length;
  let limitError = null;
  if (deckCount > MAX_IMPORT_DECKS) {
    limitError = `Too many decks (${deckCount}). Maximum is ${MAX_IMPORT_DECKS} decks per import.`;
  } else if (totalCards > MAX_IMPORT_CARDS) {
    limitError = `Too many cards (${totalCards}). Maximum is ${MAX_IMPORT_CARDS} cards per import.`;
  }

  return {
    decks,
    totalCards,
    deckCount,
    splitMode,
    maxCardsPerDeck,
    baseName,
    hasHeadingSections,
    hasTitleSections,
    hasExplicitDecks,
    skippedInvalidCount,
    skippedEmptyFiles,
    exceedsLimits: limitError !== null,
    limitError,
  };
}


function validateCardContent(question, answer) {
  if (normalizeCardKey(question) === normalizeCardKey(answer)) {
    throw new Error('Card answer must not repeat the question; provide a distinct answer.');
  }
}

function deriveCardName(question, answer) {
  const a = normalizeCardKey(answer);
  if (a && a.length <= 64) return a;
  const q = normalizeCardKey(question).replace(/\?+$/, '');
  if (q) return q.length <= 64 ? q : `${q.slice(0, 63).trimEnd()}…`;
  return 'Imported card';
}

module.exports = {
  MAX_IMPORT_FILES,
  MAX_IMPORT_FILE_BYTES,
  MAX_IMPORT_DECKS,
  MAX_IMPORT_CARDS,
  MAX_IMPORT_PAYLOAD_BYTES,
  SPLIT_SIZE_OPTIONS,
  DEFAULT_SPLIT_SIZE,
  AUTO_SPLIT_THRESHOLD,
  PDF_ERROR_MESSAGE,
  BINARY_ERROR_MESSAGE,
  NO_CARDS_ERROR_MESSAGE,
  isWellFormedUnicode,
  normalizeCardKey,
  isMirrorCard,
  utf8ByteLength,
  baseDeckNameFromFilename,
  detectBinaryHeader,
  validateImportFilesMeta,
  parseMarkdownImport,
  parseJsonImport,
  parseImportFile,
  balancedSplit,
  defaultSplitMode,
  hasMultipleTitleSections,
  planImportDecks,
  validateCardContent,
  deriveCardName,
};
