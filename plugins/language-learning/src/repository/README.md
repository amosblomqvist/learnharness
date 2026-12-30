# Language repository

The language repository records the words and fixed phrases a learner shows in language sessions. Agents can then look up what the learner knows. Each item gets a review date. The practice agent tests the items that are due, and any words the learner brings, with four kinds of question.

## Language sessions

Pick your languages with the **Language Learning** button in the sidebar (shown while none is listed) or in the plugin's settings. Type a language's name or code in the search box, then pick it from the list with the mouse, or with the arrow keys and Enter. Picked languages show as chips; remove one with its × button, or with Backspace in the empty search box. The search covers every language the app's runtime can name. When speech is set up, each chip says whether the chosen voice model can speak the language. The setting is saved as a list of base codes, for example `es, zh`. The list is empty at first. If the plugin already holds items, it starts with their languages.

Each listed language gets two kinds:

- **<Language> lesson**, for example "Spanish lesson": a prober, then a teacher, like a Teach session.
- **<Language> practice**, for example "Spanish practice": the practice agent, like a Practice session.

Each kind uses the plugin's language prompts, plus its short notes about its tools. Each prompt is built from the plugin's pieces in `src/prompts/` (one markdown file per piece, `{language}` filled with the language's name) and some of the app's own pieces, in a fixed order per agent (`src/prompts/compose.ts`). The app's pieces follow the learner's prompt overrides; the plugin's pieces do not. The teacher plans with the app's own planning piece (`teacher/10-planning.md`). To change one, replace its file and its hash in `tests/prompts.test.ts`. They have the app's tools, except the two that read the knowledge map (`list_sessions` and `list_propositions`). Practice also has no `problem` tool: it poses its questions with `drill`, `story_relay`, `hinge_reading` and `dictogloss` (see below).

In the sidebar, all language kinds sit in one **Languages** group, with one row per language and the language code as its badge, for example "ZH". Start a session from the row's **Lesson** or **Practice** button. A session keeps its language for its whole life. Other sessions are never read.

If you take a language off the list, its sessions open read-only and its items stay. Add it back and they work again.

- **Language profiles**: `sessions/language-profiles.ts` holds one entry per supported language and the facts of each script. See `docs/language-support.md` in the repository.
- **Support marks**: each chip, and each language in the search list, says "Supported" for a language with a profile and "Not tested" for any other. Nothing is blocked.
- **Regions**: a language whose profile lists regions (Portuguese, Spanish, Mandarin) has a Region select on its chip. The choice is saved as `regions` in the repository settings, for example `{"pt": "BR"}`, and the tutor's prompt for that language ends with the region line. The kind ids stay as they are.
- **Word lists**: in a language written without spaces, a dictogloss passage and a story's lines carry their words, and words are found as whole words there. The learner's own text is searched by characters.
- **Voices**: Text-to-speech settings can hold a voice per language. A language with no voice of its own is spoken by the listening voice.

## What it records

- **Items**: a word in its dictionary form or a fixed phrase, with a short meaning. A phrase with a gap is written as its fixed words joined by "…", for example "一…就" or "not only…but also". A word is one dictionary form with one meaning. Unrelated meanings are two words: ذهب "went" and ذهب "gold", banco "bench" and banco "bank". Shades of one idea are one word: el café "coffee" and "café". A meaning can grow when the learner meets a new shade of it, but it is never replaced.
- **Observations**: one thing the learner did with an item, quoted from the chat. Either evidence (how they used it: task, help, outcome, and the fix if wrong) or a self-report ("I don't know this", "what does it mean?", "I know this"). An observation can carry a short `usage` note: the pattern the item was used in, such as "por for cause". An answer to a practice question or a typed task also saves its question form: the drill form, or the typed task's kind (`recall` or `construction`). A dictogloss saves `hear_type`, a hinge reading answer `read_pick`, and a story turn the form its word was tested at. It also saves the kind of question: `drill`, `dialogue` (a drill that plays a dialogue), `dictogloss`, `hinge_reading`, `story_relay`, or `lesson` for the plugin's lesson questions. The code sets the task from that form, so the extractor does not judge it. On a `recall` task the extractor judges only the modality: wrote when the learner typed the language being learned, read when they typed what something means. On a `hear_type` drill it does the same: wrote when the learner typed the language being learned, heard when they typed what something means. A `hear_type` answer saved as wrote still does not count as a typed answer toward the level "produces".
- **Spellings**: a right written or spoken answer adds a spelling only when the background check marks it as the same word form written another way ("schoen" for "schön", ねこ for 猫). Another form ("ging" for "gehen"), another word, a romanised answer, a form that mixes scripts, holds a space the word lacks, or starts or ends with punctuation other than an apostrophe never does.
- **Assessments**: a level for the item (unknown, claimed, recognizes, understands, produces with help, produces), a reason, weak points, and the observations it is based on. Assessments are never overwritten. Each new one is added on top.

A grammar pattern is not an item. It is recorded as a `usage` note on the fixed word it depends on, for example "把 + object + verb + result" on "把". A pattern with no fixed word, such as word order or a verb ending, is not recorded.

A word the learner used on their own, without being asked, is recorded with task `unprompted`. It never counts as a pass or a miss on the drill ladder, and on its own it never raises the level above "understands". A right one does not move the word's review date. A word the learner wrote in an answer to a drill or another question the plugin labels, when the question did not name it, is saved the same way.

The lesson summary card is the tutor's account of the lesson. It is never evidence, and the extractor never reads it.

Only the learner's own words count as evidence. Teacher messages, problem statements, the tutor's verdict on a problem, the app's check of a quiz answer, and a plugin's automatic check of a submission are read for context only.

An answer to a question counts as the learner's words: the text they typed, the options they picked and their thinking. A picked option was written by the tutor, though, so a score quoting nothing but the pick counts only for the words the question names in its target, and for none when it names none. A press of "I don't know" is recorded as a line that reads (pressed "I don't know"), so it counts too. What quotes nothing but the press is saved only for the words the question lists in its target: for none when the list is empty. The press is the "I don't know" row of a quiz, a pick drill and each hinge reading question; in a typed drill, a story turn and a dictogloss, typing it is the press. Typed lesson tasks, correction scenes and typed listening and dialogue answers saved when those had a button can hold one too; now the learner's typed words are read like any other answer there. On a practice question that tests one word, the press is saved as "does not know" for that word. On one that tests several, nothing is saved. Either way each of its words owes a retest. The notes a learner types in "Your thinking" during a dictogloss are never their answer: the extractor reads them as context only. The confidence the learner set on a picked answer goes to the extractor beside the app's check, for the quiz and for the option questions of listening and dialogue questions. A drill or Listening answer given after the audio failed counts as nothing, its thinking included, because nothing was heard.

Each attempt gives one observation: one for each learner message in which an item is tested or used. One message never gives two observations of the same item. The plugin rejects duplicates, but it can't notice an attempt the extractor model missed.

## How items are linked

A word is its dictionary form plus its meaning. The plugin compares dictionary forms in code: case, full-width and half-width characters, spaces, curly apostrophes and the gap marker, and it drops the marks that are optional reading aids (see Matching text below). Accents stay. Code never compares meanings. Two saved words can have the same dictionary form.

Before the extractor model reads a batch, the plugin lists the saved items found in it, with their ids:

- items that a question or problem in the batch declared it tests (see `target` below);
- in a practice session, the items `due_items` handed out in that session;
- outside practice sessions, items whose form or remembered spelling appears in the batch, at most 50.

The extractor answers with an id when the learner's word is one of these. For any other word it gives the dictionary form and a meaning. When no saved word has that dictionary form or looks like it, the plugin saves a new word with no model call. When one does, the resolver model decides by meaning: the id of a saved word, or a new word.

A new form with the same dictionary form as a saved word, or one that looks like a saved item, goes to the resolver model before it is created: the same form without accents, a phrase that shares its fixed words with a saved phrase, or a spelling the learner already used for another item. The resolver says whether it is one of those items or a new one. A saved item that holds the new form as a whole word ("l'eau" for "eau") is also offered, as a shared word. The resolver is also shown the words the batch's questions declared and the saved words the extractor was given, so a plural can go on its saved word. It runs only when a saved word has the new form's dictionary form or looks like it: a form with neither is saved with no model call.

**Matching text**: text is matched by its exact letters, after dropping marks that are optional reading aids: Arabic and Hebrew vowel points and tatweel, a stress mark on a Cyrillic letter, and invisible format characters. Accents, umlauts, ё, й, dakuten, Turkish letters, hamza and Devanagari vowel signs count as letters. Look-alike suggestions to the background check and the Words search still ignore all marks.

In a question, a form that fits more than one saved word is refused with their ids, and the tutor sends it again with an id. In any question, in a lesson or a practice session, a second word with the letters of a saved one needs "new": true, with its meaning; a word in a hinge text can carry it too. A form with a meaning whose letters are saved, without "new", is refused with the list. The word is saved when the turn that posed the question ends. "new" is refused when no saved word has those letters. The assessment never splits a word: it only adds shades to a meaning.

A question already asked stays on the word it used or brought, so a third such word saved later, from the same chat or another, does not take it over. Where one question used two words with the same letters, a form without "new" in it stands for neither. One case is not covered. A question names a word by a spelling learned only in one session, you remove that session's traces before the background check has read the question, and something else in the question still points to the same word. The answer can then be recorded as a pass on a new word with that spelling. Closing this would mean saving the spelling each question used, and the plugin does not.

Limit: a tutor that marks the same word "new" again in a later turn saves it a second time.

A wrong link can't be undone in this version.

## When it runs

The app decides when to read a session, in batches of about 2,000 tokens. It counts tokens its own way, so Chinese, Japanese and Korean text counts as fewer tokens than it is. After a turn ends, the app reads the new messages once there are enough of them. The plugin also asks the app to read the rest of a session:

- once the session has been quiet for 10 minutes, so the end of a session gets recorded too. The quiet period is `quietMinutes` in `repository/settings.json`;
- when the app starts, for every language session that has been quiet that long;
- in a practice session, right after each problem is closed or dismissed, so each result is recorded at once;
- in a lesson, right after the turn that showed the lesson summary card;
- when you press **Process now** in the repository view on Home. It reads each language session until nothing is left, then runs the due assessments. If extraction is switched off, or a session is busy, the view says so.

The plugin settings page also has the app's **Extraction into Language repository** switch. When it is off, nothing is read.

The app can end a batch on a learner message that has no reply yet. That message then waits for the next batch, so the reply is read together with the answer.

Answers to a practice question are read only once the question is closed or dismissed, together with the tutor's verdict or the dismissal. A dismissed question's answers count like any other's. Answers to a question that is never closed or dismissed are not recorded.

It uses two model roles, which both run on the **Cheap** model in **Settings → Agent**:

- the **extractor** model reads chat batches and lists items and observations;
- the **auditor** model writes assessments.

The resolver, which decides whether a new word is a saved one, runs on the **Strong** model in **Settings → Agent**. When no strong model is set, it runs on the auditor model.

If either slot is unset, nothing runs and nothing is counted as a failure.

A batch fails when the model gives no answer the plugin can accept. The app tries it again later. After 3 failures it is skipped and counted in the view. The count is kept by the batch's first message, so a batch that grows keeps its count. A provider outage, a timeout, a cancelled call or a local fault, such as an unreadable chat, is not a failure: the batch waits for the next try. A batch the app sends again after it was saved adds nothing. A session whose language is off the list is paused: its batches wait, and nothing is counted.

An assessment that fails the same way is tried again after the next batch, or on **Process now**. After 3 failures the item waits until it gets a new observation. Its observations stay stored.

## Assessment weights

Each observation gets a weight: task × help × outcome. A self-report has its own weight.

| Task | Weight | Help | Multiplier | Outcome | Multiplier |
| --- | --- | --- | --- | --- | --- |
| options | 1 | none | 1 | right | 1 |
| cued recall | 2 | hinted | 0.5 | partly right | 1.5 |
| free recall | 3 | after correction | 0.5 | wrong | 2 |
| unprompted | 3 | primed | 0.5 | | |

Self-reports: "I don't know it" 4, asked what it means 4, "I know it" 1.

An item is reassessed when the weight of its new observations reaches 6. It is reassessed straight away when new evidence contradicts its level: a mistake on an item at "understands" or above, or an unaided correct free recall or unprompted use on an item at "unknown" or "claimed".

The ladders set a lowest and a highest level for each word, and the auditor picks inside that range. The level is at least "recognizes" when any ability is passed, at least "understands" when recalling it with a cue (or harder) or writing down what was heard is passed, and at least "produces" when recalling it with a cue is reliable. It is at most "claimed" when the learner only said they know it, "unknown" with no answer at all, "understands" when the learner was never asked to recall it, and "produces with help" when they were asked and never passed. The auditor sees the ability states and the range. A level outside the range is moved to the nearest end when it is saved.

**Share of reviews you aim to remember** (`retention`, 80–97%) is a slider on the plugin's settings page. The other weights and limits have no controls. All are read from `repository/settings.json`, and **Reset to defaults** on the plugin's settings page restores them. Changes apply only to evidence that hasn't been assessed yet.

## Review schedule

Each item has its own review date. The plugin uses the FSRS scheduler from the Flashcards plugin, with the same defaults: 90% target retention, short steps of 1 and 10 minutes for new items, 10 minutes after a lapse, and a study day that starts at 4 a.m. You can change the target retention in the plugin's settings.

Only answers given without help move the date:

| What the learner did | Rating |
| --- | --- |
| Right, no help, when asked | Good |
| Used it right on their own, not asked | no rating |
| Partly right, no help | Hard |
| Wrong, no help | Again |
| Said they don't know it, or asked what it means | Again |
| Said they know it | no rating |
| Any answer after a hint, a correction or being shown the item | no rating |
| Any answer after the first one to the same question inside an open practice question | no rating |

Inside an open practice question, only the first answer to each question counts as unaided. In a hinge reading each question about a word has its own first answer. The code saves every later answer to the same question as helped, whatever the extractor says. Helped answers are still saved and still count toward the item's level. Each rating uses the time of the learner's message. A rating no newer than the item's last review is skipped, so of two answers at exactly the same millisecond at most one is rated. An item whose first observations give no rating is due at the start of the next study day.

## The repository view

Pick **Language repository** in Home's top bar. The page is a grid of words. A fixed phrase is a word with an "expression" tag.

- Next to the record switcher, the top bar has the app's language menu (it opens on the language of the most recent language session; **All languages** groups the words under a heading per language), a search box, the app's sort menu (**Last seen**, **Due date**, **Level**, **A to Z**) and a **Show pronunciation** switch, off by default. When the bar is too narrow for all four, open **Word controls** to reach them.
- The page body has the filter pills and the app's **Level** menu, each with its count: **Due** (due right now, by the practice tutor's rule), **Reads, not yet heard** (a written ability passed and no heard ability passed), **Missed, not fixed** (an open miss on either ladder), **Level** (with **Not assessed yet** for words never assessed) and **Pronunciation to get** (none fetched, or out of date). Filters combine. Each count follows the other filters. **Clear** clears them and the search.
- **Process now** sits beside the word count. The page shows a processing notice when work is running, when model setup or other action is needed, or when something failed.

Search runs in the page. It looks at the word, its meaning, its other spellings and any fetched pronunciation. Tone and accent marks, case and spaces are ignored, so "maidan" finds 买单 through mǎidān. Case is compared by the word's language, so "IŞIK" finds "ışık".

Each tile shows the word, its meaning, its tags (**due**, **overdue**, **expression**, **said don't know**), a Written bar of four steps and a Heard bar of two. Each step of a bar is one ability: full when it is reliable, half when it is passed, empty when it has no pass yet. A red mark on a bar means an open miss on that ladder. A small mark means the pronunciation is out of date. Tiles never show the level. A tile has a Play button when speech can speak the language; Play speaks the written form and does not open the word.

The bars count unaided answers. A reliable ability has three qualifying right answers on at least two study days and in at least two kinds of question since the last miss. An ability already reliable when question kinds started counting stays reliable until its next miss.

Click a tile to open the word in a side panel on the right, below the top bar and above the empty composer. A tall composer can cover the bottom of the panel. The grid stays; in a narrow record the panel overlays part of it. The panel uses the app's overlay scrollbar, which takes no space. The panel shows the word, any fetched pronunciations beneath it when **Show pronunciation** is on, the meaning, and the transcript's audio player. The sections are **Pronunciation** (only when there are rows), **Level**, **Ladders**, **Mistakes and fixes**, **Where you met it**, **Review schedule**, and **How the level was decided**. They're collapsible, open at first except **How the level was decided**, and remember which are open while the Words page is mounted. Each ladder gives the state and any miss date, what a passed ability still needs, and the next test. Each quote links to its session by title and date. Lists show the newest five, with **Show all**. Only quotes from answers saved as right, and not unnatural, have Play. Esc or the close button closes the panel. Left and Right step through the tiles and reset the panel scroll. Up, Down, Page Up, Page Down, Home and End scroll the word details even when the panel's navigation buttons have focus. Opening a word looks up saved audio to draw its waveform but never generates it; **Play** can ask for audio on a miss. Without speech the panel shows a **Set up speech** link where the player would be.

The Words page shares the plugin's playback slot. Tiles and the panel share outstanding requests for the same provider, model, voice, base language and spoken text. A language uses its own voice when set, otherwise the listening voice. Opening another record stops the old panel player, even when the new record can share its request. The new player waits for Play. Word players keep their audio when settings unrelated to their speech change; if the identity changes, the page stops the old audio and looks for a saved clip without generating one. If speech becomes unavailable, Play is removed, but a request already running can finish. The page checks current speech settings again after reconnecting. Tiles are rebuilt when word data reloads, including after a reconnect, but the panel keeps its player if the record and speech identity are unchanged. During Regenerate, a tile can stop audio already playing, but can't start or queue playback. Press Play again when the new take is ready.

**Pronunciations.** A pronunciation is how a word is said, in a notation the learner can read: pinyin, vowel marks, a stress mark, or IPA where the language has no usual notation. When there are no rows, **Get pronunciation** appears inline in the word panel. It asks the Cheap model for one row per meaning that is said differently. Existing rows appear in the collapsible **Pronunciation** section. **Regenerate pronunciation** replaces them. When a word's meaning grows later, the old rows stay, marked out of date, and the button reads **Update pronunciation**. A failed request keeps the old rows. If automatic generation is already fetching the word, the panel waits for that call instead of paying again.

**Generate pronunciations automatically** is off by default. When on, processing a lesson also fills in pronunciations for words with none, including older words in any listed language. Words first saved in practice wait for the next processed lesson. The Cheap model gets one paid call at a time, for up to 50 words of one language. The first pass may take a while, and the next lesson waits until this one finishes. Turning the setting off, removing the current call's language, pressing **Stop**, or turning Extraction off cancels the running call and stops the rest of the sweep. Rows already saved stay. If generation fails, the lesson is still saved and the next processed lesson tries again. If the model gives no usable pronunciation for a word three times, automatic generation skips it until the plugin restarts. You can still ask from the word panel.

Quiz, pick drill and hinge reading cards use the app's option rows. In single-select lists with at most 26 options,
letters follow the shuffled order and the tutor receives the map to its original options. The dashed **I don't know**
row is last and has no letter. Choosing it clears any pick; choosing an option clears it. Older answers without a
saved map stay unlettered, and the extractor does not read display letters. In a quiz, Up/Down moves between options,
Left/Right adjusts Confidence, and Tab leaves the options without stopping on the slider. The answered quiz uses the
app's **Why** section; a skipped quiz or pick drill shows the options with no selection and the app's muted skip line.

Typed answers have no **I don't know** button, in lessons or in practice. A learner who doesn't know guesses, or types
that they don't know. In practice, typed drills, story turns and dictogloss send and save "I don't know" ("don't know"
and "idk" count too), typed as the whole answer, like a press of the dashed row. When those words are the solution, or
the word being tested is "know", they are an ordinary answer.
When the solution holds "know" and a tested word is named only by its id, the card looks the word up first: until it
knows, **Submit** waits for those words only, and a failed look-up is shown and tried again.
In a lesson the tutor gets the words as typed. Lesson answers saved when typed tasks had the button still show the muted
skip line, and a draft from then comes back as the words in the box.
**Give me a start** and **Skip and show text** are in their cards. Answered typed tasks, typed drills and story turns
show the learner's reply in the app's **Your answer** block, or the muted skip line. A scene keeps its reply bubble and
a dictogloss its rebuild, under **Your version**.

## Agent tools

In language sessions, the prober, teacher and practice agents get these tools:

- `lookup_items`: what the learner has shown about given forms, across all chats in the same language. The agent passes every form it needs in one call; there is no cap. Each item comes with its id. A form can also match a spelling the learner got right; that item then says which form found it (`matched_spelling`). A form with no record may come back with shares_a_word.

In a practice session of a language, the practice agent also gets this tool, and in a lesson the prober gets it too:

- `due_items`: the items due for review in the session's language, most overdue first (10 by default, at most 50). Each item comes with its id and the drill form to test it with next, on two tracks. The written track, from hardest to easiest: use it in a sentence of the learner's own (`own_sentence`), write it from a plain prompt (`write_free`), write it from a cue (`write_cued`), and read it and pick its meaning (`read_pick`). The heard track: hear a sentence and type what you heard or what it means (`hear_type`), and hear it and pick its meaning (`hear_pick`). Each form is an ability. An answer with a saved question form is placed by that form: a typed `recall` task counts as `write_cued`, and a `construction` task as `write_free`. A `recall` task answered with what something means, rather than in the language being learned, is saved as read and counts as `read_pick` at most. A listening question counts as `hear_pick` when the learner picks and `hear_type` when they type; a dialogue counts the same way when all its questions are of one kind. An answer with no saved form (to a question the plugin did not label) is placed by its way (reading, hearing or writing) and kind of task; there `write_free` and `own_sentence` look the same, so it counts as `own_sentence`. An ability is passed after one right answer given without help, there or at a harder ability of its track. A miss never removes a pass. An ability is reliable after three right answers without help, on at least two study days and in at least two kinds of question, since the last miss at that ability. An ability that was reliable when the second rule was added stays reliable until its next miss there. A right answer at a harder ability counts for the easier ones. Only answers whose form the code set count toward reliable, and only answers given since this rule was added. A miss ends "reliable" for its own ability only. Helped answers never pass and never count. Each item comes with `abilities`: each ability's state (not tested, not passed yet, passed, reliable) and the question types of its counted answers. The states never make an item due. `next_test` is the written form one step above the hardest written ability passed. With none passed, or only `read_pick`, it is `write_cued`. After a miss it stays at the missed ability until it is passed again. Once `own_sentence` is passed, `next_test` suggests using the item in a sentence of the learner's own in a new context, or testing it against a near-twin: a word or phrase the learner could confuse it with. The agent picks one, and the twin. `next_heard` follows the same rule on the heard track: `hear_type` with no heard pass or only `hear_pick`. It stays at `hear_type` until every heard ability is reliable; then it reads "heard forms reliable". An item has `next_heard` and its heard abilities only while speech is set up and its voice model speaks the session's language. An item the learner only said they do not know ("I don't know" or "what does it mean?"), with nothing tested yet, is left out until it is tested. If nothing is due, the tool says so. It lists the items due soonest only when the learner asks to practise anyway. In a practice session it also reports the session so far: the items done, the items that still owe a retest, and the items handed out that no question has tested yet. An item is done when its first answer in a practice question was right without help. It owes a retest when that answer was wrong, partial, helped or "I don't know", or has not been read yet, until a later question gets a first answer right without help. The tutor's closing outcome does not decide it. A question the learner dismissed without answering it, a dictogloss whose text they chose to see, and a hinge question left unanswered are no misses: their items stay due and owe no retest. Answers given before a dismissal count like any others. A word a question names by its saved form counts as that saved item. A short note tells the prober to use the tool only to see what the learner is weak on.

In a practice session of a language, the practice agent poses every drill with the `drill` tool. The host's `problem` tool is switched off there; `conclude_question` ends each practice question. A drill tests one to three items, listed in its `payload.target` and checked like `target` below. It has one of the six forms above. The two pick forms show options; the others take typed text. The two hear forms play the spoken text with one voice, or a short dialogue with two or three voices when dialogue voices are set up. They are refused while speech isn't set up. One voice speaks at most 200 characters, and a dialogue at most 2,000. A drill that plays a dialogue is saved as a dialogue. The learner can answer any drill with "I don't know". The spoken text stays hidden until the drill ends: the agent must quote it in the drill's solution, which the app shows at the end. When the chat is extracted, the drill's items are recorded with the reading, hearing or writing and the kind of task its form tests.

A word the learner brings is put in a question's `payload.target` with its form and a short meaning. When the turn that posed the question ends, the plugin saves the word with that meaning, unless a saved item already has that form, an accent variant of it or that spelling. The word is due only after its first rated answer. A pattern the learner brings is tested on its closest fixed word; patterns have no record of their own.

In a story relay (`story_relay`) the tutor and the learner write one short story, one sentence each. Each turn is its own problem and carries the story so far. The learner's sentence must carry one word, shown as the word itself when its next test is `own_sentence` and as its meaning when it is `write_cued`; other words stay out of stories. "Give me a start" puts the first words of a sentence in the box and makes the turn helped. The tutor judges the sentence; a right word in a sentence that does not follow the story is still right. The story marks each line with who wrote it: the learner's own sentences are theirs, and the tutor's fixes and the sentences it writes after "I don't know" are the tutor's; the code checks it. On the next card a missed sentence shows struck through before the fix, and the tested word is in bold in the learner's sentences. Each turn ends with `conclude_question`, and the learner presses "Next problem" for the next one. In the transcript, the result is the badge in the card's top row. The cue and the learner's sentence come first, then the word with its meaning once the background check has saved the result, and **The story so far**, collapsed, at the bottom.

In a hinge reading (`hinge_reading`) the learner reads a short text that stays on screen and answers three to five questions below it, one at a time. Each question is about a word whose `read_pick` is not reliable, and its answer turns on that word. The code checks that the word appears once in the text, in its sentence, that a word a wrong option stands for is not in the text, and that no option repeats two or more words of the text in a row. The pick is checked against the committed answer, and that check is what is saved, with the help the code sees, whatever the extractor says. When the check itself failed, the card says "Not checked" and no score is saved. The card shows the result as soon as the answer is accepted, and lights the question's word in the text. In the transcript, the result is the badge in the card's top row. The question, its options and the word's sentence come first, and **The text**, collapsed, is at the bottom. The expanded text can show pronunciation but not look up meanings or record taps. In the composer, tapping a word shows its meaning: the repository's for a saved word, the tutor's for any other. A tap on the word a question is about makes that question's answer helped. A tap on a word no question is about saves "asked the meaning" on it. Each question takes one answer. A text closed before every question is answered changes nothing for the questions left. Reloading the page keeps the look-ups. Restarting the app keeps those already sent with an answer and loses the rest.

In a dictogloss (`dictogloss`) the learner hears a short passage twice, with no text, and writes it down from memory. The tutor names the words it judges; the other words are never judged. A passage speaks at most 2,000 characters. The plugin counts the two listens, so reloading the page gives no extra listen. A listen is counted before it plays and opens the rebuild only once it has started. One that never starts, or breaks off with an audio error, is given back; one cut off any other way, such as by a reload or other audio, stays used. Every open card follows the count. While a listen is still starting, another window opens no rebuild and waits to see whether it comes back; one not reported as started within half a minute is given back, and a card gives up on audio that has not started 20 seconds after it asked. No listen is given once the text is on screen. The app keeps the count and the shown text only while it runs: a restart before the rebuild is submitted starts both again. The learner can take notes in "Your thinking" while it plays; the notes are never judged. Each judged word is saved as `hear_type`. A judged word left out of the rebuild is saved as a miss by the code. In a script written with spaces, the check trusts the form the background check quoted from the rebuild. A right answer then stands when that form is in the rebuild as whole words, even if it is another word. In a script written without spaces, the check does not trust that form. There, a judged word that is in the rebuild in no form the check knows is never saved as right. A word the rebuild holds in pinyin or other Latin letters counts for hearing and teaches no spelling. A word written another way saves nothing and owes a retest. "Skip and show text" ends the passage: nothing is saved and nothing is owed. The audio is prepared when the card opens. The wave shows progress but cannot change the playback position. Play also pauses and resumes the same listen. In the transcript, the rebuild comes first, then the full passage, with "Checking…" in the card's top row and no replay. When the check is saved, "Checking…" goes, the judged words are coloured in both texts, and each word's result is listed below under **Words tested**. The conclusion doesn't repeat the passage once it was answered. A word with no saved result in a checked rebuild is shown as said another way. A judged word may stand in another form; the tutor names it in appears_as, and the app checks that this form is in the passage.

The three cards show results as the same badges: Correct, Correct with help, Incorrect, Said another way, Didn't know. A card that waits for the background check asks the backend again when its page opens, when a turn of its chat ends, and when the plugin says a batch was saved. It says "Checking…" for as long as the question is open. It says "Not checked" for an answer whose batch was skipped after three failures.

In language sessions, the app's own question tools (`quiz` and `explain` for the teacher, `probe` and `recall` for the prober) are off: every graded lesson question is one of the plugin's, and names what it tests in `payload.target`. The agent lists those items, each by id or by dictionary form, or `[]`. The plugin checks the list when the question is posed. An id that is not a saved item of the session's language, or a form with a placeholder such as "把 + O + V", sends the call back to the agent to fix. The field is saved in the chat with the question.

In a lesson, the prober and the teacher also get the typed task: `typed_probe` for the prober and `typed_question` for the teacher. The learner answers it by typing. Its `payload.kind` is `recall` (bring up a word or a part from a cue: type what a sentence means, fill a gap) or `construction` (build a new sentence). The agent commits `correctAnswer`, an optional `alsoAccepted` list and an `explanation` before posing, and lists the tested items in `payload.target`, one to three. The card shows the task and a text box. After answering it shows the learner's reply and one collapsible **Answer** section in the footer, with **Also accepted** (only when given) and **Why** inside. The section follows the app's Why setting and shortcut. The correction scene displays its committed reply the same way, keeping the player above the scene's bubbles. It marks nothing right or wrong: the tutor grades the answer in its next message. Practice has no typed task.

The teacher of a lesson also gets `lesson_summary`. It shows the lesson summary card once, at the end of the lesson. The card is titled **Lesson summary** and has three sections: **New words** (form, reading and meaning; the first 8, then a **Show all N** line), **Patterns** (each with one example) and **You can now**. While speech can speak the session's language, each word's row and each example's line has a small **Play** and **Slower** button. The tool is refused while a step of the plan was never reached, unless `endedEarly` is true, and a lesson has only one card.

No agent has a `known_items` tool or a word checklist.

Other sessions get no tools and no notes, and their question tools stay as the host builds them.

## Privacy

The repository is saved on your device, in the plugin's data folder (`core-plugin-data/language-learning/` in the app's data folder):

- `repository/` holds the records, as plain files:
  - `words.jsonl`: each word or expression with its meaning, what was added to the meaning later, and which questions of which sessions used it.
  - `observations.jsonl`: what the learner showed about a word, with the quoted answer and the session and message it came from.
  - `assessments.jsonl`: each level judgment, with its reason and the observations it cites.
  - `pronunciations.jsonl`: the fetched pronunciations.
  - `finalized.jsonl`: which messages have been read, and which were skipped.
  - `settings.json`: the repository's settings.
  - `retry.json`: failed tries, words waiting for a fresh level, and the sessions you asked to remove the traces of.
  - `format.json`: the format version and the date the repository was created.
  - `pending.json`: a write in progress. An interrupted one is finished at the next start, or before the next model call, without asking a model again.
- `playback/` holds, per question with audio, the speed it was heard at.
- `records/repository/coverage.jsonl` is the app's own note of which messages it has sent.
- `tasks/` holds the app's record of each background model call. Each record includes the prompt, so it contains the chat lines that were sent to the extractor, auditor or strong model, and the model's reply.
- `usage.jsonl` holds the token counts and cost of those calls.

Due dates and remembered spellings are not saved: they are worked out from the records.

Sessions older than the repository, such as those made with a development build, are not read.

`repository/` is at format version 1. The plugin refuses to read a newer version, or a file it can't understand, and changes nothing. A `settings.json` it can't read is never overwritten: the defaults apply until you fix or remove it. Each `.jsonl` file holds at most 64 MiB or 100,000 lines. At that point nothing new is recorded, the Words page says so, and lessons keep working.

Reading a session and judging levels call models too, at the providers you set for them, like any other model call:

- the **extractor** gets the part of the chat being read (your text, thinking and side questions, the tutor's text, the questions and your answers to them, and the results), some earlier lines as context, and saved words with their meanings: those found there, and in practice those handed out to practise, even when that part doesn't mention them;
- the **resolver** gets each new word that may be a saved one, with the quote the extractor took it from, the saved words it is compared with, and a selection of the other saved words the extractor got, all with their meanings and any fetched pronunciations;
- the **auditor** gets a word, its meaning, its current level and the reason for it, and what you showed about it, with your quoted answers and their fixes.

In a session, the agent's tools also give saved words, and what you showed about them, to that session's model.

Both the pronunciation button and automatic generation send the word, its kind, its language, its saved meaning, the notation the learner's other words in that language use, and up to two of the learner's sentences from answers saved as right, to the model pinned as extractor. Their token counts go to `usage.jsonl`.

Deleting a session keeps its observations and task records by default; the view shows it as a deleted chat. The delete dialog also offers **Also remove its Language repository traces**. With it checked, the plugin removes from the files the session's observations, the meanings it added, and every word it saved that no other session answered or used, with its pronunciations. The spellings only that session taught go with its observations. A word that loses a meaning loses its pronunciations too. Words the session had answered that stay lose their assessments, and are assessed again from what is left. A word that stays keeps the meaning it was first saved with, even if that session's question gave it. An unfinished write from that session is dropped, not finished. Once you have asked, the session's answers stop counting, words only it saved are gone, the other words it touched have no level, and nothing more is recorded from it, even if the deletion fails and the session stays, and a removal that stops part way is finished at the next start. It can't be cancelled. The session's id stays in `retry.json`.

Removing the traces does not remove the app's `tasks/` records, the token counts in `usage.jsonl`, or the generated audio in `cache/speech/`, which is not kept by session.

## Where the code is

Paths are under `src/repository/`. The files at the top register what the part offers:

- `backend.ts`: the repository's backend. `activate` lists in order what it registers: the workers, the record kind, the question types, the language kinds with their notes and tools, the `target` field, the handlers, and the turn hooks.
- `questions-backend.ts`: the plugin's own question types (typed task, correction scene, drill, story relay, hinge reading, dictogloss) and the handlers their cards call.
- `tools.ts`: the agent tools `lookup_items` and `due_items`, and the ladders they report.
- `main.ts`: the settings section and the Words page on Home. `language-picker.ts` is the settings' language field.

The folders hold the rest:

- `store/`: the record files under `repository/`, and every read and write of them.
- `sessions/`: the language kinds, their prompt notes, the settings, language names and the language profiles.
- `words/`: text normalising, which saved word a form fits, where a text holds a word, and the pronunciation call's text and checks.
- `ladder/`: abilities and levels, the review schedule, ratings and the assessment weights.
- `questions/`: each question type's payload, checks and tool texts, the `target` field, and what the practice types share.
- `results/`: the result of each answer, read from the chat and the saved rows, for the cards.
- `extraction/`: reading saved chats (`transcript.ts`), the saved items shown to the extractor, the batch pipeline, the quiet timer, and the extractor, resolver and auditor in `workers/`.
- `cards/`: the cards of the repository's question types and the lesson summary.
- `page/`: the Words page: the grid, the side panel, its texts, the pronunciation controls and the sound.

The rules in `sessions/`, `words/` and `ladder/` do not read the store; the store uses them. `ladder/abilities.ts` reads the drill forms from `questions/drill.ts`.
