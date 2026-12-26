import { mountLibraryTree } from './library-tree.js';
import { createReviewController } from './review.js';
import { mountDashboard } from './dashboard.js';
import { buildPracticeCards } from './practice-queue.js';
import { uuid } from './uuid.js';
import { folderKey, normalizeFolder, MAX_FOLDER_LENGTH } from './folders.cjs';
import {
  MAX_IMPORT_PAYLOAD_BYTES,
  SPLIT_SIZE_OPTIONS,
  DEFAULT_SPLIT_SIZE,
  NO_CARDS_ERROR_MESSAGE,
  detectBinaryHeader,
  validateImportFilesMeta,
  parseImportFile,
  defaultSplitMode,
  hasMultipleTitleSections,
  planImportDecks,
  utf8ByteLength,
} from './direct-import.cjs';
import { flashcardsIcon } from './icon.js';

const RICH_TEXT_RE = /[$`*_\\]|\\\[|\\\(/;

const el = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};
function setSelectValue(select, value) {
  for (const opt of select.querySelectorAll('option')) {
    if (opt.value === value) {
      opt.setAttribute('selected', '');
      opt.selected = true;
    } else {
      opt.removeAttribute('selected');
      opt.selected = false;
    }
  }
  const matched = [...select.querySelectorAll('option')].find(opt => opt.value === value);
  if (matched) { matched.setAttribute('selected', ''); matched.selected = true; }
  try { select.value = value; } catch { /* linkedom exposes readonly HTMLSelectElement.value */ }
}
function getSelectValue(select) {
  const selected = [...select.querySelectorAll('option')].find(opt => opt.selected);
  if (selected) return selected.value;
  return typeof select.value === 'string' ? select.value : '';
}
const message = error => error instanceof Error ? error.message : String(error);
const generationSummary = (source, tokens) => `${source} (approximately ${tokens.toLocaleString()} input tokens)`;
const trashIcon = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7M14 10v7"/></svg>';
const MAX_BATCH_FILES = 20;
const BUSY_CONVERSION_PATTERN = /Document conversion is busy/i;
const BUSY_RETRY_DELAYS_MS = [250, 750];
const isFileBatch = batch => batch?.kind === 'file' || batch?.kind === 'files';
const deletionBlocked = 'Wait for generation to finish or cancel it before deleting content.';
const activeBatch = batch => batch && ['running', 'pending', 'queued', 'cancelling'].includes(batch.status);
function waitAbortable(ms, signal) {
  if (signal.aborted) return Promise.reject(new DOMException('Aborted', 'AbortError'));
  return new Promise((resolve, reject) => {
    const onAbort = () => { clearTimeout(timer); reject(new DOMException('Aborted', 'AbortError')); };
    const timer = setTimeout(() => { signal.removeEventListener('abort', onAbort); resolve(); }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}
function lifetime(...parents) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  for (const parent of parents) { if (parent.aborted) abort(); else parent.addEventListener('abort', abort, { once: true }); }
  controller.signal.addEventListener('abort', () => { for (const parent of parents) parent.removeEventListener('abort', abort); }, { once: true });
  return controller;
}
function parseSteps(text) {
  const parts = text.trim().split(/[\s,]+/).filter(Boolean);
  if (!parts.length) throw new Error('Enter at least one learning step.');
  const values = parts.map(part => {
    const match = /^(\d+)(m|h)?$/i.exec(part);
    if (!match) throw new Error('Use whole minutes, separated by spaces or commas (for example 1m 10m).');
    return Number(match[1]) * (match[2]?.toLowerCase() === 'h' ? 60 : 1);
  });
  if (values.some((value, index) => !Number.isSafeInteger(value) || value <= 0 || value >= 1440 || (index > 0 && value <= values[index - 1]))) throw new Error('Steps must be increasing positive whole minutes, each shorter than one day.');
  return values;
}

export function activate(ctx) {
  for (const capability of ['mountMarkdown', 'mountKnowledgePicker', 'mountTree', 'openSurface', 'openMenu']) {
    if (typeof ctx.ui?.[capability] !== 'function') throw new Error(`Flashcards requires a newer LearnHarness host with ctx.ui.${capability}. Please update LearnHarness.`);
  }
  let snapshot = null, refreshing = null, refreshAgain = false;
  const observers = new Set(), registrations = [];
  const publish = value => {
    if (!value || ctx.signal.aborted || (snapshot && value.revision < snapshot.revision)) return;
    snapshot = value; for (const observer of observers) observer(value);
  };
  const report = error => { for (const observer of observers) observer(null, message(error)); };
  const refresh = () => {
    if (!observers.size || ctx.signal.aborted) return Promise.resolve();
    if (refreshing) { refreshAgain = true; return refreshing; }
    refreshing = (async () => {
      do {
        refreshAgain = false;
        try { const state = await ctx.call('get-state'); if (observers.size) publish(state); }
        catch (error) { if (observers.size) report(error); }
      } while (refreshAgain && observers.size && !ctx.signal.aborted);
    })().finally(() => { refreshing = null; });
    return refreshing;
  };
  const observe = (fn, signal) => {
    observers.add(fn); signal.addEventListener('abort', () => observers.delete(fn), { once: true });
    if (snapshot) fn(snapshot); void refresh();
  };
  function widget(handle, signal) {
    if (signal.aborted) handle.dispose(); else signal.addEventListener('abort', () => handle.dispose(), { once: true });
    return handle;
  }
  function button(parent, label, action, signal, options = {}) {
    const slot = el('span', 'fc-button'); parent.append(slot);
    let pending = false, disabled = !!options.disabled;
    const handle = widget(ctx.ui.mountButton(slot, { label, size: 'sm', variant: 'outline', ...options, onClick: async () => {
      if (pending || signal.aborted || disabled) return;
      pending = true; handle.update({ disabled: true });
      try { await action(); } finally { pending = false; if (!signal.aborted) handle.update({ disabled }); }
    } }, { signal }), signal);
    return { update(props) { if (Object.hasOwn(props, 'disabled')) disabled = props.disabled; handle.update({ ...props, disabled: pending || disabled }); }, dispose: () => handle.dispose() };
  }
  function markdown(parent, text, signal) {
    const slot = el('div', 'fc-markdown'); parent.append(slot);
    return widget(ctx.ui.mountMarkdown(slot, { text: text || '' }, { signal }), signal);
  }
  async function mutate(operation, input, signal) {
    const value = await ctx.call(operation, input);
    if (signal.aborted) return false;
    publish(value); return true;
  }
  function field(parent, label, value, type = 'text') {
    const wrapper = el('label', 'fc-field'), input = el(type === 'textarea' ? 'textarea' : 'input', 'fc-input');
    if (type !== 'textarea') input.type = type;
    input.value = String(value ?? ''); wrapper.append(el('span', 'fc-label', label), input); parent.append(wrapper); return input;
  }
  function existingFolderNames() {
    const names = [], seen = new Set();
    for (const deck of snapshot?.decks ?? []) {
      const k = folderKey(deck.folder);
      if (k && !seen.has(k)) { seen.add(k); names.push(deck.folder); }
    }
    return names;
  }
  function folderField(parent, value = '', labelText = 'Folder (optional)') {
    const wrapper = el('label', 'fc-field');
    const input = el('input', 'fc-input fc-folder-input');
    const listId = `fc-folders-${uuid()}`;
    const datalist = el('datalist');
    datalist.id = listId;
    input.type = 'text';
    input.maxLength = MAX_FOLDER_LENGTH;
    input.placeholder = 'e.g. Biology';
    input.setAttribute('list', listId);
    input.value = String(value ?? '');
    for (const name of existingFolderNames()) {
      const opt = el('option');
      opt.value = name;
      datalist.append(opt);
    }
    wrapper.append(el('span', 'fc-label', labelText), input, datalist);
    parent.append(wrapper);
    return input;
  }
  function dialog(title, parentSignal, build, closeLabel = 'Cancel') {
    let handle;
    handle = ctx.ui.openDialog({ title, content: (container, hostSignal) => {
      const scope = lifetime(parentSignal, hostSignal, ctx.signal), root = el('div', 'fc-root fc-dialog');
      const error = el('p', 'fc-error'); error.setAttribute('role', 'alert');
      const heading = el('h2', 'fc-dialog-heading');
      if (title && RICH_TEXT_RE.test(title)) markdown(heading, title, scope.signal);
      else heading.textContent = title;
      root.append(heading); container.append(root);
      const actions = el('div', 'fc-actions');
      const run = action => async () => { try { await action(); } catch (cause) { if (!scope.signal.aborted) error.textContent = message(cause); } };
      build({ root, actions, signal: scope.signal, run, close: () => handle?.dispose(), clearError: () => { error.textContent = ''; } });
      root.append(error, actions); button(actions, closeLabel, () => handle?.dispose(), scope.signal, { variant: 'ghost' });
      return () => { scope.abort(); root.remove(); };
    } }, { signal: parentSignal });
    return widget(handle, parentSignal);
  }
  async function confirmGeneration(propositionIds, signal, showError) {
    try {
      const preflight = await ctx.call('preflight', { propositionIds: [...propositionIds] });
      if (signal.aborted) return;
      const requestId = uuid();
      dialog('Generate flashcards', signal, ({ root, actions, signal: ds, run, close }) => {
        root.append(el('p', 'fc-muted', generationSummary(`${preflight.propositionCount} propositions`, preflight.estimatedTokens)));
        button(actions, 'Start', run(async () => { if (await mutate('start-generation', { preflightId: preflight.id, requestId }, ds)) close(); }), ds, { variant: 'default' });
      });
    } catch (error) { if (!signal.aborted) showError(message(error)); }
  }
  function confirmFileGeneration(preflight, notices, signal, onStarted, { allowFolder = true } = {}) {
    const requestId = uuid();
    dialog('Generate flashcards', signal, ({ root, actions, signal: ds, run, close }) => {
      root.append(el('p', 'fc-muted fc-file-name', generationSummary(preflight.name, preflight.estimatedTokens)));
      for (const notice of notices) root.append(el('p', 'fc-muted', notice));
      const folderInput = allowFolder ? folderField(root, '', 'Folder (optional)') : null;
      button(actions, 'Start', run(async () => {
        const folder = folderInput ? normalizeFolder(folderInput.value) : undefined;
        const state = await ctx.call('start-generation', { preflightId: preflight.id, requestId, ...(folder ? { folder } : {}) });
        if (ds.aborted) return;
        publish(state); close(); onStarted(state);
      }), ds, { variant: 'default' });
    });
  }
  function confirmMultiFileGeneration(preflight, { files = [], failedConversions = [], signal, onStarted, allowFolder = true, removable = false }) {
    dialog('Generate flashcards', signal, ({ root, actions, signal: ds, run, close }) => {
      let current = preflight;
      let requestId = uuid();
      let reloading = false;
      let seq = 0;
      let workingFiles = [...files];
      const fileNoticesByName = new Map();
      for (const item of workingFiles) {
        if (item.notices?.length && !fileNoticesByName.has(item.name)) {
          fileNoticesByName.set(item.name, item.notices);
        }
      }

      const summaryFor = pf => {
        const count = pf.files?.length ?? 0;
        return generationSummary(`${count} ${count === 1 ? 'file' : 'files'}`, pf.estimatedTokens ?? 0);
      };
      const summary = el('p', 'fc-muted', summaryFor(current));
      root.append(summary);

      const fileList = el('div', 'fc-batch-file-list');
      let listScope = lifetime(ds);
      root.append(fileList);

      const folderInput = allowFolder ? folderField(root, '', 'Folder (optional)') : null;
      const rePreflightError = el('p', 'fc-error');
      root.append(rePreflightError);

      const startButton = button(actions, 'Start', run(async () => {
        if (reloading || !current.id) return;
        const folder = folderInput ? normalizeFolder(folderInput.value) : undefined;
        const state = await ctx.call('start-generation', { preflightId: current.id, requestId, ...(folder ? { folder } : {}) });
        if (ds.aborted) return;
        publish(state); close(); onStarted?.(state);
      }), ds, { variant: 'default' });

      function renderFileList() {
        listScope.abort();
        listScope = lifetime(ds);
        fileList.replaceChildren();
        const ls = listScope.signal;
        const readyFiles = current.files ?? [];
        for (const file of readyFiles) {
          const row = el('div', 'fc-batch-file-row');
          const info = el('div', 'fc-batch-file-info');
          info.append(
            el('span', 'fc-file-name', file.name),
            el('span', 'fc-muted', `${file.chunkCount} ${file.chunkCount === 1 ? 'chunk' : 'chunks'} · ~${Number(file.estimatedTokens || 0).toLocaleString()} tokens`),
          );
          const fileNotices = fileNoticesByName.get(file.name) ?? [];
          for (const notice of fileNotices) {
            info.append(el('p', 'fc-muted fc-batch-file-notice', notice));
          }
          row.append(info);
          if (removable) {
            button(row, 'Remove', () => {
              void removeFile(file);
            }, ls, { variant: 'ghost', disabled: reloading || readyFiles.length <= 1, title: `Remove ${file.name}` });
          }
          fileList.append(row);
        }
        for (const item of current.existingFiles ?? []) {
          const row = el('div', 'fc-batch-file-row fc-batch-file-skipped');
          const info = el('div', 'fc-batch-file-info');
          info.append(el('span', 'fc-file-name', item.name), el('span', 'fc-muted', 'Already in library (skipped)'));
          row.append(info);
          fileList.append(row);
        }
        for (const item of current.skippedDuplicates ?? []) {
          const row = el('div', 'fc-batch-file-row fc-batch-file-skipped');
          const info = el('div', 'fc-batch-file-info');
          info.append(el('span', 'fc-file-name', item.name), el('span', 'fc-muted', 'Duplicate in selection (skipped)'));
          row.append(info);
          fileList.append(row);
        }
        for (const item of failedConversions) {
          const row = el('div', 'fc-batch-file-row fc-batch-file-failed');
          const info = el('div', 'fc-batch-file-info');
          info.append(el('span', 'fc-file-name', item.name), el('span', 'fc-error', item.error));
          row.append(info);
          fileList.append(row);
        }
      }

      function updateUI() {
        summary.textContent = summaryFor(current);
        renderFileList();
        startButton.update({ disabled: reloading || !current.id });
      }

      async function removeFile(removedFile) {
        const ticket = ++seq;
        const isCurrent = () => !ds.aborted && ticket === seq;
        reloading = true;
        rePreflightError.textContent = '';
        updateUI();
        try {
          const match = workingFiles.find(f => f.name === removedFile.name);
          const nextFiles = match
            ? workingFiles.filter(f => !(f.name === match.name && f.markdown === match.markdown))
            : workingFiles.filter(f => f.name !== removedFile.name);
          const next = await ctx.call('preflight-files', {
            files: nextFiles.map(({ name, markdown }) => ({ name, markdown })),
          });
          if (!isCurrent()) return;
          workingFiles = nextFiles;
          current = next;
          requestId = uuid();
          if (current.kind === 'files' && !current.id) {
            rePreflightError.textContent = 'All remaining files are already in your library.';
          }
        } catch (cause) {
          if (isCurrent()) rePreflightError.textContent = message(cause);
        } finally {
          if (isCurrent()) {
            reloading = false;
            updateUI();
          }
        }
      }

      updateUI();
    });
  }
  function cueFields(root, cue = {}) {
    return {
      question: field(root, 'Question (Markdown)', cue.question, 'textarea'),
      answer: field(root, 'Answer (Markdown)', cue.answer, 'textarea'),
    };
  }
  function createCard(deck, proposition, signal, onCreated) {
    let requestId = uuid();
    dialog(proposition ? 'Add cue' : 'Create card', signal, ({ root, actions, signal: ds, run, close, clearError }) => {
      const name = proposition ? null : field(root, 'Name', '');
      const { question, answer } = cueFields(root);
      const status = el('p', 'fc-muted fc-create-status');
      status.setAttribute('role', 'status');
      root.append(status);

      let savedCount = 0;
      let lastCreated = null;
      let revealed = false;
      let inFlight = false;
      let saveButton, addAnotherButton;

      const setBusy = busy => {
        inFlight = busy;
        saveButton?.update({ disabled: busy });
        addAnotherButton?.update({ disabled: busy });
      };

      const submit = keepOpen => run(async () => {
        if (inFlight || ds.aborted) return;
        clearError();
        setBusy(true);
        try {
          const created = await ctx.call(proposition ? 'create-cue' : 'create-card', {
            ...(proposition ? { propositionId: proposition.id } : { deckId: deck.id, name: name.value }),
            question: question.value, answer: answer.value, requestId,
          });
          if (ds.aborted) return;
          publish(created.state);
          lastCreated = created;
          savedCount++;
          requestId = uuid();
          clearError();
          if (keepOpen) {
            if (name) name.value = '';
            question.value = '';
            answer.value = '';
            status.textContent = `Saved (${savedCount})`;
            (name ?? question).focus?.();
          } else {
            revealed = true;
            close();
            onCreated(created);
          }
        } finally {
          if (!ds.aborted) setBusy(false);
          else inFlight = false;
        }
      });

      saveButton = button(actions, 'Save', submit(false), ds, { variant: 'default' });
      addAnotherButton = button(actions, 'Save & Add another', submit(true), ds, { variant: 'outline' });

      ds.addEventListener('abort', () => {
        if (!signal.aborted && !revealed && lastCreated) {
          revealed = true;
          onCreated(lastCreated);
        }
      }, { once: true });
    });
  }
  function editCue(proposition, cue, signal) {
    dialog('Edit cue', signal, ({ root, actions, signal: ds, run, close }) => {
      const { question, answer } = cueFields(root, cue);
      button(actions, 'Save', run(async () => { if (await mutate('save-cue', { propositionId: proposition.id, cueId: cue.id, question: question.value, answer: answer.value, version: proposition.version }, ds)) close(); }), ds, { variant: 'default' });
    });
  }
  function deleteContents(scope, signal) {
    const state = snapshot;
    if (!state) return;
    const whole = new Set(scope.propositionIds ?? []);
    for (const d of state.decks) if (scope.deckIds?.includes(d.id)) for (const id of d.propositionIds) whole.add(id);
    const selected = new Set(scope.cueIds ?? []);
    const count = state.propositions.reduce((n, p) => n + p.cues.filter(c => !c.deleted && (whole.has(p.id) || selected.has(c.id))).length, 0);
    const request = { ...structuredClone(scope), revision: state.revision, requestId: uuid() };
    dialog('Delete flashcards?', signal, ({ root, actions, signal: ds, run, close }) => {
      const description = el('div', 'fc-muted fc-delete-description'); root.append(description);
      markdown(description, `${count} ${count === 1 ? 'cue' : 'cues'} will be deleted from every deck. Targets with no remaining cues and their schedules will be removed. Past review statistics are kept. Learning-graph data is unchanged.`, ds);
      const label = el('label', 'fc-check'), emptyDecks = el('input'); emptyDecks.type = 'checkbox'; emptyDecks.checked = true;
      label.append(emptyDecks, document.createTextNode('Delete empty decks too')); root.append(label);
      const note = el('p', 'fc-muted'); root.append(note);
      let submitted;
      const confirm = button(actions, 'Delete', run(async () => {
        submitted ??= { ...request, deleteEmptyDecks: emptyDecks.checked };
        emptyDecks.disabled = true;
        if (await mutate('delete-content', submitted, ds)) close();
      }), ds, { variant: 'destructive' });
      observe(current => {
        if (!current) return;
        const blocked = !!activeBatch(current.batch);
        note.textContent = blocked ? deletionBlocked : '';
        confirm.update({ disabled: blocked, title: blocked ? deletionBlocked : undefined });
      }, ds);
    });
  }
  function deleteCue(proposition, cue, signal) { deleteContents({ cueIds: [cue.id] }, signal); }
  function previewCue(proposition, cue, archive, signal) {
    dialog(proposition.name, signal, ({ root, actions, signal: ds, close }) => {
      root.classList.add('fc-preview-dialog');
      const card = el('div', 'fc-review-card fc-preview-card'), answer = el('div', 'fc-answer');
      markdown(card, cue.question, ds); markdown(answer, cue.answer, ds);
      card.append(answer); root.append(card);
      if (!archive) {
        button(actions, 'Edit', () => { close(); editCue(proposition, cue, signal); }, ds);
        const deletion = button(actions, 'Delete', () => { close(); deleteCue(proposition, cue, signal); }, ds, { variant: 'destructive' });
        observe(current => { if (!current) return; const blocked = !!activeBatch(current.batch); deletion.update({ disabled: blocked, title: blocked ? deletionBlocked : undefined }); }, ds);
      }
    }, 'Close');
  }
  function memberships(proposition, state, signal) {
    dialog('Deck memberships', signal, ({ root, actions, signal: ds, run, close }) => {
      root.append(el('p', 'fc-muted', 'Memberships share the same cues, schedule, and history. Keep at least one deck.'));
      const choices = state.decks.map(deck => {
        const label = el('label', 'fc-check'), input = el('input'); input.type = 'checkbox'; input.checked = proposition.memberships.includes(deck.id);
        label.append(input, document.createTextNode(deck.name)); root.append(label); return { id: deck.id, input };
      });
      button(actions, 'Save memberships', run(async () => {
        const deckIds = choices.filter(choice => choice.input.checked).map(choice => choice.id);
        if (!deckIds.length) throw new Error('Choose at least one deck.');
        if (await mutate('set-memberships', { propositionId: proposition.id, deckIds }, ds)) close();
      }), ds, { variant: 'default' });
    });
  }
  function editDeck(deck, signal, initialFolder = '') {
    dialog(deck ? 'Deck settings' : 'Create deck', signal, ({ root, actions, signal: ds, run, close }) => {
      const name = field(root, 'Deck name', deck?.name || '');
      const folder = folderField(root, deck ? (deck.folder || '') : initialFolder);
      const limit = deck ? field(root, 'New propositions per day', deck.newLimit, 'number') : null;
      if (limit) { limit.min = '0'; limit.step = '1'; }
      button(actions, deck ? 'Save' : 'Create', run(async () => {
        if (!name.value.trim()) throw new Error('Enter a deck name.');
        const normalizedFolder = normalizeFolder(folder.value);
        const input = deck
          ? { id: deck.id, name: name.value, newLimit: Number(limit.value), folder: normalizedFolder ?? null }
          : { name: name.value, ...(normalizedFolder ? { folder: normalizedFolder } : {}) };
        if (await mutate(deck ? 'save-deck' : 'create-deck', input, ds)) close();
      }), ds, { variant: 'default' });
      if (deck) {
        const deletion = button(actions, 'Delete deck…', () => { close(); deleteContents({ deckIds: [deck.id] }, signal); }, ds, { variant: 'destructive' });
        observe(current => { if (!current) return; const blocked = !!activeBatch(current.batch); deletion.update({ disabled: blocked, title: blocked ? deletionBlocked : undefined }); }, ds);
      }
    });
  }
  function renameFolder(folderName, signal) {
    dialog('Rename folder', signal, ({ root, actions, signal: ds, run, close }) => {
      const name = folderField(root, folderName, 'Folder name');
      button(actions, 'Save', run(async () => {
        const next = normalizeFolder(name.value);
        if (!next) throw new Error('Folder name must not be blank.');
        if (await mutate('rename-folder', { from: folderName, to: next }, ds)) close();
      }), ds, { variant: 'default' });
    });
  }
  function ungroupFolder(folderName, signal) {
    dialog('Ungroup folder?', signal, ({ root, actions, signal: ds, run, close }) => {
      root.append(el('p', 'fc-muted', `Decks in '${folderName}' will move to the top level. No decks or cards will be deleted.`));
      button(actions, 'Ungroup', run(async () => {
        if (await mutate('ungroup-folder', { folder: folderName }, ds)) close();
      }), ds, { variant: 'default' });
    });
  }

  function moveToFolder(deckIds, signal) {
    const state = snapshot;
    if (!state || !deckIds.length) return;
    const folders = existingFolderNames().map(name => ({ name, count: state.decks.filter(d => folderKey(d.folder) === folderKey(name)).length }));
    dialog('Move to folder', signal, ({ root, actions, signal: ds, run, close }) => {
      root.append(el('p', 'fc-muted', `${deckIds.length} ${deckIds.length === 1 ? 'deck' : 'decks'} will be moved.`));
      const group = el('div', 'fc-move-options'), groupName = `fc-move-${uuid()}`;
      group.setAttribute('role', 'radiogroup'); group.setAttribute('aria-label', 'Destination folder'); root.append(group);
      const choices = [];
      const option = (kind, folder, text) => {
        const label = el('label', 'fc-check'), input = el('input'); input.type = 'radio'; input.name = groupName;
        label.append(input, document.createTextNode(text)); group.append(label);
        const choice = { kind, folder, input, label }; choices.push(choice); return choice;
      };
      for (const f of folders) option('folder', f.name, `${f.name} (${f.count} ${f.count === 1 ? 'deck' : 'decks'})`);
      const created = option('new', '', 'New folder…');
      const newName = el('input', 'fc-input fc-move-new-name'); newName.type = 'text'; newName.maxLength = MAX_FOLDER_LENGTH;
      newName.placeholder = 'New folder name'; newName.setAttribute('aria-label', 'New folder name');
      created.label.append(newName);
      newName.addEventListener('input', () => { created.input.checked = true; }, { signal: ds });
      option('none', '', 'No folder (ungroup)');
      button(actions, 'Move', run(async () => {
        const choice = choices.find(c => c.input.checked);
        if (!choice) throw new Error('Choose a destination folder.');
        let folder = null;
        if (choice.kind === 'folder') folder = choice.folder;
        else if (choice.kind === 'new') { folder = normalizeFolder(newName.value); if (!folder) throw new Error('Enter a folder name.'); }
        if (await mutate('move-decks', { deckIds, folder }, ds)) close();
      }), ds, { variant: 'default' });
    });
  }
  function newFolder(signal, initialDeckIds = []) {
    const state = snapshot;
    if (!state) return;
    dialog('New folder', signal, ({ root, actions, signal: ds, run, close }) => {
      const name = field(root, 'Folder name', ''); name.maxLength = MAX_FOLDER_LENGTH; name.placeholder = 'e.g. Biology';
      const searchField = field(root, 'Search decks', '', 'search'); searchField.placeholder = 'Filter decks';
      const list = el('div', 'fc-folder-deck-list'); root.append(list);
      const initial = new Set(initialDeckIds);
      const rows = state.decks.map(deck => {
        const label = el('label', 'fc-check'), input = el('input'); input.type = 'checkbox'; input.checked = initial.has(deck.id);
        label.append(input, document.createTextNode(deck.folder ? `${deck.name} (${deck.folder})` : deck.name)); list.append(label);
        return { deck, input, label };
      });
      if (!rows.length) list.append(el('p', 'fc-muted', 'No decks yet. Create a deck first.'));
      searchField.addEventListener('input', () => {
        const q = searchField.value.toLocaleLowerCase().trim();
        for (const r of rows) r.label.hidden = !!q && !r.deck.name.toLocaleLowerCase().includes(q);
      }, { signal: ds });
      button(actions, 'Create folder', run(async () => {
        const folder = normalizeFolder(name.value);
        if (!folder) throw new Error('Enter a folder name.');
        const deckIds = rows.filter(r => r.input.checked).map(r => r.deck.id);
        if (!deckIds.length) throw new Error('Choose at least one deck.');
        if (await mutate('move-decks', { deckIds, folder }, ds)) close();
      }), ds, { variant: 'default' });
    });
  }

  async function readFileHeaderBytes(file) {
    if (typeof file?.slice === 'function') {
      const slice = file.slice(0, 8192);
      if (typeof slice?.arrayBuffer === 'function') {
        return new Uint8Array(await slice.arrayBuffer());
      }
    }
    if (typeof file?.arrayBuffer === 'function') {
      const buf = await file.arrayBuffer();
      return new Uint8Array(buf.slice(0, 8192));
    }
    return null;
  }

  function openImportPreview(parsedFiles, parentSignal, onImported) {
    const initialMode = defaultSplitMode(parsedFiles);
    const hasHeadingSections = parsedFiles.some(f => f.hasHeadingSections);
    const hasTitleSections = hasMultipleTitleSections(parsedFiles);
    const hasExplicitDecks = parsedFiles.some(f => f.hasExplicitDecks);
    const hasMultiFiles = parsedFiles.filter(f => f.cards.length > 0).length >= 2;
    const initialFolder = parsedFiles.find(f => f.folder)?.folder || '';
    const initialDeckName = parsedFiles.find(f => f.deckName)?.deckName || 'Imported deck';

    dialog('Import flashcards', parentSignal, ({ root, actions, signal: ds, run, close }) => {
      root.classList.add('fc-import-dialog');
      let requestId = uuid();
      let submitting = false;
      let currentPlan = null;

      const summary = el('p', 'fc-muted fc-import-summary');
      root.append(summary);

      const folderInput = folderField(root, initialFolder, 'Folder (optional)');

      const splitField = el('label', 'fc-field fc-import-split-field');
      splitField.append(el('span', 'fc-label', 'Deck split'));
      const splitSelect = el('select', 'fc-input fc-import-split-select');
      const addOption = (value, label) => {
        const opt = el('option', '', label);
        opt.value = value;
        splitSelect.append(opt);
      };
      if (hasMultiFiles) {
        addOption('files', 'One deck per file');
        addOption('single', 'Merge into one deck');
      } else {
        addOption('single', 'Single deck');
      }
      for (const size of SPLIT_SIZE_OPTIONS) {
        addOption(`size:${size}`, `Max ${size} cards per deck (balanced)`);
      }
      if (hasTitleSections) {
        addOption('titles', 'By # titles (manual author sections)');
      }
      if (hasHeadingSections) {
        addOption('headings', 'By ## headings (manual)');
      }
      if (hasExplicitDecks) {
        addOption('json-decks', 'JSON decks (as defined)');
      }
      setSelectValue(splitSelect, initialMode === 'size' ? `size:${DEFAULT_SPLIT_SIZE}` : initialMode);
      splitField.append(splitSelect);
      root.append(splitField);

      const deckNameWrapper = el('label', 'fc-field fc-import-deck-name-field');
      const deckNameInput = el('input', 'fc-input fc-import-deck-name-input');
      deckNameInput.type = 'text';
      deckNameInput.value = initialDeckName;
      deckNameWrapper.append(el('span', 'fc-label', 'Deck name'), deckNameInput);
      root.append(deckNameWrapper);

      const previewList = el('ul', 'fc-import-preview-list');
      root.append(previewList);

      const limitError = el('p', 'fc-error fc-import-limit-error');
      limitError.setAttribute('role', 'alert');
      root.append(limitError);

      const buildPayload = (plan, cleanFolder) => ({
        requestId,
        ...(cleanFolder ? { folder: cleanFolder } : {}),
        decks: plan.decks.map(d => ({
          name: d.name,
          ...(d.folder && !cleanFolder ? { folder: d.folder } : {}),
          cards: d.cards.map(c => ({
            name: c.name,
            statement: c.statement,
            question: c.question,
            answer: c.answer,
          })),
        })),
      });

      const importButton = button(actions, 'Import', run(async () => {
        if (submitting || !currentPlan || !currentPlan.decks.length || currentPlan.exceedsLimits) return;
        const cleanFolder = normalizeFolder(folderInput.value);
        if (!deckNameWrapper.hidden && !deckNameInput.value.trim()) {
          throw new Error('Deck name must not be blank.');
        }
        const payload = buildPayload(currentPlan, cleanFolder);
        if (utf8ByteLength(JSON.stringify(payload)) > MAX_IMPORT_PAYLOAD_BYTES) {
          throw new Error('Import payload exceeds the 4 MiB UTF-8 limit.');
        }
        submitting = true;
        importButton.update({ disabled: true });
        try {
          const result = await ctx.call('import-cards', payload);
          if (ds.aborted) return;
          publish(result.state);
          close();
          onImported?.(result);
        } finally {
          submitting = false;
          if (!ds.aborted) renderPreview();
        }
      }), ds, { variant: 'default' });

      function renderPreview() {
        const rawSplit = getSelectValue(splitSelect);
        let splitMode = initialMode;
        let maxCardsPerDeck = DEFAULT_SPLIT_SIZE;
        if (rawSplit.startsWith('size:')) {
          splitMode = 'size';
          maxCardsPerDeck = Number(rawSplit.slice(5)) || DEFAULT_SPLIT_SIZE;
        } else if (rawSplit) {
          splitMode = rawSplit;
        }

        const usesBaseName = splitMode === 'single' || splitMode === 'size';
        deckNameWrapper.hidden = !usesBaseName;

        currentPlan = planImportDecks(parsedFiles, {
          splitMode,
          maxCardsPerDeck,
          deckName: deckNameInput.value,
        });

        const fileLabel = parsedFiles.length === 1 ? '1 file' : `${parsedFiles.length} files`;
        const cardLabel = currentPlan.totalCards === 1 ? '1 card' : `${currentPlan.totalCards} cards`;
        const deckLabel = currentPlan.deckCount === 1 ? '1 deck' : `${currentPlan.deckCount} decks`;
        const skippedNote = currentPlan.skippedInvalidCount
          ? ` (${currentPlan.skippedInvalidCount} incomplete skipped)`
          : '';
        const emptyNote = currentPlan.skippedEmptyFiles?.length
          ? ` (${currentPlan.skippedEmptyFiles.length} empty ${currentPlan.skippedEmptyFiles.length === 1 ? 'file' : 'files'} skipped)`
          : '';
        summary.textContent = `${cardLabel} from ${fileLabel} → ${deckLabel}${skippedNote}${emptyNote}`;

        previewList.replaceChildren(...currentPlan.decks.map(d => {
          const item = el('li', 'fc-import-preview-item');
          const count = d.cards.length === 1 ? '1 card' : `${d.cards.length} cards`;
          item.append(
            el('span', 'fc-import-preview-name', d.name),
            el('span', 'fc-import-preview-count', ` · ${count}`),
          );
          return item;
        }));

        let validationError = currentPlan.limitError;
        let cleanFolder;
        if (!validationError) {
          try {
            cleanFolder = normalizeFolder(folderInput.value);
          } catch (cause) {
            validationError = message(cause);
          }
        }
        if (!validationError && usesBaseName && !deckNameInput.value.trim()) {
          validationError = 'Deck name must not be blank.';
        }
        if (!validationError && currentPlan.decks.length > 0) {
          const bytes = utf8ByteLength(JSON.stringify(buildPayload(currentPlan, cleanFolder)));
          if (bytes > MAX_IMPORT_PAYLOAD_BYTES) {
            validationError = 'Import payload exceeds the 4 MiB UTF-8 limit.';
          }
        }

        limitError.textContent = validationError || '';
        importButton.update({ disabled: submitting || !currentPlan.decks.length || !!validationError });
      }

      const onOptionChange = () => {
        requestId = uuid();
        renderPreview();
      };
      splitSelect.addEventListener('change', onOptionChange, { signal: ds });
      deckNameInput.addEventListener('input', onOptionChange, { signal: ds });
      folderInput.addEventListener('input', onOptionChange, { signal: ds });
      renderPreview();
    });
  }

  function mountLibrary(container, hostSignal) {
    const view = lifetime(hostSignal, ctx.signal), signal = view.signal;
    const root = el('div', 'fc-root fc-library'), toolbar = el('div', 'fc-toolbar'), error = el('p', 'fc-error');
    error.setAttribute('role', 'alert');
    const showError = text => { if (!signal.aborted) error.textContent = text; };
    const guarded = action => async () => { try { await action(); } catch (cause) { showError(message(cause)); } };
    const review = createReviewController({ ctx, signal, button, markdown, onRated: () => { void refresh(); } });
    const practice = scope => review.openPractice(buildPracticeCards(snapshot, scope));
    const pickerSlot = el('div', 'fc-picker'), fileInput = el('input');
    const fileStatusRow = el('div', 'fc-file-status-row'), fileStatus = el('p', 'fc-muted fc-file-status'), fileCancelSlot = el('span', 'fc-file-cancel');
    fileStatusRow.append(fileStatus, fileCancelSlot);
    const canConvertFiles = typeof ctx.documents?.toMarkdown === 'function';
    fileInput.type = 'file'; fileInput.multiple = true; fileInput.setAttribute('multiple', ''); fileInput.hidden = true; fileInput.setAttribute('aria-label', 'Choose one or more files for flashcards');
    fileStatus.setAttribute('role', 'status');
    let generationIds = [], generationButton, fileButton, filePreparing = false, cleanupMessage = null;
    function updateGenerationButtons() {
      const busy = filePreparing || !!activeBatch(snapshot?.batch);
      generationButton?.update({ disabled: !generationIds.length || busy });
      fileButton?.update({ disabled: !canConvertFiles || busy });
    }
    const picker = widget(ctx.ui.mountKnowledgePicker(pickerSlot, { value: generationIds, onChange: ids => {
      generationIds = [...ids]; picker.update({ value: generationIds }); updateGenerationButtons();
    } }, { signal }), signal);
    toolbar.append(pickerSlot);
    generationButton = button(toolbar, 'Generate', () => confirmGeneration(generationIds, signal, showError), signal, { disabled: true, variant: 'default' });
    fileButton = button(toolbar, 'Generate from file…', () => fileInput.click(), signal, { disabled: !canConvertFiles, title: canConvertFiles ? undefined : 'Update LearnHarness to generate flashcards from files.' });
    toolbar.append(fileInput);
    const deckPanel = el('section', 'fc-deck-panel'), deckToolbar = el('div', 'fc-deck-toolbar');
    deckPanel.setAttribute('aria-label', 'Decks');
    const searchLabel = el('label', 'fc-search'), search = el('input', 'fc-input');
    search.type = 'search'; search.placeholder = 'Search folders, decks, propositions, and cues'; search.setAttribute('aria-label', 'Search flashcards'); searchLabel.append(search);
    const batchArea = el('div'), selectionActions = el('div', 'fc-actions fc-selection-actions'), selectionCount = el('span', 'fc-muted'), treeSlot = el('div', 'fc-tree');
    const scopeActions = el('div', 'fc-actions fc-scope-actions'), selectionSummary = el('div', 'fc-selection-summary');
    selectionSummary.append(selectionCount); selectionActions.append(scopeActions, selectionSummary);
    let selection = { cueIds: [], propositionIds: [], count: 0 }, tree, hasPracticeCards = false;
    const currentScope = () => selection.count ? { cueIds: [...selection.cueIds], propositionIds: [...selection.propositionIds] } : {};
    const reviewAction = button(scopeActions, 'Review all', () => review.open(currentScope()), signal);
    const practiceAction = button(scopeActions, 'Practice all', () => practice(currentScope()), signal, { disabled: true });
    const moveAction = button(scopeActions, 'Move to folder…', () => moveToFolder([...(selection.deckIds ?? [])], signal), signal, { disabled: true, title: 'Select at least one deck to move it into a folder.' });
    const deleteSlot = el('span', 'fc-delete-selected');
    const deleteAction = button(deleteSlot, 'Delete selected', () => deleteContents({ cueIds: [...selection.cueIds], propositionIds: [...selection.emptyPropositionIds], deckIds: [...selection.emptyDeckIds] }, signal), signal, { icon: trashIcon, iconOnly: true, size: 'icon-sm', variant: 'ghost', title: 'Delete selected' });
    const clearSelection = button(selectionSummary, 'Clear', () => tree.clearSelection(), signal, { variant: 'ghost', disabled: true });
    deckToolbar.append(searchLabel);
    const importFileInput = el('input', 'fc-import-file-input');
    importFileInput.type = 'file';
    importFileInput.multiple = true;
    importFileInput.hidden = true;
    importFileInput.accept = '.md,.markdown,.txt,.json,application/json,text/markdown,text/plain';
    importFileInput.setAttribute('aria-label', 'Choose Markdown or JSON files to import');
    button(deckToolbar, 'Create deck', () => editDeck(null, signal), signal);
    button(deckToolbar, 'New folder', () => newFolder(signal), signal);
    button(deckToolbar, 'Import cards…', () => importFileInput.click(), signal);
    deckToolbar.append(importFileInput);
    const updateSelection = () => {
      const selected = selection.count > 0;
      selectionCount.textContent = `${selection.count} selected`;
      reviewAction.update({ label: selected ? 'Review selected' : 'Review all', disabled: selected && !selection.cueIds.length });
      practiceAction.update({ label: selected ? 'Practice selected' : 'Practice all', disabled: selected ? !selection.cueIds.length : !hasPracticeCards });
      const hasDecks = !!selection.deckIds?.length;
      moveAction.update({ disabled: !hasDecks, title: hasDecks ? 'Move selected decks to a folder' : 'Select at least one deck to move it into a folder.' });
      const blocked = !!activeBatch(snapshot?.batch);
      deleteAction.update({ disabled: !selected || blocked, title: blocked ? deletionBlocked : 'Delete selected' });
      if (selected) scopeActions.append(deleteSlot); else deleteSlot.remove();
      clearSelection.update({ disabled: !selected });
    };
    updateSelection();
    deckPanel.append(deckToolbar, selectionActions, treeSlot);
    const dashboardSlot = el('div', 'fc-dashboard-slot');
    root.append(toolbar, fileStatusRow, error, batchArea, deckPanel, dashboardSlot); container.append(root);
    const dashboard = mountDashboard({ container: dashboardSlot, signal });
    tree = mountLibraryTree({ ctx, container: treeSlot, signal, button,
      onReview: scope => review.open(scope), onPreview: (p, cue, archive) => previewCue(p, cue, archive, signal),
      onEdit: (p, cue) => editCue(p, cue, signal), onDelete: (p, cue) => deleteCue(p, cue, signal),
      onCreateCard: deck => createCard(deck, null, signal, created => revealCreatedCard(created, deck.id)),
      onCreateCue: (p, deck) => createCard(deck, p, signal, created => revealCreatedCard(created, deck.id)),
      onCreateDeckInFolder: folderName => editDeck(null, signal, folderName),
      onDeckSettings: deck => editDeck(deck, signal), onMoveDeck: deck => moveToFolder([deck.id], signal),
      onMoveDecks: (deckIds, folder) => mutate('move-decks', { deckIds, folder }, signal),
      onNewFolderFromDecks: deckIds => newFolder(signal, deckIds),
      onRenameFolder: folderName => renameFolder(folderName, signal),
      onUngroupFolder: folderName => ungroupFolder(folderName, signal),
      onMemberships: p => memberships(p, snapshot, signal),
      onReorder: input => mutate('reorder', input, signal), onRename: (id, name) => mutate('save-deck', { id, name }, signal),
      onSelection: value => { selection = value; updateSelection(); }, onError: showError,
    });
    const revealDeck = (id, propositionId) => {
      if (signal.aborted || !id) return;
      search.value = ''; tree.update(snapshot, ''); tree.revealDeck(id, propositionId);
    };
    const revealCreatedCard = (created, preferredDeckId) => {
      if (signal.aborted) return;
      const p = snapshot.propositions.find(p => p.id === created.propositionId);
      if (!p) return;
      revealDeck(p.memberships.includes(preferredDeckId) ? preferredDeckId : p.memberships[0], p.id);
    };
    async function convertWithBusyRetry(file, convertSignal) {
      let attempt = 0;
      while (true) {
        if (convertSignal.aborted) throw new DOMException('Aborted', 'AbortError');
        try {
          return await ctx.documents.toMarkdown(file, { signal: convertSignal });
        } catch (cause) {
          if (convertSignal.aborted) throw cause;
          if (BUSY_CONVERSION_PATTERN.test(message(cause)) && attempt < BUSY_RETRY_DELAYS_MS.length) {
            await waitAbortable(BUSY_RETRY_DELAYS_MS[attempt], convertSignal);
            attempt++;
            continue;
          }
          throw cause;
        }
      }
    }
    importFileInput.addEventListener('change', async () => {
      const files = [...(importFileInput.files || [])];
      importFileInput.value = '';
      if (signal.aborted || !files.length) return;
      error.textContent = '';
      const metaError = validateImportFilesMeta(files);
      if (metaError) { showError(metaError); return; }
      try {
        const parsedFiles = [];
        for (const file of files) {
          const headerBytes = await readFileHeaderBytes(file);
          if (signal.aborted) return;
          const binaryError = detectBinaryHeader(headerBytes, file.name, file.type);
          if (binaryError) { showError(binaryError); return; }
          const text = await file.text();
          if (signal.aborted) return;
          parsedFiles.push(parseImportFile(file.name, text));
        }
        const totalCards = parsedFiles.reduce((sum, f) => sum + f.cards.length, 0);
        if (totalCards === 0) {
          showError(NO_CARDS_ERROR_MESSAGE);
          return;
        }
        openImportPreview(parsedFiles, signal, result => {
          if (result?.deckIds?.length) revealDeck(result.deckIds[0]);
        });
      } catch (cause) {
        if (!signal.aborted) showError(message(cause));
      }
    }, { signal });
    fileInput.addEventListener('change', async () => {
      const files = [...(fileInput.files || [])]; fileInput.value = '';
      if (signal.aborted || !canConvertFiles || filePreparing || activeBatch(snapshot?.batch) || !files.length) return;
      if (files.length > MAX_BATCH_FILES) { showError(`Choose at most ${MAX_BATCH_FILES} files at a time.`); return; }
      if (files.length === 1) {
        filePreparing = true; error.textContent = ''; fileStatus.textContent = 'Converting file…'; updateGenerationButtons();
        try {
          const converted = await ctx.documents.toMarkdown(files[0], { signal });
          if (signal.aborted) return;
          fileStatus.textContent = 'Preparing generation…';
          const preflight = await ctx.call('preflight-file', { name: converted.name, markdown: converted.markdown });
          if (signal.aborted) return;
          if (preflight.existingSourceId) {
            const opened = await ctx.call('open-file-deck', { sourceId: preflight.existingSourceId });
            if (signal.aborted) return;
            publish(opened.state); revealDeck(opened.deckId);
          } else confirmFileGeneration(preflight, converted.notices, signal, state => revealDeck(state.batch?.deckId), { allowFolder: true });
        } catch (cause) { if (!signal.aborted) showError(message(cause)); }
        finally { if (!signal.aborted) { filePreparing = false; fileStatus.textContent = ''; updateGenerationButtons(); } }
        return;
      }
      filePreparing = true; error.textContent = ''; updateGenerationButtons();
      let keepStatus = '';
      const convertScope = lifetime(signal);
      button(fileCancelSlot, 'Cancel', () => { convertScope.abort(); }, convertScope.signal, { variant: 'ghost' });
      try {
        const convertedFiles = [];
        const failedConversions = [];
        for (let i = 0; i < files.length; i++) {
          if (convertScope.signal.aborted) return;
          const file = files[i];
          fileStatus.textContent = `Converting file ${i + 1} of ${files.length} (${file.name})…`;
          try {
            const converted = await convertWithBusyRetry(file, convertScope.signal);
            if (convertScope.signal.aborted) return;
            convertedFiles.push({
              name: converted.name,
              markdown: converted.markdown,
              notices: Array.isArray(converted.notices) ? converted.notices : [],
            });
          } catch (cause) {
            if (convertScope.signal.aborted) return;
            failedConversions.push({ name: file.name, error: message(cause) });
          }
        }
        if (convertScope.signal.aborted || signal.aborted) return;
        if (!convertedFiles.length) {
          showError(`Could not convert any of the selected files. ${failedConversions[0]?.name}: ${failedConversions[0]?.error}`);
          return;
        }
        fileStatus.textContent = `Preparing generation for ${convertedFiles.length} ${convertedFiles.length === 1 ? 'file' : 'files'}…`;
        const preflight = await ctx.call('preflight-files', {
          files: convertedFiles.map(({ name, markdown }) => ({ name, markdown })),
        });
        if (convertScope.signal.aborted || signal.aborted) return;
        if (preflight.id === null) {
          const firstExisting = preflight.existingFiles?.[0];
          if (firstExisting?.existingSourceId) {
            const opened = await ctx.call('open-file-deck', { sourceId: firstExisting.existingSourceId });
            if (convertScope.signal.aborted || signal.aborted) return;
            publish(opened.state); revealDeck(opened.deckId);
          }
          keepStatus = 'All selected files are already in your library.';
        } else {
          confirmMultiFileGeneration(preflight, {
            files: convertedFiles,
            failedConversions,
            signal,
            allowFolder: true,
            removable: true,
            onStarted: state => revealDeck(state.batch?.deckId ?? state.batch?.files?.[0]?.deckId),
          });
        }
      } catch (cause) { if (!convertScope.signal.aborted && !signal.aborted) showError(message(cause)); }
      finally {
        convertScope.abort();
        fileCancelSlot.replaceChildren();
        if (!signal.aborted) { filePreparing = false; fileStatus.textContent = keepStatus; updateGenerationButtons(); }
      }
    }, { signal });
    const retryFileGeneration = async batchId => {
      try {
        const preflight = await ctx.call('preflight-file-retry', { batchId });
        if (signal.aborted) return;
        if (preflight.kind === 'files') {
          confirmMultiFileGeneration(preflight, {
            signal,
            allowFolder: false,
            removable: false,
            onStarted: state => revealDeck(state.batch?.deckId ?? state.batch?.files?.[0]?.deckId),
          });
        } else {
          confirmFileGeneration(preflight, [], signal, state => revealDeck(state.batch?.deckId), { allowFolder: false });
        }
      } catch (cause) { if (!signal.aborted) showError(message(cause)); }
    };
    let batchScope = lifetime(signal);
    function renderBatch(batch) {
      batchScope.abort(); batchScope = lifetime(signal); batchArea.replaceChildren();
      const fileBatch = isFileBatch(batch);
      const emptyFileResult = fileBatch && batch.status === 'completed' && batch.added === 0;
      if (!batch || (batch.status === 'completed' && !batch.error && !batch.chunks.some(chunk => chunk.error) && !emptyFileResult)) return;
      const bs = batchScope.signal, panel = el('section', 'fc-batch'); batchArea.append(panel);
      if (batch.kind === 'file') {
        panel.append(el('p', 'fc-muted fc-file-name', batch.name));
      } else if (batch.kind === 'files') {
        const names = (batch.files ?? []).map(f => f.name).filter(Boolean);
        const header = names.length ? `${names.length} ${names.length === 1 ? 'file' : 'files'} (${names.join(', ')})` : 'Multiple files';
        panel.append(el('p', 'fc-muted fc-file-name', header));
      }
      panel.append(el('p', '', `Generation: ${batch.status} · ${batch.completed}/${batch.total} chunks · ${batch.added} cues added`));
      if (emptyFileResult) panel.append(el('p', '', batch.kind === 'files' ? 'No flashcards were generated from these files.' : 'No flashcards were generated from this file.'));
      for (const chunk of batch.chunks.filter(chunk => chunk.error)) {
        const prefix = batch.kind === 'files' ? `${chunk.fileName || chunk.id}` : `Chunk ${chunk.id}`;
        panel.append(el('p', 'fc-error', `${prefix}: ${chunk.error}`));
      }
      if (batch.error) panel.append(el('p', 'fc-error', batch.error));
      const controls = el('div', 'fc-actions'); panel.append(controls);
      if (activeBatch(batch)) button(controls, 'Cancel generation', guarded(() => mutate('cancel-generation', { batchId: batch.id }, signal)), bs);
      if (!activeBatch(batch) && (fileBatch ? batch.failedChunkIds?.length : batch.failedTargetIds?.length)) button(controls, 'Retry failed…', () => fileBatch ? retryFileGeneration(batch.id) : confirmGeneration(batch.failedTargetIds, signal, showError), bs);
      if (batch.error) button(controls, 'Retry saving', guarded(() => mutate('resume-results', {}, signal)), bs);
    }
    search.addEventListener('input', () => { if (snapshot) tree.update(snapshot, search.value); }, { signal });
    observe((state, loadError) => {
      if (signal.aborted) return; if (loadError) { showError(loadError); return; }
      if (state.cleanupError) { cleanupMessage = state.cleanupError; showError(cleanupMessage); }
      else if (cleanupMessage && error.textContent === cleanupMessage) { error.textContent = ''; cleanupMessage = null; }
      updateGenerationButtons(); renderBatch(state.batch); tree.update(state, search.value);
      hasPracticeCards = state.propositions.some(p => !p.archived && p.cues.some(c => !c.deleted)); updateSelection();
      dashboard.update(state.statistics);
    }, signal);
    return () => { view.abort(); review.dispose(); tree.dispose(); dashboard.dispose(); root.remove(); };
  }

  function mountSettings(container, hostSignal) {
    const scope = lifetime(hostSignal, ctx.signal), signal = scope.signal;
    const root = el('div', 'fc-root fc-settings'), error = el('p', 'fc-error'), fields = el('div'), modelArea = el('div', 'fc-model-settings');
    error.setAttribute('role', 'alert'); root.append(fields, modelArea, error); container.append(root);
    let initialized = false, rows, followRows, modelPicker, thinkingPicker, modelPickers, modelRow, thinkingRow, catalog = null;
    let overrideDraft = false, modelBusy = false;
    const followingCheap = settings => !overrideDraft && !settings.modelOverride && settings.thinkingOverride == null;
    const showError = cause => { if (!signal.aborted) error.textContent = message(cause); };
    const save = async patch => {
      try { const state = await ctx.call('save-settings', patch); if (signal.aborted) return; error.textContent = ''; publish(state); rows?.update({ rows: settingsRows(snapshot.settings) }); updateModels(snapshot.settings); }
      catch (cause) { showError(cause); throw cause; }
    };
    const settingsRows = settings => {
      const row = (key, label, value, type, parse = value => value, extras = {}) => ({ key, label, value, type, ...extras, onChange: async value => { try { await save({ [key]: parse(value) }); } catch (cause) { showError(cause); throw cause; } } });
      return [
        row('retention', 'Desired retention (%)', settings.retention * 100, 'number', value => Number(value) / 100, { min: 70, max: 99, step: 1 }),
        row('learningSteps', 'Learning steps (minutes)', settings.learningSteps.map(value => `${value}m`).join(' '), 'text', parseSteps),
        row('relearningSteps', 'Relearning steps (minutes)', settings.relearningSteps.map(value => `${value}m`).join(' '), 'text', parseSteps),
        row('dayStart', 'Day starts at (hour)', settings.dayStart, 'number', Number, { min: 0, max: 23, step: 1 }),
        row('chunkBudget', 'Generation chunk budget (estimated tokens)', settings.chunkBudget, 'number', Number, { min: 1, step: 1 }),
      ];
    };
    const changeModels = async patch => {
      if (modelBusy || signal.aborted) return;
      modelBusy = true; updateModels(snapshot.settings);
      try { await save(patch); if (!signal.aborted) overrideDraft = false; }
      finally { modelBusy = false; if (!signal.aborted) updateModels(snapshot.settings); }
    };
    const followCheapRow = settings => ({ key: 'followCheapSlot', label: 'Model', description: 'Follow cheap slot', type: 'toggle', value: followingCheap(settings), disabled: modelBusy,
      onChange: async follow => {
        if (modelBusy || signal.aborted) return;
        if (follow) await changeModels({ modelOverride: null, thinkingOverride: null });
        else if (catalog?.slots?.cheap?.model) await changeModels({ modelOverride: catalog.slots.cheap.model, thinkingOverride: catalog.slots.cheap.thinkingLevel ?? null });
        else { overrideDraft = true; updateModels(snapshot.settings); }
      },
    });
    const updateModels = settings => {
      const following = followingCheap(settings), model = settings.modelOverride || catalog?.slots?.cheap?.model || undefined;
      followRows?.update({ rows: [followCheapRow(settings)] });
      if (modelPickers) modelPickers.hidden = following;
      if (modelRow) modelRow.hidden = following;
      if (thinkingRow) thinkingRow.hidden = following;
      modelPicker?.update({ value: model, disabled: following || modelBusy });
      thinkingPicker?.update({ model, value: settings.thinkingOverride ?? (settings.modelOverride ? undefined : catalog?.slots?.cheap?.thinkingLevel), disabled: following || modelBusy || !model });
    };
    observe((state, loadError) => {
      if (signal.aborted) return; if (loadError) { showError(loadError); return; }
      if (!initialized) {
        initialized = true; rows = widget(ctx.ui.mountSettingsRows(fields, { rows: settingsRows(state.settings) }, { signal }), signal);
        const followSlot = el('div', 'fc-follow-cheap-row');
        modelPickers = el('div', 'fc-model-overrides');
        modelRow = el('div', 'fc-model-row'); thinkingRow = el('div', 'fc-thinking-row');
        const modelSlot = el('div'), thinkingSlot = el('div');
        modelRow.append(modelSlot); thinkingRow.append(thinkingSlot);
        modelPickers.append(modelRow, thinkingRow); modelArea.append(followSlot, modelPickers);
        followRows = widget(ctx.ui.mountSettingsRows(followSlot, { rows: [followCheapRow(state.settings)] }, { signal }), signal);
        modelPicker = widget(ctx.ui.mountModelPicker(modelSlot, { value: state.settings.modelOverride || undefined, onChange: async value => { try { await changeModels({ modelOverride: value, thinkingOverride: null }); } catch { /* Keep error visible. */ } } }, { signal }), signal);
        thinkingPicker = widget(ctx.ui.mountThinkingPicker(thinkingSlot, { model: state.settings.modelOverride || undefined, value: state.settings.thinkingOverride ?? undefined, onChange: async value => { try { await changeModels({ thinkingOverride: value }); } catch { /* Keep error visible. */ } } }, { signal }), signal);
        updateModels(state.settings);
        void ctx.call('get-catalog').then(value => { if (!signal.aborted) { catalog = value; updateModels(snapshot.settings); } }).catch(showError);
      } else { rows.update({ rows: settingsRows(state.settings) }); updateModels(state.settings); }
    }, signal);
    return () => { scope.abort(); root.remove(); };
  }
  registrations.push(ctx.registerView({ id: 'library', name: 'Flashcards', mount: mountLibrary }));
  registrations.push(ctx.registerAction({ id: 'open', name: 'Flashcards', icon: flashcardsIcon, run: () => ctx.app.openView('library') }));
  registrations.push(ctx.placeAction({ id: 'open-sidebar', actionId: 'open', location: 'sidebar' }));
  registrations.push(ctx.registerSettings(mountSettings));
  registrations.push(ctx.onNotification(event => { if ((!event.pluginId || event.pluginId === ctx.manifest.id) && ['changed', 'batch-changed'].includes(event.topic)) void refresh(); }));
  registrations.push(ctx.onResync(() => { void refresh(); }));
  registrations.push(ctx.onAppEvent(event => { if (['sources-changed', 'activity-changed', 'chats-changed'].includes(event.type)) void refresh(); }));
  const dispose = () => { for (const unregister of registrations.splice(0).reverse()) unregister(); observers.clear(); };
  ctx.cleanup(dispose); return dispose;
}
