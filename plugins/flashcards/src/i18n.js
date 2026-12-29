// Plugin-owned localization helper for Flashcards.
// English values match the original source text verbatim so existing unit tests pass unchanged.

export const messages = {
  en: {
    // General & plugin metadata
    'plugin.name': 'Flashcards',
    'error.missingCapability': 'Flashcards requires a newer LearnHarness host with ctx.ui.{capability}. Please update LearnHarness.',
    'error.deletionBlocked': 'Wait for generation to finish or cancel it before deleting content.',
    'error.stepsEmpty': 'Enter at least one learning step.',
    'error.stepsFormat': 'Use whole minutes, separated by spaces or commas (for example 1m 10m).',
    'error.stepsRange': 'Steps must be increasing positive whole minutes, each shorter than one day.',
    'error.deckNameRequired': 'Enter a deck name.',
    'error.chooseDeck': 'Choose at least one deck.',
    'error.singleFileOnly': 'Choose one file at a time.',
    'error.updateForFiles': 'Update LearnHarness to generate flashcards from files.',

    // Common buttons
    'action.cancel': 'Cancel',
    'action.close': 'Close',
    'action.save': 'Save',
    'action.create': 'Create',
    'action.edit': 'Edit',
    'action.delete': 'Delete',
    'action.start': 'Start',
    'action.clear': 'Clear',
    'action.review': 'Review',
    'action.next': 'Next',

    // Generation dialogs & status
    'generation.title': 'Generate flashcards',
    'generation.summary': '{source} (approximately {tokens} input tokens)',
    'generation.propositionsCount': '{count} propositions',
    'generation.button': 'Generate',
    'generation.fromFile': 'Generate from file…',
    'generation.chooseFileAria': 'Choose a file for flashcards',
    'generation.convertingFile': 'Converting file…',
    'generation.preparing': 'Preparing generation…',
    'generation.batchSummary': 'Generation: {status} · {completed}/{total} chunks · {added} cues added',
    'generation.emptyFileResult': 'No flashcards were generated from this file.',
    'generation.chunkError': 'Chunk {id}: {error}',
    'generation.cancel': 'Cancel generation',
    'generation.retryFailed': 'Retry failed…',
    'generation.retrySaving': 'Retry saving',
    'generation.status.running': 'running',
    'generation.status.pending': 'pending',
    'generation.status.queued': 'queued',
    'generation.status.cancelling': 'cancelling',
    'generation.status.completed': 'completed',
    'generation.status.cancelled': 'cancelled',
    'generation.status.interrupted': 'interrupted',
    'generation.status.partial': 'partial',
    'generation.status.failed': 'failed',
    'generation.status.saving': 'saving',
    'generation.status.applied': 'applied',

    // Card / cue / deck dialogs
    'card.create': 'Create card',
    'cue.add': 'Add cue',
    'cue.edit': 'Edit cue',
    'cue.defaultName': 'Cue',
    'field.name': 'Name',
    'field.question': 'Question (Markdown)',
    'field.answer': 'Answer (Markdown)',
    'delete.title': 'Delete flashcards?',
    'delete.description': '{count} {unit} will be deleted from every deck. Targets with no remaining cues and their schedules will be removed. Past review statistics are kept. Learning-graph data is unchanged.',
    'delete.unit.one': 'cue',
    'delete.unit.other': 'cues',
    'delete.emptyDecks': 'Delete empty decks too',
    'delete.selected': 'Delete selected',
    'memberships.title': 'Deck memberships',
    'memberships.description': 'Memberships share the same cues, schedule, and history. Keep at least one deck.',
    'memberships.save': 'Save memberships',
    'deck.settings': 'Deck settings',
    'deck.create': 'Create deck',
    'deck.name': 'Deck name',
    'deck.newLimit': 'New propositions per day',
    'deck.delete': 'Delete deck…',
    'deck.rename': 'Rename deck',
    'deck.panelAria': 'Decks',

    // Library toolbar & selection
    'search.placeholder': 'Search decks, propositions, and cues',
    'search.aria': 'Search flashcards',
    'selection.count': '{count} selected',
    'selection.reviewAll': 'Review all',
    'selection.reviewSelected': 'Review selected',
    'selection.practiceAll': 'Practice all',
    'selection.practiceSelected': 'Practice selected',

    // Library tree
    'tree.label': 'Flashcards library',
    'tree.header.name': 'Name',
    'tree.header.propositions': 'Propositions',
    'tree.header.due': 'Due',
    'tree.header.newToday': 'New today',
    'tree.select': 'Select {label}',
    'tree.toggle': 'Toggle {label}',
    'tree.menu.decks': 'Decks…',
    'tree.menu.moveUp': 'Move up',
    'tree.menu.moveDown': 'Move down',
    'tree.actions.deck': 'Deck actions',
    'tree.actions.proposition': 'Proposition actions',
    'tree.actions.cue': 'Cue actions',
    'tree.cuesCount': '{count} cues',
    'tree.archive': 'Archive',
    'tree.emptySearch': 'No matching flashcards.',
    'tree.empty': 'No flashcards yet. Pick knowledge or upload a file above to generate your first cues.',

    // Review & practice
    'review.title': 'Flashcard review',
    'review.practiceTitle': 'Flashcard practice',
    'review.practiceNote': 'Practice mode does not change your review schedule.',
    'review.practiceComplete': 'Practice complete.',
    'review.remaining': '{count} {unit} remaining',
    'review.remainingUnit.one': 'card',
    'review.remainingUnit.other': 'cards',
    'review.ready': '{count} ready',
    'review.revealAnswer': 'Reveal answer',
    'review.retryNext': 'Retry next card',
    'review.loadingNext': 'Loading next card…',
    'review.nextDue': 'No cards ready. Next due {date}.',
    'review.noneDue': 'No cards due in this selection.',
    'review.rating.again': 'Again',
    'review.rating.hard': 'Hard',
    'review.rating.good': 'Good',
    'review.rating.easy': 'Easy',
    'review.interval.seconds': '{value}s',
    'review.interval.minutes': '{value}m',
    'review.interval.hours': '{value}h',
    'review.interval.days': '{value}d',
    'review.shortcut.space': 'Space',

    // Settings
    'settings.retention': 'Desired retention (%)',
    'settings.learningSteps': 'Learning steps (minutes)',
    'settings.relearningSteps': 'Relearning steps (minutes)',
    'settings.dayStart': 'Day starts at (hour)',
    'settings.chunkBudget': 'Generation chunk budget (estimated tokens)',
    'settings.model': 'Model',
    'settings.followCheapSlot': 'Follow cheap slot',

    // Dashboard
    'dashboard.title': 'Spaced repetition',
    'dashboard.loading': 'Loading statistics…',
    'dashboard.currentStates': 'Current states',
    'dashboard.stateCaption': 'Active propositions with at least one cue.',
    'dashboard.state.new': 'New',
    'dashboard.state.learning': 'Learning',
    'dashboard.state.review': 'Review',
    'dashboard.state.relearning': 'Relearning',
    'dashboard.dueTitle': 'Scheduled due',
    'dashboard.dueCaption': 'Current scheduled due dates.',
    'dashboard.activityTitle': 'Scheduled reviews',
    'dashboard.activityCaption': 'Scheduled review ratings recorded each day.',
    'dashboard.overdue': 'Overdue',
    'dashboard.today': 'Today',
    'dashboard.noData': 'No data available.',
  },
  ru: {
    // General & plugin metadata
    'plugin.name': 'Флеш-карточки',
    'error.missingCapability': 'Для работы «Флеш-карточек» требуется более новая версия LearnHarness с поддержкой ctx.ui.{capability}. Пожалуйста, обновите LearnHarness.',
    'error.deletionBlocked': 'Дождитесь завершения генерации или отмените её перед удалением содержимого.',
    'error.stepsEmpty': 'Укажите хотя бы один шаг обучения.',
    'error.stepsFormat': 'Используйте целые минуты, разделённые пробелами или запятыми (например, 1m 10m).',
    'error.stepsRange': 'Шаги должны быть возрастающими положительными целыми минутами, каждый меньше суток.',
    'error.deckNameRequired': 'Введите название колоды.',
    'error.chooseDeck': 'Выберите хотя бы одну колоду.',
    'error.singleFileOnly': 'Выбирайте по одному файлу за раз.',
    'error.updateForFiles': 'Обновите LearnHarness, чтобы создавать флеш-карточки из файлов.',

    // Common buttons
    'action.cancel': 'Отмена',
    'action.close': 'Закрыть',
    'action.save': 'Сохранить',
    'action.create': 'Создать',
    'action.edit': 'Изменить',
    'action.delete': 'Удалить',
    'action.start': 'Начать',
    'action.clear': 'Сбросить',
    'action.review': 'Повторять',
    'action.next': 'Далее',

    // Generation dialogs & status
    'generation.title': 'Создать флеш-карточки',
    'generation.summary': '{source} (примерно {tokens} входных токенов)',
    'generation.propositionsCount': '{count} {unit}',
    'generation.propositionsUnit.one': 'утверждение',
    'generation.propositionsUnit.few': 'утверждения',
    'generation.propositionsUnit.many': 'утверждений',
    'generation.propositionsUnit.other': 'утверждений',
    'generation.button': 'Создать',
    'generation.fromFile': 'Создать из файла…',
    'generation.chooseFileAria': 'Выбрать файл для флеш-карточек',
    'generation.convertingFile': 'Преобразование файла…',
    'generation.preparing': 'Подготовка к генерации…',
    'generation.batchSummary': 'Генерация: {status} · фрагментов: {completed}/{total} · добавлено подсказок: {added}',
    'generation.emptyFileResult': 'Из этого файла не создано ни одной флеш-карточки.',
    'generation.chunkError': 'Фрагмент {id}: {error}',
    'generation.cancel': 'Отменить генерацию',
    'generation.retryFailed': 'Повторить неудачные…',
    'generation.retrySaving': 'Повторить сохранение',
    'generation.status.running': 'выполняется',
    'generation.status.pending': 'ожидание',
    'generation.status.queued': 'в очереди',
    'generation.status.cancelling': 'отмена',
    'generation.status.completed': 'завершено',
    'generation.status.cancelled': 'отменено',
    'generation.status.interrupted': 'прервано',
    'generation.status.partial': 'частично',
    'generation.status.failed': 'ошибка',
    'generation.status.saving': 'сохранение',
    'generation.status.applied': 'применено',

    // Card / cue / deck dialogs
    'card.create': 'Создать карточку',
    'cue.add': 'Добавить подсказку',
    'cue.edit': 'Редактировать подсказку',
    'cue.defaultName': 'Подсказка',
    'field.name': 'Название',
    'field.question': 'Вопрос (Markdown)',
    'field.answer': 'Ответ (Markdown)',
    'delete.title': 'Удалить флеш-карточки?',
    'delete.description': 'Будет удалено {count} {unit} из всех колод. Утверждения без оставшихся подсказок и их расписания будут удалены. Прошлая статистика повторений сохранится. Данные графа знаний не изменятся.',
    'delete.unit.one': 'подсказка',
    'delete.unit.few': 'подсказки',
    'delete.unit.many': 'подсказок',
    'delete.unit.other': 'подсказок',
    'delete.emptyDecks': 'Удалять также пустые колоды',
    'delete.selected': 'Удалить выбранное',
    'memberships.title': 'Колоды утверждения',
    'memberships.description': 'Утверждение в разных колодах использует общие подсказки, расписание и историю. Оставьте хотя бы одну колоду.',
    'memberships.save': 'Сохранить колоды',
    'deck.settings': 'Настройки колоды',
    'deck.create': 'Создать колоду',
    'deck.name': 'Название колоды',
    'deck.newLimit': 'Новых утверждений в день',
    'deck.delete': 'Удалить колоду…',
    'deck.rename': 'Переименовать колоду',
    'deck.panelAria': 'Колоды',

    // Library toolbar & selection
    'search.placeholder': 'Поиск колод, утверждений и подсказок',
    'search.aria': 'Поиск флеш-карточек',
    'selection.count': 'Выбрано: {count}',
    'selection.reviewAll': 'Повторять всё',
    'selection.reviewSelected': 'Повторять выбранное',
    'selection.practiceAll': 'Практиковать всё',
    'selection.practiceSelected': 'Практиковать выбранное',

    // Library tree
    'tree.label': 'Библиотека флеш-карточек',
    'tree.header.name': 'Название',
    'tree.header.propositions': 'Утверждения',
    'tree.header.due': 'К повтору',
    'tree.header.newToday': 'Новые сегодня',
    'tree.select': 'Выбрать: {label}',
    'tree.toggle': 'Раскрыть или свернуть: {label}',
    'tree.menu.decks': 'Колоды…',
    'tree.menu.moveUp': 'Переместить вверх',
    'tree.menu.moveDown': 'Переместить вниз',
    'tree.actions.deck': 'Действия с колодой',
    'tree.actions.proposition': 'Действия с утверждением',
    'tree.actions.cue': 'Действия с подсказкой',
    'tree.cuesCount': '{count} {unit}',
    'tree.cuesUnit.one': 'подсказка',
    'tree.cuesUnit.few': 'подсказки',
    'tree.cuesUnit.many': 'подсказок',
    'tree.cuesUnit.other': 'подсказок',
    'tree.archive': 'Архив',
    'tree.emptySearch': 'Подходящих флеш-карточек не найдено.',
    'tree.empty': 'Флеш-карточек пока нет. Выберите узлы графа знаний или загрузите файл выше, чтобы создать первые подсказки.',

    // Review & practice
    'review.title': 'Повторение флеш-карточек',
    'review.practiceTitle': 'Практика по флеш-карточкам',
    'review.practiceNote': 'Режим практики не меняет ваше расписание повторений.',
    'review.practiceComplete': 'Практика завершена.',
    'review.remaining': 'Осталось: {count} {unit}',
    'review.remainingUnit.one': 'карточка',
    'review.remainingUnit.few': 'карточки',
    'review.remainingUnit.many': 'карточек',
    'review.remainingUnit.other': 'карточек',
    'review.ready': 'Готово: {count}',
    'review.revealAnswer': 'Показать ответ',
    'review.retryNext': 'Повторить загрузку карточки',
    'review.loadingNext': 'Загрузка следующей карточки…',
    'review.nextDue': 'Нет готовых карточек. Следующая — {date}.',
    'review.noneDue': 'В этой выборке нет карточек к повторению.',
    'review.rating.again': 'Снова',
    'review.rating.hard': 'Трудно',
    'review.rating.good': 'Хорошо',
    'review.rating.easy': 'Легко',
    'review.interval.seconds': '{value} с',
    'review.interval.minutes': '{value} мин',
    'review.interval.hours': '{value} ч',
    'review.interval.days': '{value} д',
    'review.shortcut.space': 'Пробел',

    // Settings
    'settings.retention': 'Целевое удержание (%)',
    'settings.learningSteps': 'Шаги изучения (минуты)',
    'settings.relearningSteps': 'Шаги переобучения (минуты)',
    'settings.dayStart': 'Начало дня (час)',
    'settings.chunkBudget': 'Бюджет фрагмента генерации (примерно токенов)',
    'settings.model': 'Модель',
    'settings.followCheapSlot': 'Использовать бюджетную модель',

    // Dashboard
    'dashboard.title': 'Интервальное повторение',
    'dashboard.loading': 'Загрузка статистики…',
    'dashboard.currentStates': 'Текущие состояния',
    'dashboard.stateCaption': 'Активные утверждения хотя бы с одной подсказкой.',
    'dashboard.state.new': 'Новые',
    'dashboard.state.learning': 'Изучаются',
    'dashboard.state.review': 'Повторение',
    'dashboard.state.relearning': 'Переобучение',
    'dashboard.dueTitle': 'Запланировано к повтору',
    'dashboard.dueCaption': 'Текущие запланированные даты повторения.',
    'dashboard.activityTitle': 'Выполненные повторения',
    'dashboard.activityCaption': 'Оценки плановых повторений, записанные по дням.',
    'dashboard.overdue': 'Просрочено',
    'dashboard.today': 'Сегодня',
    'dashboard.noData': 'Нет данных.',
  },
};

const backendErrorTranslationsRu = [
  ['Wait for generation to finish or cancel it before deleting content.', 'Дождитесь завершения генерации или отмените её перед удалением содержимого.'],
  ['Flashcards is disabled.', 'Плагин «Флеш-карточки» отключён.'],
  ['Could not read the knowledge graph.', 'Не удалось прочитать граф знаний.'],
  ['Proposition not found.', 'Утверждение не найдено.'],
  ['Deck not found.', 'Колода не найдена.'],
  ['File source not found.', 'Файловый источник не найден.'],
  ['Configure the cheap model slot or choose a Flashcards model override.', 'Настройте бюджетный слот модели или выберите модель для флеш-карточек.'],
  ['The selected model is unavailable. Choose a configured model.', 'Выбранная модель недоступна. Выберите настроенную модель.'],
  ['The selected thinking level is not supported by this model.', 'Выбранный уровень рассуждения не поддерживается этой моделью.'],
  ['Invalid operation input.', 'Некорректные входные данные операции.'],
  ['The target is no longer in the graph.', 'Цель больше не существует в графе знаний.'],
  ['This request ID was already used for different work.', 'Этот идентификатор запроса уже использовался для другой операции.'],
  ['Daily limit must be a nonnegative safe whole number.', 'Дневной лимит должен быть неотрицательным целым числом.'],
  ['Invalid deletion options.', 'Некорректные параметры удаления.'],
  ['Select content to delete.', 'Выберите содержимое для удаления.'],
  ['The library changed. Reload and confirm the deletion again.', 'Библиотека изменилась. Обновите страницу и подтвердите удаление снова.'],
  ['Selected card no longer exists.', 'Выбранная карточка больше не существует.'],
  ['Keep at least one deck membership.', 'Оставьте утверждение хотя бы в одной колоде.'],
  ['This card changed elsewhere. Reload before saving.', 'Эта карточка была изменена в другом месте. Обновите данные перед сохранением.'],
  ['This card changed elsewhere. Reload before deleting.', 'Эта карточка была изменена в другом месте. Обновите данные перед удалением.'],
  ['Card not found.', 'Карточка не найдена.'],
  ['Invalid order direction.', 'Некорректное направление перемещения.'],
  ['Invalid order kind.', 'Некорректный тип элемента для перемещения.'],
  ['Item not found.', 'Элемент не найден.'],
  ['Select proposition IDs.', 'Выберите идентификаторы утверждений.'],
  ['Select at least one proposition.', 'Выберите хотя бы одно утверждение.'],
  ['A generation batch is already active.', 'Пакет генерации уже выполняется.'],
  ['File generation batch not found.', 'Пакет генерации из файла не найден.'],
  ['No failed file chunks remain to retry.', 'Не осталось неудачных фрагментов файла для повтора.'],
  ['The saved file source changed. Retry was not started.', 'Сохранённый файловый источник изменился. Повтор не запущен.'],
  ['The generation plan expired. Run preflight again.', 'План генерации устарел. Запустите предварительный расчёт снова.'],
  ['The library or model changed. Run preflight again.', 'Библиотека или модель изменились. Запустите предварительный расчёт снова.'],
  ['The file changed. Run preflight again.', 'Файл изменился. Запустите предварительный расчёт снова.'],
  ['Selected knowledge changed. Run preflight again.', 'Выбранные знания изменились. Запустите предварительный расчёт снова.'],
  ['Batch not found.', 'Пакет генерации не найден.'],
  ['Selected deck no longer exists.', 'Выбранная колода больше не существует.'],
  ['Invalid review selection.', 'Некорректная выборка для повторения.'],
  ['Invalid cue selection: use an array of cue IDs.', 'Некорректная выборка подсказок: передайте массив идентификаторов.'],
  ['This review expired. Load the next card.', 'Эта сессия повторения истекла. Загрузите следующую карточку.'],
  ['This review changed elsewhere. Load the next card.', 'Повторение было изменено в другом месте. Загрузите следующую карточку.'],
  ['The proposition is no longer in the graph.', 'Утверждение больше не находится в графе знаний.'],
  ['The review selection changed. Load the next card.', 'Выборка для повторения изменилась. Загрузите следующую карточку.'],
  ['This card is no longer available in the review selection.', 'Эта карточка больше недоступна в выборке для повторения.'],
  ['Reveal the answer before rating.', 'Сначала покажите ответ, прежде чем ставить оценку.'],
  ['The new-proposition limit has been reached for this deck.', 'Для этой колоды достигнут дневной лимит новых утверждений.'],
  ['This proposition is not due.', 'Время повторения этого утверждения ещё не наступило.'],
  ['Invalid rating.', 'Некорректная оценка.'],
  ['Desired retention must be between 70% and 99%.', 'Целевое удержание должно быть от 70% до 99%.'],
  ['Use nonempty, increasing whole-minute steps shorter than one day.', 'Используйте непустые возрастающие шаги в целых минутах короче суток.'],
  ['Study-day start must be a whole hour from 0 to 23.', 'Начало учебного дня должно быть целым часом от 0 до 23.'],
  ['Input budget must be a positive safe whole number.', 'Бюджет ввода должен быть положительным целым числом.'],
  ['Invalid model override.', 'Некорректное переопределение модели.'],
  ['Invalid thinking level.', 'Некорректный уровень рассуждения.'],
  ['Replacement decks are no longer used. Reload Flashcards.', 'Заменяющие колоды больше не используются. Перезагрузите «Флеш-карточки».'],
  ['The worker record could not be read. No result has been assumed.', 'Не удалось прочитать запись фоновой задачи. Результат не принят.'],
  ['This app build does not provide the plugin capabilities required by Flashcards.', 'Эта сборка приложения не предоставляет возможности плагинов, необходимые для «Флеш-карточек».'],
];

const backendFieldLabelsRu = {
  'Deck name': 'Название колоды',
  'Request ID': 'Идентификатор запроса',
  'Question': 'Вопрос',
  'Answer': 'Ответ',
  'Deck ID': 'Идентификатор колоды',
  'Name': 'Название',
  'Target ID': 'Идентификатор цели',
  'File name': 'Имя файла',
};

const interpolate = (template, values) =>
  values ? template.replace(/\{(\w+)\}/g, (_, name) => (values[name] === undefined ? `{${name}}` : String(values[name]))) : template;

export function resolveLocale(ctx) {
  return ctx?.i18n?.locale === 'ru' ? 'ru' : 'en';
}

export function createTranslator(ctx) {
  const locale = () => resolveLocale(ctx);
  const t = (key, values) => {
    const lang = locale();
    const template = messages[lang]?.[key] ?? messages.en[key] ?? key;
    return interpolate(template, values);
  };
  const plural = (count, forms) => {
    const lang = locale();
    if (ctx?.i18n?.locale === lang && typeof ctx?.i18n?.plural === 'function') {
      return ctx.i18n.plural(count, forms);
    }
    const rule = new Intl.PluralRules(lang).select(Math.abs(count));
    return forms[rule] ?? forms.other;
  };
  const formatNumber = (value, options) => {
    const lang = locale();
    if (lang === 'ru') {
      if (ctx?.i18n?.locale === 'ru' && typeof ctx?.i18n?.formatNumber === 'function') {
        return ctx.i18n.formatNumber(value, options);
      }
      return new Intl.NumberFormat('ru', options).format(value);
    }
    return options ? new Intl.NumberFormat(undefined, options).format(value) : value.toLocaleString();
  };
  const formatDate = (value, options) => {
    const lang = locale();
    if (lang === 'ru') {
      if (ctx?.i18n?.locale === 'ru' && typeof ctx?.i18n?.formatDate === 'function') {
        return ctx.i18n.formatDate(value, options);
      }
      return new Date(value).toLocaleDateString('ru', options);
    }
    return new Date(value).toLocaleDateString(undefined, options);
  };
  const formatDateTime = (value, options) => {
    const lang = locale();
    if (lang === 'ru') {
      if (ctx?.i18n?.locale === 'ru' && typeof ctx?.i18n?.formatDate === 'function') {
        return ctx.i18n.formatDate(value, options ?? { dateStyle: 'short', timeStyle: 'short' });
      }
      return new Date(value).toLocaleString('ru', options);
    }
    return new Date(value).toLocaleString(undefined, options);
  };
  const formatError = error => {
    const raw = error instanceof Error ? error.message : String(error);
    if (locale() !== 'ru') return raw;
    for (const [en, ru] of backendErrorTranslationsRu) {
      if (raw === en) return ru;
    }
    const blankMatch = /^(.+) must not be blank\.$/.exec(raw);
    if (blankMatch) return `Поле «${backendFieldLabelsRu[blankMatch[1]] ?? blankMatch[1]}» не должно быть пустым.`;
    const unsupportedMatch = /^Unsupported setting: (.+)$/.exec(raw);
    if (unsupportedMatch) return `Неподдерживаемая настройка: ${unsupportedMatch[1]}`;
    const missingPropMatch = /^Selected proposition is no longer in the graph: (.+)$/.exec(raw);
    if (missingPropMatch) return `Выбранное утверждение больше не находится в графе знаний: ${missingPropMatch[1]}`;
    const saveResultMatch = /^Result could not be saved: (.+)$/.exec(raw);
    if (saveResultMatch) return `Не удалось сохранить результат: ${saveResultMatch[1]}`;
    const cleanupMatch = /^Content was deleted, but saved-file cleanup is pending: (.+)\. Retry deletion or reload Flashcards to finish cleanup\.$/.exec(raw);
    if (cleanupMatch) return `Содержимое удалено, но очистка сохранённых файлов отложена: ${cleanupMatch[1]}. Повторите удаление или перезагрузите «Флеш-карточки», чтобы завершить очистку.`;
    return raw;
  };
  const onChange = listener => {
    if (typeof ctx?.i18n?.onChange === 'function') return ctx.i18n.onChange(listener);
    return () => {};
  };
  return { get locale() { return locale(); }, t, plural, formatNumber, formatDate, formatDateTime, formatError, onChange };
}
