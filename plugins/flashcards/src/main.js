import { mountLibraryTree } from './library-tree.js';
import { createReviewController } from './review.js';
import { mountDashboard } from './dashboard.js';
import { buildPracticeCards } from './practice-queue.js';
import { uuid } from './uuid.js';
import { flashcardsIcon } from './icon.js';

const el = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};
const message = error => error instanceof Error ? error.message : String(error);
// i18n seam (inc-14 Option A): local EN fallback mirrors messages/en.json pluginFlashcards.dialogs/fileFlow/settings/meta (+errors.capabilityMissing).
// Generated from the catalog; drift-guard tests pin both sides. EN plural categories are
// byte-identical where the source renders statically (house law); fallback picks 'other'.
const enDefault = (key, values) => {
	const templates = {
		"dialogs.enterLearningStep": "Enter at least one learning step.",
		"dialogs.stepsFormatHint": "Use whole minutes, separated by spaces or commas (for example 1m 10m).",
		"dialogs.stepsIncreasing": "Steps must be increasing positive whole minutes, each shorter than one day.",
		"dialogs.generateFlashcards": "Generate flashcards",
		"dialogs.start": "Start",
		"dialogs.questionLabel": "Question (Markdown)",
		"dialogs.answerLabel": "Answer (Markdown)",
		"dialogs.addCue": "Add cue",
		"dialogs.createCard": "Create card",
		"dialogs.editCue": "Edit cue",
		"dialogs.deleteFlashcardsTitle": "Delete flashcards?",
		"dialogs.deleteEmptyDecksToo": "Delete empty decks too",
		"dialogs.deckMemberships": "Deck memberships",
		"dialogs.membershipsShare": "Memberships share the same cues, schedule, and history. Keep at least one deck.",
		"dialogs.saveMemberships": "Save memberships",
		"dialogs.chooseAtLeastOneDeck": "Choose at least one deck.",
		"dialogs.deckSettings": "Deck settings",
		"dialogs.createDeck": "Create deck",
		"dialogs.deckName": "Deck name",
		"dialogs.newPropositionsPerDay": "New propositions per day",
		"dialogs.enterDeckName": "Enter a deck name.",
		"dialogs.create": "Create",
		"dialogs.deleteDeck": "Delete deck…",
		"dialogs.cancel": "Cancel",
		"dialogs.save": "Save",
		"dialogs.delete": "Delete",
		"dialogs.close": "Close",
		"dialogs.edit": "Edit",
		"dialogs.clear": "Clear",
		"dialogs.propositionCount.one": "{count} propositions",
		"dialogs.propositionCount.few": "{count} propositions",
		"dialogs.propositionCount.many": "{count} propositions",
		"dialogs.propositionCount.other": "{count} propositions",
		"dialogs.deleteBody.one": "{count} cue will be deleted from every deck. Targets with no remaining cues and their schedules will be removed. Past review statistics are kept. Learning-graph data is unchanged.",
		"dialogs.deleteBody.few": "{count} cues will be deleted from every deck. Targets with no remaining cues and their schedules will be removed. Past review statistics are kept. Learning-graph data is unchanged.",
		"dialogs.deleteBody.many": "{count} cues will be deleted from every deck. Targets with no remaining cues and their schedules will be removed. Past review statistics are kept. Learning-graph data is unchanged.",
		"dialogs.deleteBody.other": "{count} cues will be deleted from every deck. Targets with no remaining cues and their schedules will be removed. Past review statistics are kept. Learning-graph data is unchanged.",
		"fileFlow.chooseFile": "Choose a file for flashcards",
		"fileFlow.generate": "Generate",
		"fileFlow.generateFromFile": "Generate from file…",
		"fileFlow.updateForFiles": "Update LearnHarness to generate flashcards from files.",
		"fileFlow.decksHeading": "Decks",
		"fileFlow.searchPlaceholder": "Search decks, propositions, and cues",
		"fileFlow.searchAria": "Search flashcards",
		"fileFlow.reviewAll": "Review all",
		"fileFlow.practiceAll": "Practice all",
		"fileFlow.deleteSelected": "Delete selected",
		"fileFlow.reviewSelected": "Review selected",
		"fileFlow.practiceSelected": "Practice selected",
		"fileFlow.selectedCount": "{count} selected",
		"fileFlow.oneFileAtATime": "Choose one file at a time.",
		"fileFlow.convertingFile": "Converting file…",
		"fileFlow.preparingGeneration": "Preparing generation…",
		"fileFlow.noCardsFromFile": "No flashcards were generated from this file.",
		"fileFlow.chunkError": "Chunk {id}: {error}",
		"fileFlow.cancelGeneration": "Cancel generation",
		"fileFlow.retryFailed": "Retry failed…",
		"fileFlow.retrySaving": "Retry saving",
		"fileFlow.generationStatus": "Generation: {status}",
		"fileFlow.statusQueued": "queued",
		"fileFlow.statusRunning": "running",
		"fileFlow.statusCompleted": "completed",
		"fileFlow.statusCancelled": "cancelled",
		"fileFlow.statusInterrupted": "interrupted",
		"fileFlow.statusSucceeded": "succeeded",
		"fileFlow.statusFailed": "failed",
		"fileFlow.summaryTemplate": "{source} (approximately {tokens} input tokens)",
		"fileFlow.chunksPhrase.one": "{completed}/{total} chunks",
		"fileFlow.chunksPhrase.few": "{completed}/{total} chunks",
		"fileFlow.chunksPhrase.many": "{completed}/{total} chunks",
		"fileFlow.chunksPhrase.other": "{completed}/{total} chunks",
		"fileFlow.cuesAdded.one": "{added} cues added",
		"fileFlow.cuesAdded.few": "{added} cues added",
		"fileFlow.cuesAdded.many": "{added} cues added",
		"fileFlow.cuesAdded.other": "{added} cues added",
		"fileFlow.deletionBlockedTitle": "Wait for generation to finish or cancel it before deleting content.",
		"settings.desiredRetention": "Desired retention (%)",
		"settings.learningStepsMinutes": "Learning steps (minutes)",
		"settings.relearningStepsMinutes": "Relearning steps (minutes)",
		"settings.dayStartsAtHour": "Day starts at (hour)",
		"settings.chunkBudgetLabel": "Generation chunk budget (estimated tokens)",
		"settings.modelTwin": "Model",
		"settings.followCheapDescription": "Follow cheap slot",
		"errors.capabilityMissing": "Flashcards requires a newer LearnHarness host with ctx.ui.{capability}. Please update LearnHarness.",
		"meta.pluginName": "Flashcards",
	};
	const tpl = templates[key];
	if (tpl === undefined) return key;
	return tpl.replace(/\{(\w+)\}/g, (_, name) => String(values?.[name] ?? `{${name}}`));
};
// English CLDR subset: sufficient for EN pins (production RU uses host-provided ctx.pluralForm).
const enPluralForm = n => n === 1 ? 'one' : 'other';
const generationSummary = (source, tokens, t = enDefault) => t('fileFlow.summaryTemplate', { source, tokens: tokens.toLocaleString() });
const trashIcon = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7M14 10v7"/></svg>';
const activeBatch = batch => batch && ['running', 'pending', 'queued', 'cancelling'].includes(batch.status);
function lifetime(...parents) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  for (const parent of parents) { if (parent.aborted) abort(); else parent.addEventListener('abort', abort, { once: true }); }
  controller.signal.addEventListener('abort', () => { for (const parent of parents) parent.removeEventListener('abort', abort); }, { once: true });
  return controller;
}
function parseSteps(text, t = enDefault) {
  const parts = text.trim().split(/[\s,]+/).filter(Boolean);
  if (!parts.length) throw new Error(t('dialogs.enterLearningStep'));
  const values = parts.map(part => {
    const match = /^(\d+)(m|h)?$/i.exec(part);
    if (!match) throw new Error(t('dialogs.stepsFormatHint'));
    return Number(match[1]) * (match[2]?.toLowerCase() === 'h' ? 60 : 1);
  });
  if (values.some((value, index) => !Number.isSafeInteger(value) || value <= 0 || value >= 1440 || (index > 0 && value <= values[index - 1]))) throw new Error(t('dialogs.stepsIncreasing'));
  return values;
}

export function activate(ctx) {
  // Safe translator/plural bindings: host-provided when available (production), local EN
  // fallback otherwise (test fixtures without full context).
  // The host's t resolves FULL catalog dot-paths; plugin call sites use keys
  // relative to this plugin's namespace, so scope them onto the reserved prefix.
  const hostT = typeof ctx?.t === 'function' ? ctx.t : undefined;
  const scopeKey = key => 'pluginFlashcards.' + key;
  const tr = hostT ? (key, values) => hostT(scopeKey(key), values) : enDefault;
  const pluralForm = typeof ctx?.pluralForm === 'function' ? ctx.pluralForm : enPluralForm;
  for (const capability of ['mountMarkdown', 'mountKnowledgePicker', 'mountTree', 'openSurface', 'openMenu']) {
    if (typeof ctx.ui?.[capability] !== 'function') throw new Error(tr('errors.capabilityMissing', { capability }));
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
  function dialog(title, parentSignal, build, closeLabel = tr('dialogs.cancel')) {
    let handle;
    handle = ctx.ui.openDialog({ title, content: (container, hostSignal) => {
      const scope = lifetime(parentSignal, hostSignal, ctx.signal), root = el('div', 'fc-root fc-dialog');
      const error = el('p', 'fc-error'); error.setAttribute('role', 'alert');
      root.append(el('h2', 'fc-dialog-heading', title)); container.append(root);
      const actions = el('div', 'fc-actions');
      const run = action => async () => { try { await action(); } catch (cause) { if (!scope.signal.aborted) error.textContent = message(cause); } };
      build({ root, actions, signal: scope.signal, run, close: () => handle?.dispose() });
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
      dialog(tr('dialogs.generateFlashcards'), signal, ({ root, actions, signal: ds, run, close }) => {
        root.append(el('p', 'fc-muted', generationSummary(tr('dialogs.propositionCount.' + pluralForm(preflight.propositionCount), { count: preflight.propositionCount }), preflight.estimatedTokens, tr)));
        button(actions, tr('dialogs.start'), run(async () => { if (await mutate('start-generation', { preflightId: preflight.id, requestId }, ds)) close(); }), ds, { variant: 'default' });
      });
    } catch (error) { if (!signal.aborted) showError(message(error)); }
  }
  function confirmFileGeneration(preflight, notices, signal, onStarted) {
    const requestId = uuid();
    dialog(tr('dialogs.generateFlashcards'), signal, ({ root, actions, signal: ds, run, close }) => {
      root.append(el('p', 'fc-muted fc-file-name', generationSummary(preflight.name, preflight.estimatedTokens, tr)));
      for (const notice of notices) root.append(el('p', 'fc-muted', notice));
      button(actions, tr('dialogs.start'), run(async () => {
        const state = await ctx.call('start-generation', { preflightId: preflight.id, requestId });
        if (ds.aborted) return;
        publish(state); close(); onStarted(state);
      }), ds, { variant: 'default' });
    });
  }
  function cueFields(root, cue = {}) {
    return {
      question: field(root, tr('dialogs.questionLabel'), cue.question, 'textarea'),
      answer: field(root, tr('dialogs.answerLabel'), cue.answer, 'textarea'),
    };
  }
  function createCard(deck, proposition, signal, onCreated) {
    const requestId = uuid();
    dialog(proposition ? tr('dialogs.addCue') : tr('dialogs.createCard'), signal, ({ root, actions, signal: ds, run, close }) => {
      const name = proposition ? null : field(root, 'Name', '');
      const { question, answer } = cueFields(root);
      button(actions, 'Save', run(async () => {
        const created = await ctx.call(proposition ? 'create-cue' : 'create-card', {
          ...(proposition ? { propositionId: proposition.id } : { deckId: deck.id, name: name.value }),
          question: question.value, answer: answer.value, requestId,
        });
        if (ds.aborted) return;
        publish(created.state); close(); onCreated(created);
      }), ds, { variant: 'default' });
    });
  }
  function editCue(proposition, cue, signal) {
    dialog(tr('dialogs.editCue'), signal, ({ root, actions, signal: ds, run, close }) => {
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
    dialog(tr('dialogs.deleteFlashcardsTitle'), signal, ({ root, actions, signal: ds, run, close }) => {
      const description = el('div', 'fc-muted fc-delete-description'); root.append(description);
      markdown(description, tr('dialogs.deleteBody.' + pluralForm(count), { count }), ds);
      const label = el('label', 'fc-check'), emptyDecks = el('input'); emptyDecks.type = 'checkbox'; emptyDecks.checked = true;
      label.append(emptyDecks, document.createTextNode(tr('dialogs.deleteEmptyDecksToo'))); root.append(label);
      const note = el('p', 'fc-muted'); root.append(note);
      let submitted;
      const confirm = button(actions, tr('dialogs.delete'), run(async () => {
        submitted ??= { ...request, deleteEmptyDecks: emptyDecks.checked };
        emptyDecks.disabled = true;
        if (await mutate('delete-content', submitted, ds)) close();
      }), ds, { variant: 'destructive' });
      observe(current => {
        if (!current) return;
        const blocked = !!activeBatch(current.batch);
        note.textContent = blocked ? tr('fileFlow.deletionBlockedTitle') : '';
        confirm.update({ disabled: blocked, title: blocked ? tr('fileFlow.deletionBlockedTitle') : undefined });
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
        const deletion = button(actions, tr('dialogs.delete'), () => { close(); deleteCue(proposition, cue, signal); }, ds, { variant: 'destructive' });
        observe(current => { if (!current) return; const blocked = !!activeBatch(current.batch); deletion.update({ disabled: blocked, title: blocked ? tr('fileFlow.deletionBlockedTitle') : undefined }); }, ds);
      }
    }, tr('dialogs.close'));
  }
  function memberships(proposition, state, signal) {
    dialog(tr('dialogs.deckMemberships'), signal, ({ root, actions, signal: ds, run, close }) => {
      root.append(el('p', 'fc-muted', tr('dialogs.membershipsShare')));
      const choices = state.decks.map(deck => {
        const label = el('label', 'fc-check'), input = el('input'); input.type = 'checkbox'; input.checked = proposition.memberships.includes(deck.id);
        label.append(input, document.createTextNode(deck.name)); root.append(label); return { id: deck.id, input };
      });
      button(actions, tr('dialogs.saveMemberships'), run(async () => {
        const deckIds = choices.filter(choice => choice.input.checked).map(choice => choice.id);
        if (!deckIds.length) throw new Error(tr('dialogs.chooseAtLeastOneDeck'));
        if (await mutate('set-memberships', { propositionId: proposition.id, deckIds }, ds)) close();
      }), ds, { variant: 'default' });
    });
  }
  function editDeck(deck, signal) {
    dialog(deck ? tr('dialogs.deckSettings') : tr('dialogs.createDeck'), signal, ({ root, actions, signal: ds, run, close }) => {
      const name = field(root, tr('dialogs.deckName'), deck?.name || ''), limit = deck ? field(root, tr('dialogs.newPropositionsPerDay'), deck.newLimit, 'number') : null;
      if (limit) { limit.min = '0'; limit.step = '1'; }
      button(actions, deck ? tr('dialogs.save') : tr('dialogs.create'), run(async () => {
        if (!name.value.trim()) throw new Error(tr('dialogs.enterDeckName'));
        const input = deck ? { id: deck.id, name: name.value, newLimit: Number(limit.value) } : { name: name.value };
        if (await mutate(deck ? 'save-deck' : 'create-deck', input, ds)) close();
      }), ds, { variant: 'default' });
      if (deck) {
        const deletion = button(actions, tr('dialogs.deleteDeck'), () => { close(); deleteContents({ deckIds: [deck.id] }, signal); }, ds, { variant: 'destructive' });
        observe(current => { if (!current) return; const blocked = !!activeBatch(current.batch); deletion.update({ disabled: blocked, title: blocked ? tr('fileFlow.deletionBlockedTitle') : undefined }); }, ds);
      }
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
    const pickerSlot = el('div', 'fc-picker'), fileInput = el('input'), fileStatus = el('p', 'fc-muted fc-file-status');
    const canConvertFiles = typeof ctx.documents?.toMarkdown === 'function';
    fileInput.type = 'file'; fileInput.multiple = false; fileInput.hidden = true; fileInput.setAttribute('aria-label', tr('fileFlow.chooseFile'));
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
    generationButton = button(toolbar, tr('fileFlow.generate'), () => confirmGeneration(generationIds, signal, showError), signal, { disabled: true, variant: 'default' });
    fileButton = button(toolbar, tr('fileFlow.generateFromFile'), () => fileInput.click(), signal, { disabled: !canConvertFiles, title: canConvertFiles ? undefined : tr('fileFlow.updateForFiles') });
    toolbar.append(fileInput);
    const deckPanel = el('section', 'fc-deck-panel'), deckToolbar = el('div', 'fc-deck-toolbar');
    deckPanel.setAttribute('aria-label', tr('fileFlow.decksHeading'));
    const searchLabel = el('label', 'fc-search'), search = el('input', 'fc-input');
    search.type = 'search'; search.placeholder = tr('fileFlow.searchPlaceholder'); search.setAttribute('aria-label', tr('fileFlow.searchAria')); searchLabel.append(search);
    const batchArea = el('div'), selectionActions = el('div', 'fc-actions fc-selection-actions'), selectionCount = el('span', 'fc-muted'), treeSlot = el('div', 'fc-tree');
    const scopeActions = el('div', 'fc-actions fc-scope-actions'), selectionSummary = el('div', 'fc-selection-summary');
    selectionSummary.append(selectionCount); selectionActions.append(scopeActions, selectionSummary);
    let selection = { cueIds: [], propositionIds: [], count: 0 }, tree, hasPracticeCards = false;
    const currentScope = () => selection.count ? { cueIds: [...selection.cueIds], propositionIds: [...selection.propositionIds] } : {};
    const reviewAction = button(scopeActions, tr('fileFlow.reviewAll'), () => review.open(currentScope()), signal);
    const practiceAction = button(scopeActions, tr('fileFlow.practiceAll'), () => practice(currentScope()), signal, { disabled: true });
    const deleteSlot = el('span', 'fc-delete-selected');
    const deleteAction = button(deleteSlot, tr('fileFlow.deleteSelected'), () => deleteContents({ cueIds: [...selection.cueIds], propositionIds: [...selection.emptyPropositionIds], deckIds: [...selection.emptyDeckIds] }, signal), signal, { icon: trashIcon, iconOnly: true, size: 'icon-sm', variant: 'ghost', title: tr('fileFlow.deleteSelected') });
    const clearSelection = button(selectionSummary, tr('dialogs.clear'), () => tree.clearSelection(), signal, { variant: 'ghost', disabled: true });
    const updateSelection = () => {
      const selected = selection.count > 0;
      selectionCount.textContent = tr('fileFlow.selectedCount', { count: selection.count });
      reviewAction.update({ label: selected ? tr('fileFlow.reviewSelected') : tr('fileFlow.reviewAll'), disabled: selected && !selection.cueIds.length });
      practiceAction.update({ label: selected ? tr('fileFlow.practiceSelected') : tr('fileFlow.practiceAll'), disabled: selected ? !selection.cueIds.length : !hasPracticeCards });
      const blocked = !!activeBatch(snapshot?.batch);
      deleteAction.update({ disabled: !selected || blocked, title: blocked ? tr('fileFlow.deletionBlockedTitle') : tr('fileFlow.deleteSelected') });
      if (selected) scopeActions.append(deleteSlot); else deleteSlot.remove();
      clearSelection.update({ disabled: !selected });
    };
    updateSelection();
    deckToolbar.append(searchLabel);
    button(deckToolbar, tr('dialogs.createDeck'), () => editDeck(null, signal), signal);
    deckPanel.append(deckToolbar, selectionActions, treeSlot);
    const dashboardSlot = el('div', 'fc-dashboard-slot');
    root.append(toolbar, fileStatus, error, batchArea, deckPanel, dashboardSlot); container.append(root);
    const dashboard = mountDashboard({ container: dashboardSlot, signal, t: hostT ? (key, values) => hostT(scopeKey(key), values) : undefined });
    tree = mountLibraryTree({ ctx, container: treeSlot, signal, button,
      onReview: scope => review.open(scope), onPreview: (p, cue, archive) => previewCue(p, cue, archive, signal),
      onEdit: (p, cue) => editCue(p, cue, signal), onDelete: (p, cue) => deleteCue(p, cue, signal),
      onCreateCard: deck => createCard(deck, null, signal, created => revealCreatedCard(created, deck.id)),
      onCreateCue: (p, deck) => createCard(deck, p, signal, created => revealCreatedCard(created, deck.id)),
      onDeckSettings: deck => editDeck(deck, signal), onMemberships: p => memberships(p, snapshot, signal),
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
    fileInput.addEventListener('change', async () => {
      const files = [...(fileInput.files || [])]; fileInput.value = '';
      if (signal.aborted || !canConvertFiles || filePreparing || activeBatch(snapshot?.batch) || !files.length) return;
      if (files.length !== 1) { showError(tr('fileFlow.oneFileAtATime')); return; }
      filePreparing = true; error.textContent = ''; fileStatus.textContent = tr('fileFlow.convertingFile'); updateGenerationButtons();
      try {
        const converted = await ctx.documents.toMarkdown(files[0], { signal });
        if (signal.aborted) return;
        fileStatus.textContent = tr('fileFlow.preparingGeneration');
        const preflight = await ctx.call('preflight-file', { name: converted.name, markdown: converted.markdown });
        if (signal.aborted) return;
        if (preflight.existingSourceId) {
          const opened = await ctx.call('open-file-deck', { sourceId: preflight.existingSourceId });
          if (signal.aborted) return;
          publish(opened.state); revealDeck(opened.deckId);
        } else confirmFileGeneration(preflight, converted.notices, signal, state => revealDeck(state.batch?.deckId));
      } catch (cause) { if (!signal.aborted) showError(message(cause)); }
      finally { if (!signal.aborted) { filePreparing = false; fileStatus.textContent = ''; updateGenerationButtons(); } }
    }, { signal });
    const retryFileGeneration = async batchId => {
      try {
        const preflight = await ctx.call('preflight-file-retry', { batchId });
        if (!signal.aborted) confirmFileGeneration(preflight, [], signal, state => revealDeck(state.batch?.deckId));
      } catch (cause) { if (!signal.aborted) showError(message(cause)); }
    };
    let batchScope = lifetime(signal);
    function renderBatch(batch) {
      batchScope.abort(); batchScope = lifetime(signal); batchArea.replaceChildren();
      const emptyFileResult = batch?.kind === 'file' && batch.status === 'completed' && batch.added === 0;
      if (!batch || (batch.status === 'completed' && !batch.error && !batch.chunks.some(chunk => chunk.error) && !emptyFileResult)) return;
      const bs = batchScope.signal, panel = el('section', 'fc-batch'); batchArea.append(panel);
      if (batch.kind === 'file') panel.append(el('p', 'fc-muted fc-file-name', batch.name));
      panel.append(el('p', '', `${tr('fileFlow.generationStatus', { status: ['queued', 'running', 'completed', 'cancelled', 'interrupted', 'succeeded', 'failed'].includes(batch.status) ? tr('fileFlow.status' + batch.status.charAt(0).toUpperCase() + batch.status.slice(1)) : batch.status })} · ${tr('fileFlow.chunksPhrase.' + pluralForm(batch.total), { completed: batch.completed, total: batch.total })} · ${tr('fileFlow.cuesAdded.' + pluralForm(batch.added), { added: batch.added })}`));
      if (emptyFileResult) panel.append(el('p', '', tr('fileFlow.noCardsFromFile')));
      for (const chunk of batch.chunks.filter(chunk => chunk.error)) panel.append(el('p', 'fc-error', tr('fileFlow.chunkError', { id: chunk.id, error: chunk.error })));
      if (batch.error) panel.append(el('p', 'fc-error', batch.error));
      const controls = el('div', 'fc-actions'); panel.append(controls);
      if (activeBatch(batch)) button(controls, tr('fileFlow.cancelGeneration'), guarded(() => mutate('cancel-generation', { batchId: batch.id }, signal)), bs);
      if (!activeBatch(batch) && (batch.kind === 'file' ? batch.failedChunkIds?.length : batch.failedTargetIds?.length)) button(controls, tr('fileFlow.retryFailed'), () => batch.kind === 'file' ? retryFileGeneration(batch.id) : confirmGeneration(batch.failedTargetIds, signal, showError), bs);
      if (batch.error) button(controls, tr('fileFlow.retrySaving'), guarded(() => mutate('resume-results', {}, signal)), bs);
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
        row('retention', tr('settings.desiredRetention'), settings.retention * 100, 'number', value => Number(value) / 100, { min: 70, max: 99, step: 1 }),
        row('learningSteps', tr('settings.learningStepsMinutes'), settings.learningSteps.map(value => `${value}m`).join(' '), 'text', (text) => parseSteps(text, tr)),
        row('relearningSteps', tr('settings.relearningStepsMinutes'), settings.relearningSteps.map(value => `${value}m`).join(' '), 'text', (text) => parseSteps(text, tr)),
        row('dayStart', tr('settings.dayStartsAtHour'), settings.dayStart, 'number', Number, { min: 0, max: 23, step: 1 }),
        row('chunkBudget', tr('settings.chunkBudgetLabel'), settings.chunkBudget, 'number', Number, { min: 1, step: 1 }),
      ];
    };
    const changeModels = async patch => {
      if (modelBusy || signal.aborted) return;
      modelBusy = true; updateModels(snapshot.settings);
      try { await save(patch); if (!signal.aborted) overrideDraft = false; }
      finally { modelBusy = false; if (!signal.aborted) updateModels(snapshot.settings); }
    };
    const followCheapRow = settings => ({ key: 'followCheapSlot', label: tr('settings.modelTwin'), description: tr('settings.followCheapDescription'), type: 'toggle', value: followingCheap(settings), disabled: modelBusy,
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
  registrations.push(ctx.registerView({ id: 'library', name: tr('meta.pluginName'), mount: mountLibrary }));
  registrations.push(ctx.registerAction({ id: 'open', name: tr('meta.pluginName'), icon: flashcardsIcon, run: () => ctx.app.openView('library') }));
  registrations.push(ctx.placeAction({ id: 'open-sidebar', actionId: 'open', location: 'sidebar' }));
  registrations.push(ctx.registerSettings(mountSettings));
  registrations.push(ctx.onNotification(event => { if ((!event.pluginId || event.pluginId === ctx.manifest.id) && ['changed', 'batch-changed'].includes(event.topic)) void refresh(); }));
  registrations.push(ctx.onResync(() => { void refresh(); }));
  registrations.push(ctx.onAppEvent(event => { if (['sources-changed', 'activity-changed', 'chats-changed'].includes(event.type)) void refresh(); }));
  const dispose = () => { for (const unregister of registrations.splice(0).reverse()) unregister(); observers.clear(); };
  ctx.cleanup(dispose); return dispose;
}
