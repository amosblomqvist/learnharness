/** Every on-screen string of the repository's word page, in one place so the wording is easy
 * to change. */
import { RELIABLE_ANSWERS, RELIABLE_DAYS, RELIABLE_TYPES } from "../ladder/abilities.ts";

/** The quick filters. */
export const FILTER_LABELS = {
  due: "Due",
  readsNotHeard: "Reads, not yet heard",
  missed: "Missed, not fixed",
  pronunciation: "Pronunciation to get",
} as const;
export const LEVEL_FILTER = "Level";
export const LEVEL_ANY = "Level: any";
export const CLEAR = "Clear";
/** The out-of-date part of the pronunciation filter's count. */
export const outOfDateCount = (n: number) => `· ${n} out of date`;

/** The level names, by the assessor's level; null is a word never assessed. */
export const NOT_ASSESSED = "Not assessed yet";
export const LEVEL_NAMES = {
  unknown: "Not known",
  claimed: "Says they know it",
  recognizes: "Recognises",
  understands: "Understands",
  produces_with_help: "Produces with help",
  produces: "Produces",
} as const;

/** The sort menu. */
export const SORT_LABEL = "Sort";
export const SORT_LABELS = { seen: "Last seen", due: "Due date", level: "Level", az: "A to Z" } as const;

/** The toolbar, the legend, the tiles and the grid's states. */
export const LANGUAGE_LABEL = "Language";
export const ALL_LANGUAGES = "All languages";
export const SEARCH_LABEL = "Find a word";
/** What search ignores, with tone marks only under the Chinese filter. */
export const searchHint = (language: string) => `Search looks at the word, its meanings, other spellings, and any pronunciation that has been fetched. ${language === "zh" ? "It ignores capital letters and tone marks." : "It ignores capital letters and marks on letters, such as accents."}`;
/** Off by default. */
export const SHOW_PRONUNCIATION = "Show pronunciation";
/** A bar step is one ability. */
export const LEGEND_BARS = "full: reliable · half: passed · empty: no pass yet · red: an open miss";
/** The rule for reliable, under the legend. */
export const LEGEND_RULE = "Reliable: passed again, on more than one day and in more than one kind of question, since the last miss. An ability already reliable when kinds of question started to count keeps it until its next miss.";
export const LEGEND_STALE = "pronunciation out of date";
export const STALE_MARK = "Pronunciation out of date";
export const TRACK_NAMES = { written: "Written", heard: "Heard" } as const;
/** The four state names on screen, by the ladder code's state. */
export const STATE_NAMES = { not_tested: "not tested", not_passed: "not passed yet", passed: "passed", reliable: "reliable" } as const;
/** One step of a tile's bar: the ability's name, then its state ("Recognise it reliable"). */
export const stepLabel = (ability: string, state: string) => `${ability} ${state}`;
/** "Written: Recognise it reliable, Recall it with a cue passed, …", and ", open miss" when the track has one. */
export const barLabel = (track: string, steps: readonly string[], openMiss: boolean) => `${track}: ${steps.join(", ")}${openMiss ? ", open miss" : ""}`;
export const OPEN_MISS_MARK = "Open miss on this track";
/** The tile tags. */
export const TAGS = { due: "due", overdue: "overdue", saidUnknown: "said don't know", expression: "expression" } as const;
/** The page says "words". */
export const wordCount = (n: number) => `${n} ${n === 1 ? "word" : "words"}`;
export const shownCount = (shown: number, total: number) => (shown === total ? wordCount(total) : `${shown} of ${wordCount(total)}`);
export const NO_WORDS = "No words yet. Words appear here once a lesson has been processed.";
export const NO_MATCH = "No words match.";
export const LOADING = "Loading words…";

/** The word panel. */
export const PANEL_LABEL = (form: string) => `Word page: ${form}`;
export const PREVIOUS_WORD = "Previous word";
export const NEXT_WORD = "Next word";
export const CLOSE_PANEL = "Close word page";
export const panelPosition = (index: number, total: number) => (index >= 0 ? `Word ${index + 1} of ${total}` : "Not in the current filter");
export const PANEL_KEYS = "arrow keys step · Esc closes";
export const PANEL_LOADING = "Loading…";
export const ALSO_WRITTEN = "also written";
/** The pronunciation table's columns. */
export const PRONUNCIATION_COLUMNS = ["Pronunciation", "Notation", "Meaning it goes with"] as const;
export const SECTIONS = {
  pronunciation: "Pronunciation", level: "Level", ladders: "Ladders", mistakes: "Mistakes and fixes", met: "Where you met it",
  schedule: "Review schedule", decided: "How the level was decided",
} as const;
export const LEVEL_NOTE = "the tutor's assessment";
/** A level the app moved into its range (an assessment by the code) is not the tutor's. */
export const MOVED_LEVEL_NOTE = "moved by the app into the range its ladders allow";
export const movedNote = (date: string) => `moved ${date} · a fresh assessment follows`;
export const LADDERS_NOTE = "counted from unaided answers";
export const NOT_ASSESSED_NOTE = "The tutor has not judged this word yet. The ladders below still count its answers.";
/** The ladders bound the level. */
export const assessedNote = (date: string) => `assessed ${date} · kept inside the range its ladders allow`;
export const ONE_DAY = "All of this is from one day. A word sticks after right answers on separate days.";
/** The ability names, by drill form. */
export const STEP_NAMES = {
  read_pick: "Recognise it", write_cued: "Recall it with a cue", write_free: "Recall it without a cue", own_sentence: "Use it in your own sentence",
  hear_pick: "Recognise it by ear", hear_type: "Write down what you heard",
} as const;
/** The marks. A step's state chip is one of STATE_NAMES; beside it "missed" while its miss is open, and
 * "next". "helped" marks an answer in Mistakes and Where you met it; on a step it is only a note. */
export const MARKS = { missed: "missed", helped: "helped", next: "next" } as const;
/** The date cell of a pass with no date of its own: the harder pass that implies it. */
export const byStep = (step: number) => `by step ${step}`;
/** An open miss on a passed ability, on one that was reliable, and on one with no pass. */
export const missedKept = (date: string) => `Missed on ${date}. Its passes stay.`;
export const reliableUntil = (date: string) => `Reliable until the miss on ${date}. Its passes stay. It must be earned again.`;
export const missedOn = (date: string) => `Missed on ${date}.`;
/** Under "still needs", when the ability has a miss. */
export const countingAgain = (date: string) => `Counting starts again from the miss on ${date}.`;
/** A helped answer under a step. */
export const helpedNote = (date: string) => `Helped answer ${date}, not counted.`;
export const NEXT_TEST = "Next test: ";
/** The code's own-sentence note, after every written form. */
export const OWN_SENTENCE_NOTE = ", in a new context or against a near-twin";
/** After the next test, when it is at an ability with an open miss. */
export const STAYS_HERE = ". It stays here until it is passed again.";
/** The heard ladder's top is reliable. */
export const HEARD_DONE_LINE = "Heard forms reliable.";
const NUMBER_WORDS = ["", "one", "two", "three"] as const;
/** What a passed ability still lacks to be reliable, in words, never as a count, from what counts
 * toward reliable so far (answers, study days, kinds of question). */
export function stillNeeds(counted: { answers: number; days: number; types: number }): string {
  const missing = { answers: RELIABLE_ANSWERS - counted.answers, days: RELIABLE_DAYS - counted.days, types: RELIABLE_TYPES - counted.types };
  const days = missing.days >= 2 ? "on two different days" : missing.days === 1 ? "on another day" : "";
  const types = missing.types >= 2 ? "in two kinds of question" : missing.types === 1 ? "in another kind of question" : "";
  if (missing.answers <= 0) return `Still needs a right answer ${[days, types].filter(Boolean).join(", ")}.`;
  const answers = missing.answers >= 3 ? `${NUMBER_WORDS[3]} right answers`
    : missing.answers === 1 ? "one more right answer" : `${NUMBER_WORDS[missing.answers]} more right answers`;
  return `Still needs ${[answers, days, types].filter(Boolean).join(", ")}.`;
}
export const HEARING_NEEDS_SPEECH = "Hearing tests need speech set up.";
export const unpromptedLine = (n: number) => `Used on your own ${n} ${n === 1 ? "time" : "times"}. Not a test, so it does not count as a pass.`;
export const NO_MISTAKES = "No mistakes on this word.";
export const MISTAKE_LABELS = { wrote: "You wrote", correct: "Correct", yours: "Your wording", natural: "Natural", fix: "Fix: " } as const;
export const OUTCOMES = { wrong: "wrong", partial: "partly right", right: "right", unnatural: "unnatural", rightUnnatural: "right, unnatural", fixed: "fixed since" } as const;
export const UNPROMPTED_PLACE = "used on your own";
export const CLAIMS = { dont_know: "You said you did not know this.", knows: "You said you know this.", asked_meaning: "You asked what this means." } as const;
export const DELETED_CHAT = "deleted chat";
export const UNTITLED_CHAT = "Untitled chat";
export const SHOWN_PER_SECTION = 5;
export const showAll = (n: number) => `Show all ${n}`;
export const SHOW_NEWEST = "Show newest five";
export const SCHEDULE = {
  next: "Next review", last: "Last review", lapses: "Times forgotten", none: "None yet.",
  saidUnknown: "Not scheduled. You said you don't know it, so it waits for a lesson.",
  notYet: "Not scheduled yet.",
  dueNow: "Due now.",
  laterToday: "Later today. It is not due yet, so it is not under Due.",
} as const;
export const overdueSince = (date: string) => `Overdue since ${date}.`;
export const dueOn = (date: string, days: number) => `${date} (in ${days} ${days === 1 ? "day" : "days"}).`;
export const DECIDED = {
  reason: "Reason:", weak: "Weak points:", noWeak: "none noted.", noAssessment: "No assessment yet.", scheduler: "Scheduler numbers",
} as const;
export const rawTitle = (n: number) => `Raw observations (${n})`;
export const SCHEDULER_FIELDS = { state: "state", stability: "stability", difficulty: "difficulty", reps: "reps", lapses: "lapses", due: "due" } as const;
export const SCHEDULER_STATES = ["new", "learning", "review", "relearning"] as const;
export const stabilityDays = (n: number) => `${n.toFixed(1)} days`;

/** The pronunciation button in the panel and the many-words button above the grid. */
export const PRONUNCIATION = {
  get: "Get pronunciation", getNote: "One small model call. It is paid.",
  update: "Update pronunciation", updateNote: "Replaces the rows above. One paid call.",
  again: "Wrong? Get it again", loading: "Getting pronunciation…", retry: "Try again",
  noModel: "Getting a pronunciation needs a model. Pin one as the extractor model (the Cheap model) in Settings → Agent.",
  multiple: "Play says the written form, and the speech engine picks which pronunciation it uses. Hear each one in context under “Where you met it”.",
  callFailed: "Could not get a pronunciation: the model did not answer.",
  malformed: "Could not get a pronunciation: the model's answer could not be read.",
  wordFailed: "Could not get a pronunciation for this word.",
  nothingSaved: "Nothing was saved.", nothingSavedKept: "Nothing was saved; the pronunciations above stay.",
} as const;
export const fetchedOn = (date: string) => `Fetched ${date}.`;
export const staleNote = (date: string) => `Out of date: the word's meaning grew after these were fetched on ${date}.`;
export const couldNot = (message: string) => `Could not get a pronunciation: ${message}`;
export const MANY = {
  go: "Get them", cancel: "Cancel", stop: "Stop", ok: "OK",
  stopping: "Stopping after this batch. A running call cannot be cancelled; this batch is saved.",
  skipped: "The batches not started were skipped; those words still need a pronunciation.",
} as const;
export const manyNeed = (n: number) => `${wordCount(n)} on screen ${n === 1 ? "has" : "have"} no pronunciation or an out-of-date one.`;
export const manyButton = (n: number) => `Get pronunciation for these ${wordCount(n)}`;
export const manyConfirm = (n: number, calls: number, languages: readonly string[], batch: number) =>
  `Get pronunciation for ${wordCount(n)}? They go in batches of up to ${batch}, one language per batch, one model call each (${calls} ${calls === 1 ? "call" : "calls"}${languages.length > 1 ? `: ${languages.join(", ")}` : ""}). Each call is paid. A call cannot be cancelled once it has started.`;
export const manyProgress = (done: number, total: number) => `Getting pronunciations: ${done} of ${total} done.`;
export const manyWhere = (language: string, index: number, of: number) => `${language}: batch ${index} of ${of}.`;
export const manyFailed = (n: number) => `${wordCount(n)} failed and ${n === 1 ? "has" : "have"} no new pronunciation.`;
export const manyRetry = (n: number) => `Try again for ${wordCount(n)}`;
export const manyStopped = (saved: number, total: number) => `Stopped. ${saved} of ${total} saved.`;
export const manyDone = (saved: number, total: number) => `Done. ${saved} of ${total} saved.`;

/** Sound on the page. */
export const playLabel = (text: string) => `Play ${text}`;
export const SET_UP_SPEECH = "Set up speech";
/** The word page's heading: the icon Play and its Slower beside the word, and Regenerate under the heading once played. */
export const pauseLabel = (text: string) => `Pause ${text}`;
export const resumeLabel = (text: string) => `Resume ${text}`;
export const SLOW_PLAY = "Slower";
export const SLOW_PLAY_TITLE = "0.75 times normal speed";
export const slowLabel = (text: string) => `Play ${text} at 0.75 times normal speed`;
export const REGENERATE_AUDIO = "Regenerate audio";

/** The status line and the "Process now" button. */
export const STATUS = {
  running: "Processing…", waiting: "Set the extractor and auditor models (the Cheap model) in Settings → Agent.", notRun: "Not run yet.",
  process: "Process now", processing: "Processing…",
} as const;
export const lastRun = (when: string) => `Last run finished ${when}.`;
export const PROCESSING_DETAILS = "Processing details";
export const LANGUAGE_COLUMNS = ["Language", "Chats", "Words", "Due now", "Skipped batches"] as const;
