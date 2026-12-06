/** SQLite schema for the language repository. Versioned by PRAGMA user_version. */
export const SCHEMA_VERSION = 1;

/** The form of the question an observation answers: a drill form, or the kind of a typed task. NULL for answers with
 * no form. */
const QUESTION_FORMS = ["read_pick", "hear_pick", "write_cued", "hear_type", "write_free", "own_sentence", "recall", "construction"] as const;

/** The type of question an answer was given to: a drill, a lesson question, a drill that plays a dialogue, a
 * dictogloss, a hinge reading question or a story turn. Checked in code, not in SQL, so a later type needs no table
 * rebuild. */
export const QUESTION_TYPES = ["drill", "lesson", "dialogue", "dictogloss", "hinge_reading", "story_relay"] as const;
export type QuestionType = typeof QUESTION_TYPES[number];

/** The quote saved with "asked the meaning" when the learner taps a word of a hinge reading text. The store does not
 * read such a tap as the learner saying they don't know the word. */
export const HINGE_TAP_QUOTE = "(tapped the word for its meaning)";

export const SCHEMA = `
CREATE TABLE symbol_item (
  id       INTEGER PRIMARY KEY,
  language TEXT NOT NULL,
  kind     TEXT NOT NULL CHECK (kind IN ('word','expression')),
  form     TEXT NOT NULL,
  form_key TEXT NOT NULL,
  meaning  TEXT NOT NULL,
  -- When the pronunciations were last fetched (null when never), and 1 once the meaning grew since.
  pronunciations_fetched_at TEXT,
  pronunciations_stale INTEGER NOT NULL DEFAULT 0 CHECK (pronunciations_stale IN (0, 1))
);
-- A word is its dictionary form plus its meaning: two words may share a form. Kind is a label.
CREATE INDEX symbol_item_form ON symbol_item (language, form_key);

CREATE TABLE observation (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id     INTEGER NOT NULL REFERENCES symbol_item(id),
  modality    TEXT CHECK (modality IN ('heard','read','spoke','wrote')),
  task        TEXT CHECK (task IN ('options','cued_recall','free_recall','unprompted')),
  help        TEXT CHECK (help IN ('none','hinted','after_correction','primed')),
  outcome     TEXT CHECK (outcome IN ('right','wrong','partial')),
  claim       TEXT CHECK (claim IN ('dont_know','asked_meaning','knows')),
  used_form   TEXT,
  usage       TEXT,
  quote       TEXT NOT NULL,
  fix         TEXT,
  chat_id     TEXT NOT NULL,
  message_id  TEXT NOT NULL,
  occurred_at TEXT NOT NULL,
  question_form TEXT CHECK (question_form IN (${QUESTION_FORMS.map(form => `'${form}'`).join(",")})),
  -- One of QUESTION_TYPES, checked in code; null for answers to no question.
  question_type TEXT,
  CHECK ( (claim IS NOT NULL AND modality IS NULL AND task IS NULL AND help IS NULL AND outcome IS NULL)
       OR (claim IS NULL AND modality IS NOT NULL AND task IS NOT NULL AND help IS NOT NULL AND outcome IS NOT NULL AND used_form IS NOT NULL) ),
  CHECK (fix IS NULL OR outcome IN ('wrong','partial'))
);
CREATE INDEX observation_item ON observation (item_id, id);
-- One observation per attempt (at most one per item per learner message).
CREATE UNIQUE INDEX observation_attempt ON observation (item_id, message_id);

-- Spellings the learner wrote in right answers. A spelling may point at
-- several items; it supplies candidates and never decides a link.
CREATE TABLE item_alias (
  language       TEXT NOT NULL,
  alias_key      TEXT NOT NULL,
  item_id        INTEGER NOT NULL REFERENCES symbol_item(id),
  alias          TEXT NOT NULL,
  observation_id INTEGER NOT NULL REFERENCES observation(id),
  PRIMARY KEY (language, alias_key, item_id)
) WITHOUT ROWID;
CREATE INDEX item_alias_item ON item_alias (item_id);

CREATE TABLE assessment (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id             INTEGER NOT NULL REFERENCES symbol_item(id),
  level               TEXT NOT NULL CHECK (level IN ('unknown','claimed','recognizes','understands','produces_with_help','produces')),
  reason              TEXT NOT NULL,
  weak_points         TEXT,
  trigger             TEXT NOT NULL CHECK (trigger IN ('threshold','contradiction')),
  model               TEXT NOT NULL,
  last_observation_id INTEGER NOT NULL,
  created_at          TEXT NOT NULL
);
CREATE INDEX assessment_item ON assessment (item_id, id);

CREATE TABLE assessment_citation (
  assessment_id  INTEGER NOT NULL REFERENCES assessment(id),
  observation_id INTEGER NOT NULL REFERENCES observation(id),
  PRIMARY KEY (assessment_id, observation_id)
);

-- Failed tries at assessing an item while last_observation_id was its newest observation.
-- A saved assessment deletes the row; a newer observation makes it stale.
CREATE TABLE assessment_failure (
  item_id             INTEGER PRIMARY KEY REFERENCES symbol_item(id),
  last_observation_id INTEGER NOT NULL REFERENCES observation(id),
  attempts            INTEGER NOT NULL
);

CREATE VIEW current_assessment AS
  SELECT a.* FROM assessment a
  WHERE a.id = (SELECT MAX(id) FROM assessment WHERE item_id = a.item_id);

-- One review schedule per item (FSRS fields from scheduler.ts; times are ISO 8601 UTC).
CREATE TABLE item_schedule (
  item_id        INTEGER PRIMARY KEY REFERENCES symbol_item(id),
  due            TEXT NOT NULL,
  due_day        TEXT,
  stability      REAL NOT NULL,
  difficulty     REAL NOT NULL,
  elapsed_days   INTEGER NOT NULL,
  scheduled_days INTEGER NOT NULL,
  reps           INTEGER NOT NULL,
  lapses         INTEGER NOT NULL,
  learning_steps INTEGER NOT NULL,
  state          INTEGER NOT NULL CHECK (state BETWEEN 0 AND 3),
  last_review    TEXT
);
CREATE INDEX item_schedule_due ON item_schedule (due);

CREATE TABLE plugin_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);

-- The host delivers batches at least once (record kinds). One row per batchId the plugin has seen.
-- outcome is NULL while the batch keeps failing; 'saved' or 'skipped' once it is done.
CREATE TABLE processed_batch (
  batch_id TEXT PRIMARY KEY,
  chat_id  TEXT NOT NULL,
  outcome  TEXT CHECK (outcome IN ('saved','skipped'))
);
CREATE INDEX processed_batch_chat ON processed_batch (chat_id);

-- The strikes of a failing batch, by the batch's first message, so a batch that grows (a new batchId) keeps its
-- count. failures counts the extractor's rejected answers; crashes counts the worker crashes in a row.
CREATE TABLE batch_strike (
  chat_id          TEXT NOT NULL,
  first_message_id TEXT NOT NULL,
  failures         INTEGER NOT NULL DEFAULT 0,
  crashes          INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (chat_id, first_message_id)
);

-- A word's pronunciations, one row per way of saying it with the meaning it goes with.
CREATE TABLE item_pronunciation (
  item_id       INTEGER NOT NULL REFERENCES symbol_item(id),
  position      INTEGER NOT NULL,
  pronunciation TEXT NOT NULL,
  notation      TEXT NOT NULL,
  meaning       TEXT NOT NULL,
  PRIMARY KEY (item_id, position)
) WITHOUT ROWID;

-- The messages whose answers are saved, per chat.
CREATE TABLE processed_message (
  chat_id    TEXT NOT NULL,
  message_id TEXT NOT NULL,
  PRIMARY KEY (chat_id, message_id)
) WITHOUT ROWID;

-- The words marked for a fresh assessment.
CREATE TABLE assessment_review (
  item_id INTEGER PRIMARY KEY REFERENCES symbol_item(id)
);
`;
