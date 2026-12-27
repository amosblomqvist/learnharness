# Language support

Language Learning is not shipped with LearnHarness yet. Its source is in `plugins/language-learning/`, and this guide applies to a release that has it built in.

Language Learning supports twelve languages. Each one was tested in a lesson and a practice session with real model and speech providers, on a made-up learner. Any other language the app's runtime can name can be added too, and the language picker marks it "Not tested".

## What supported means

Each supported language has a profile in the plugin. The profile names the language's script, the notation the tutor writes for pronunciation, the regions you can pick, and a short block of notes on notation and spelling. The tutor gets that block in lessons and practice. The background check gets it under "Notes on" the language when it reads your answers. The block names the language's own cases, such as a typed substitute for a letter or a missing accent.

Three languages have regions: Portuguese (Brazil, Portugal), Spanish (Spain, Mexico) and Chinese (Mainland China, Taiwan). Pick one on the language's chip in the plugin's settings. The tutor and the background check then get one more line in the block: use the words and spellings of that region. When you use a word from another standard, the tutor says which standard it belongs to and gives the word used in your region. With Taiwan, both are also told to write traditional characters. Speech gets the base language code only. A region reaches speech through the voice you set for that language.

A language outside the twelve still works. It gets the general rules only: no block of notes and no regions. The facts of its script come from the app's runtime, such as whether it is written with spaces. Matching and judging may be less exact.

The language picker marks a language with a profile "Supported" and any other "Not tested". Nothing is blocked.

In Text-to-speech settings you can set a voice for each language. A language with no voice of its own uses the listening voice.

## How to read a section

Each section has the same six parts.

- **What the test saw**: the live sessions run with real models and speech, and what worked in them.
- **What changed since**: rules and fixes built after the test, each with the problem the test found. Unless a section says so, no live session has seen these yet.
- **Known limits**: problems that remain, with an example each.
- **Notation**: how the tutor writes pronunciation.
- **Typed letters**: how typed answers are judged.
- **Voice**: which voices the test used.

The rules built after the tests cover word forms, and language profiles with regions. Some of them hold for every language. The tutor now names the form a word takes in a text it writes, such as "esse" for essen, and the check accepts that form. Text matching uses the exact letters, after dropping only marks that are reading aids, such as Arabic vowel marks or a Russian stress mark. A typed form is saved as a spelling only when the background check marks it as the same word written another way. An answer in Latin letters for a language written in another script is partly right and never a spelling. In a question by ear it counts as right. The tutor is told to name the natural form when it judges an answer unnatural, and to end no turn without a question.

## Chinese (Mandarin)

The tests were in Mandarin. The app calls the language Chinese.

**What the test saw**

Three live tests, all with real models and speech: a lesson and a practice session, a second lesson and practice session, and one more practice session.

- Drill, listening, dialogue and typed-task answers were saved with their form and their kind of question. The app's own probe and quiz answers, and the claims, carry neither.
- After a miss the tutor stayed at that ability, such as 杯 at "write down what you heard". After a pass it climbed, as 面条 did.
- The hinge result showed 0.85 seconds after Submit. The dictogloss and story cards showed "Checking…" and then the saved result, with no reload.
- The hinge card showed each word with its pinyin and its meaning.

**What changed since**

Built after the last test. Not yet seen in a live session.

- A dictogloss passage and a story in Chinese now carry their word boundaries, and words are matched as whole words there. So 中国 is no longer found inside 中国人. A browser check on made-up data saw this work.
- When one answer has a row on a recorded expression such as 多少钱, a row from the same answer on a word inside it, such as 多少, is dropped. A row stays when the question was about that word.
- The tutor and the background check get the notes on Chinese below, and you can pick Mainland China or Taiwan.

**Known limits**

- A word that was typed right can go unsaved. 谢谢 was typed rightly twice in one lesson and was never saved.
- The tutor does not always follow a request for a kind of question. "Test me in every way" used a plain drill for both steps.
- The story is slow to move on. The "Next problem" press adds a click and 10 to 20 seconds per turn.
- While a problem is open the chat box is hidden, so you cannot ask in words to stop it.
- Your own text, such as a dictogloss rebuild, is still searched by characters. So a short word can be coloured inside a longer one there, such as 面 inside 面包. A browser check on made-up data saw this.

**Notation.** The tutor is told to write pinyin with tone marks, such as 碗 (wǎn). Tones are written as marks only, with no tone numbers such as wan3. No live session has seen this rule yet.

**Typed letters.** The tutor and the background check are told the following. No live session has seen these rules yet.
- A wrong tone or a wrong character is a mistake. 吧 for 把 is a slip on 把.
- Measure words such as 碗 and 个 are items only when a question is about them.
- Simplified characters are written unless you use traditional ones. With the region Taiwan, traditional characters are written.

**Voice.** The tests made speech clips: nine, five and one in the three tests. The voice they used was not recorded. Nobody has listened to the Chinese audio yet.

## German

**What the test saw**

Two live tests with real models and speech: a practice session, and then a practice session and a lesson, after the word forms work.

- In the first test, texts were refused when a word stood in another form: "essen is judged but is not in the passage." for "Ich esse ihn jetzt.", and das Haus for "einem Haus". In the second test the tutor named each form, such as "esse" for essen and "kauft … ein" for einkaufen. Eight named forms, no refusal.
- In the first test, a tap on "Straße" for die Straße saved a new word and did not count as help. In the second test, a tap on "Haus" in "einem kleinen Haus" counted as help with das Haus and saved no new word.
- A noun is saved with its article. "eine Brot" was saved on das Brot as wrong, with the fix "ein Brot". "Ich möchte eine Croissant, bitte." was partly right on das Croissant, with the fix "ein Croissant". No item "ein", "eine" or "das" was made.
- In the first test, word forms became spellings, such as "ging" for gehen and the whole phrase "kaufe ich heute im Supermarkt ein" for einkaufen. In the second test, "kleine", "ging" and "kaufe … ein" were saved as used forms only.
- In the first test, the tutor's capital fix in a story was refused twice. In the second test it was accepted at the first try.

**What changed since**

Built after the second test. Not yet seen in a live session.

- In the second test, the story did not bold a right form of the word: "ging" in "Also ging ich schnell zum Bäcker." The story now also bolds the form the background check quoted, such as "ging". A browser check on made-up data saw "ging" bold.
- In the second test, "Mit der Karte wuerde ich gerne bezahlen, bitte." was judged "Correct", with no note on a more natural wording. The tutor is now told to name the natural form in its verdict line when it judges an answer unnatural. That is saved as a weak point.
- In the second test, two teaching turns ended with no question, and the first plan came as text. The tutor is now told to end no turn without a question and to send the plan with plan_init.
- The tutor and the background check get the notes on German below.

**Known limits**

- A tutor turn can still end with no conclude. The dictogloss card then waits at "Checking…", and "Process now" does nothing. In the test the rebuild had to be sent again, and every word was saved twice.
- New nouns are sometimes saved as a word and sometimes as an expression. "das Brötchen" came out as a word.

**Notation.** The tutor is told to write IPA, such as Straße (ˈʃtʁaːsə). The hinge cards in the tests showed IPA, such as "die Straße · diː ˈʃtʁaːsə · the street".

**Typed letters.**
- ae, oe, ue for ä, ö, ü, and ss for ß are right and are saved as spellings. In the second test, "schoen", "Strasse", "gross" and "Broetchen" were right and saved as spellings. In the first test, "gross" was still partly right in a dictogloss.
- A noun without its capital is partly right, such as "hausaufgaben" and "bahnhof".
- "schon" for schön is partly right. In the second test the tutor said: "The adjective’s spelling is wrong. Did you mean “already” or “beautiful”?"

**Voice.** No German voice was chosen. In the first test the session used Alice, a British voice. The voice of the second test was not recorded. Nobody has listened to the German audio yet.

## Spanish

**What the test saw**

A lesson and a practice session with real models and speech.

- The lesson ran to its summary card with no refused tool call. When the learner asked to go on, the tutor made a second short plan.
- A missing accent was partly right every time: "cafe", "Cuanto", "El" for él, "Tu" for tú, "Damelo". None became a spelling. In drills the tutor gave a hint first.
- When the missing accent made another word, the tutor said so: "The pronoun needs an accent: él (el) means “he”; el without the accent means “the.”"
- An unnatural answer led to a correction scene: "…a café customer would leave out “tener.”"
- A tap on "El año" in a hinge text gave "Right, with help. Not a pass."
- A gender slip was caught. "La cocina es muy pequeño." was a miss with the fix "pequeña".

**What changed since**

Built after the test. Not yet seen in a live session.

- A hinge text was refused because "él" and "el" counted as one word, and so did "sí" and "si". Matching now uses the exact letters, so an accent makes another word.
- The tutor glued words into one hinge token, such as "si tiene tiempo", and a tap on it saved that token as a new expression. A hinge token now holds one word.
- A dictogloss was refused for "Me levanto" with the word levantarse. The tutor now names the form a word takes in the text, and split parts may stand in either order ("me … levanto").
- "levantarme" for levantarse in a rebuild was saved as partly right. The background check is now told that another correct form of the word is right, with the form named.
- Word forms such as quiero, como, pequeña and "su casa" were saved as spellings. That no longer happens.
- A bare "café" and "agua" were saved as new words beside "el café" and "el agua". Lookup now offers the saved noun with its article, and the tutor and the background check are told that a bare noun is the saved noun.
- A code check found that a phrase saved as "¿Cuánto es?" would not be found from "cuánto es". Punctuation at the ends of a form is now ignored when it is tied to a saved word.
- The hinge text put a space before ".". It no longer does. A browser check on made-up data saw this.
- You can pick Spain or Mexico as the region.

**Known limits**

- A story can give its answer away in a line above the cue. The last cue was "yes", while the story above already showed "Me dice que sí y entro." The check reads only the cue, the line and the start.
- One form can belong to two verbs, such as "fue" of ir and ser. Code cannot tell them apart; the background check picks by meaning. In the test it put each one on the right verb.

**Notation.** The tutor is told to write IPA, such as café (kaˈfe). In the test it wrote English respellings in chat and on the summary card ("kah-FEH"), and IPA in slashes on the cards ("/el ˈaɣwa/"). No live session has seen the new rule yet.

**Typed letters.**
- A missing or wrong accent is partly right ("cafe"). The test saw this every time, and nothing became a spelling.
- When the slip makes another word, the tutor names it: el is "the", él is "he". The test saw this.
- A noun is saved with its article.

**Voice.** No Spanish voice was in the voice list. The listening clips used Matilda, an American voice. The dialogues used Chris and Sarah. Nobody has listened to the Spanish audio yet.

## French

**What the test saw**

A lesson and a practice session with real models and speech.

- The lesson ended by itself with the summary card after 18 teaching questions. The card gave its words with IPA.
- A missing accent was partly right. "cafe" and "plait" were saved as partly right, and the tutor said: "Two accents are missing in writing".
- In a drill on "sûr", the tutor hinted first: "The accent is missing. Which accent does the adjective need?"
- "coeur" for "cœur" was judged right and saved as a spelling.
- A tap on "livre" in a hinge text gave "Right, with help. Not a pass."
- Curly apostrophes, as in "l’école", matched like straight ones.
- After "I don't know", a correction scene came, with "L'addition" lit as one box.

**What changed since**

Built after the test. Not yet seen in a live session.

- The tutor sent its planning text with no plan, and three turns ended with no next question. The tutor is now told to send the plan with plan_init and to end no turn without a question.
- An unnatural answer, "Je voudrais un café et je voudrais de l’eau, s’il vous plaît.", was called correct, with no correction scene. The tutor is now told to name the natural form in its verdict line. That is saved as a weak point.
- "Je voudrais une café" was saved as wrong on the word "un". The background check is now told to save such a slip on café, with the fix "un café", unless the question was about the article.
- A dictogloss was refused for "J'aime" with the word aimer. The tutor now names the form a word takes in the text.
- "eau" and "addition" were saved as new words beside "l'eau", and lookup did not find "cœur" beside "le cœur". Lookup now offers saved words that hold the form as a whole word, and splits at apostrophes to find them.
- Word forms such as allons, aime and mangeons were saved as spellings. That no longer happens.
- A story cue gave the word away: for "le livre" the cue was "Mon ami pose un livre sur la table." The check now refuses a cue that holds the form the tutor names for the word. The tutor is told that the cue, the line and the start hold no form of the word.
- For "je voudrais un croissant sil vous plait", the tutor said "Your request is correct", and the answer was saved as partly right. The tutor and the background check now get one rule for typed answers.
- A code check found that "sur" counted as sûr and "ou" as où. Matching now uses the exact letters.
- A hinge miss read "Not quite. The answer is It is small.." with two full stops. It now has one. The hinge text also put a space before every ".". A browser check on made-up data saw no such space now.

**Known limits**

- "peut-être" is found in "Il peut être là.", because the hyphen counts as a space. A code check found this.

**Notation.** The tutor is told to write IPA, such as croissant (kʁwa.sɑ̃). In the test it already wrote IPA, in slashes ("/kʁwa.sɑ̃/").

**Typed letters.**
- oe for œ is right and is saved as a spelling ("coeur"). The test saw this.
- A missing accent is partly right. The test saw this. The tutor is now told to name the other word it makes: sur is "on", sûr is "sure". In the test the tutor never said that "sur" means "on".
- "une café" is partly right on café, with the fix "un café". The article is no item of its own.

**Voice.** No French voice was in the voice list. The listening clips used Alice, and the dialogues Daniel and Lily, all British voices. Nobody has listened to the French audio yet.

## Italian

**What the test saw**

A lesson and a practice session with real models and speech.

- The lesson ended by itself with the summary card after 13 teaching questions.
- A missing accent was partly right, and the tutor named the letter. For "dov'e" it said: "needs one accent: dov'è".
- A single or double consonant was partly right. For "drito" the tutor said: "The spelling is dritto, with two t's." For "la pena" it asked: "Does the noun need a single or a double n?"
- A tap on "penna" in a hinge text gave "Right, with help. Not a pass." "I don't know" on a hinge question gave "Didn't know. The answer is A house."
- An unnatural answer led to a correction scene. The natural part "un cornetto e un po' d'acqua" was lit as one box.

**What changed since**

Built after the test. Not yet seen in a live session.

- The right rebuild "Il mio amico è qui." for l'amico was saved as wrong by the code, and a false weak point followed. The code now keeps a right answer when the rebuild holds the form the background check quoted. The background check is told that "l'amico" and "amico" are one word.
- After the probe the tutor sent no plan until it was asked. The tutor is now told to send the plan with plan_init.
- For "perche'" the tutor said "Right word", and the answer was saved as partly right. The tutor and the background check are now told that an apostrophe for an accent is right and is a spelling. A spelling that ends in an apostrophe can now be saved.
- A code check found that "e" (and) counted as "è". Matching now uses the exact letters.
- "Il scontrino" was saved as wrong on the word "lo", and il, lo and la were saved as words. The background check is now told that an article is an item only when a question was about it or you brought it.
- New nouns were saved bare (acqua, caffè), and lookup did not find "casa" beside "la casa". Lookup now offers the saved noun with its article.
- Word forms such as vado, piccola and Mangiamo were saved as spellings. That no longer happens.

**Known limits**

- After the probe the tutor showed jumbled text to the learner: "unneeded? no italian words first rule none."
- A story turn was refused once, when the tutor added both the learner's line and the fix. The second try worked.

**Notation.** The tutor is told to write IPA, such as caffè (kafˈfɛ). In the test it used English respellings everywhere, such as "kahf-FEH" and "skon-TREE-noh". No live session has seen the new rule yet.

**Typed letters.**
- An apostrophe for an accent ("perche'") is right and is a spelling. This rule came after the test.
- A missing accent is partly right: e is "and", è is "is". The test saw "dov'e" partly right.
- A single or double consonant is partly right: pena is "pain", penna is "pen". The test saw this partly right. The tutor never said that "pena" means pain.
- "l'amico" and "amico" are one word.

**Voice.** No Italian voice was in the voice list. The listening clips used Alice, and the dialogues Daniel and Lily, all British voices. Nobody has listened to the Italian audio yet.

## Portuguese

**What the test saw**

A lesson and a practice session in Brazilian Portuguese with real models and speech.

- A missing accent was partly right every time: "pao", "cafe", "avo", "irmao", "coracao". "Eu quero um pao e um cafe com leite, por favor." was partly right on o pão and café.
- In a drill on "coracao" the tutor asked "Which marks are missing?" and the learner reached "coração".
- An extra accent was partly right too: "pôr favor" for "por favor".
- A tap on "o país" in a hinge text gave "Right, with help. Not a pass."
- When the learner used European forms, the tutor named the standard: "Comboio is the European Portuguese word".
- The summary card gave its words with IPA, such as /dojs/.

**What changed since**

Built after the test. Not yet seen in a live session.

- The tutor mixed European forms into the Brazilian lesson. The summary card used "se faz favor" as an example. You can now pick Brazil or Portugal as the region, and the tutor and the background check are told to use that region's words and spellings.
- "comboio" was judged right on o trem and saved as a spelling of it. A word from another standard no longer becomes a spelling.
- A hinge text was refused: "option "My grandfather" stands for avô, which is in the text", for a text that had avó. Matching now uses the exact letters.
- A dictogloss was refused for "vou" with the word ir. The tutor now names the form a word takes in the text.
- New words "pão", "avó" and "irmão" were saved beside "o pão", "a avó" and "o irmão", and lookup found none of the bare forms. Lookup now offers the saved noun with its article.
- A network outage made the background check drop a batch of five probe answers for good. A failed model call is now retried and never counted.
- An unnatural answer ("O café … está custando doze reais.") was called correct, with no weak point. The tutor is now told to name the natural form in its verdict line.
- Word forms such as quero, comemos and "Chamo-me" were saved as spellings. That no longer happens.

**Known limits**

- A word in a sentence left out of a dictogloss rebuild can be saved with a used form. Each "casa" in the rebuild was then coloured red, and the Words page said "You wrote casa".
- While a question card is open there is no chat box and no Skip. A stop has to wait for an answer.

**Notation.** The tutor is told to write IPA, such as avó (aˈvɔ). In the test it wrote IPA in the lesson and English respellings in practice ("koh-rah-SOWN", "ah-VOH"). No live session has seen the new rule yet.

**Typed letters.**
- A missing or wrong accent is partly right. The test saw this.
- The tutor is told to name the other word an accent makes: avó is "grandmother", avô is "grandfather". In the test "avo" was read as avó from context.
- A noun is saved with its article. "na casa" and "do pão" are forms of a casa and o pão.

**Voice.** No Portuguese voice was in the voice list. The listening clips used Roger, an American voice. The dialogues used Sarah and Brian. Nobody has listened to the Portuguese audio yet.

## Russian

**What the test saw**

A lesson and a practice session with real models and speech.

- When the learner asked for case endings, the plan was revised and taught. The summary card came by itself.
- A missing ь and a й typed as и were partly right: "сколко" and "пожалуиста" ("write й, not и").
- A Latin letter inside a Cyrillic word was caught. "молокo" got "The last letter … is Latin o; use Cyrillic о", and was partly right.
- An answer in Latin letters, "Dayte moloko i hleb, pozhaluysta", was partly right and saved no spelling.
- A drill sentence with another form was right: "друзья is the correct plural of друг".
- A tap on «за́мок» gave "Right, with help. Not a pass." Lit words sat on the right letters, including за́мок with its stress mark.

**What changed since**

Built after the test. Not yet seen in a live session.

- е for ё was judged two ways. In the lesson "все" got "Not quite". In practice "Я все помню." was right, and "все" was saved as a spelling of всё, though все is another word. The tutor and the background check are now told that е for ё is right and a spelling, unless that makes another word.
- A dictogloss was refused for "учится" with the word учиться. The tutor now names the form a word takes in the text.
- Word forms such as молока, книгу and друзья were saved as spellings. That no longer happens.
- "сколько стоит" and "сколько" were both saved as items. A row on a word inside a recorded expression, from the same answer, is now dropped, unless the question was about that word.
- An unnatural answer got only "Your reply works." The tutor is now told to name the natural form in its verdict line.
- The tutor wrote English respellings that contradicted the spelling it taught, such as "ma-la-KA" while it corrected "малака". It is now told to write the Cyrillic word with a stress mark.
- A failed background run during a network outage was not retried in five hours. It is now retried.
- The hinge text put a space before ".". A browser check on made-up data saw no such space now.

**Known limits**

- за́мок (castle) and замо́к (lock) differ only by the stress mark, and matching drops stress marks. They can now be saved as two words, by meaning. Text matching still counts their letters as the same, so a hinge text with one of them still refuses an option that stands for the other: "option "A lock" stands for замо́к, which is in the text."
- A story turn can be refused when the tutor puts a missed line in as its own: "story must keep the last turn's story and line as they were…"
- A request for a recall task got plain chat questions and no card.

**Notation.** The tutor is told to write the Cyrillic word with a stress mark, such as молоко́, and no Latin letters. In the test it wrote English respellings in the lesson ("ma-la-KA", "bu-TYL-ka"), transliteration with stress accents on the cards ("zámok"), and plain transliteration in chat ("vsyo"). No live session has seen the new rule yet.

**Typed letters.**
- е for ё is right and a spelling, unless that makes another word: все is "everyone", всё is "everything".
- Stress marks are reading aids. Matching drops them.
- A missing ь or й is partly right. The test saw this.
- A Latin letter inside the word is partly right. The test saw this.

**Voice.** No Russian voice was in the voice list. The listening clips used George, a British voice. The dialogues used Daniel and Lily. Nobody has listened to the Russian audio yet.

## Turkish

**What the test saw**

A lesson and a practice session with real models and speech.

- Missing Turkish letters were partly right, and none became a spelling. "pogaca" got "Partly right: you recalled the word, but pogaca must be poğaça, with ğ and ç."
- An i typed for ı was partly right: "Çayi must be çayı, with dotless ı."
- A capital I typed for İ was partly right. For "Istanbul'a gidiyorum." the tutor asked: "What is the uppercase form of Turkish i?"
- The tutor named changed forms, such as "simidi" for "simiti": "the final consonant must soften".
- An unnatural answer led to a correction scene.
- A tap on öğrenci gave "Right, with help. Not a pass." Spans sat on whole words with their endings, such as "Öğrenciler" in a rebuild.
- The lesson closed itself with the summary card.

**What changed since**

Built after the test. Not yet seen in a live session.

- "Teşekkürler" was saved as wrong on teşekkür ederim, though the tutor called it a valid thanks. The tutor and the background check are now told that a different word or expression that also fits is no miss on the task's word.
- "kalmadı" became a new item "kalmamak". They are now told that a negative is a form of its verb: "kalmadı" goes on kalmak.
- A dictogloss was refused: "öğrenci is judged but is not in the passage." for "Ben öğrenciyim." The tutor now names the form a word takes in the text, and the form may be the whole word with its endings.
- A story turn with şu was refused, because şu was taken for su. Matching now uses the exact letters.
- The Words search did not find "IŞIK" or "Işık". It now follows Turkish case rules.
- A code check found that the correction scene would refuse "İyi akşamlar!" for the word "iyi". It now compares case by the scene's language.
- Word forms such as evde, Evdeyim and iyiymiş were saved as spellings. That no longer happens.
- The tutor wrote English respellings, such as "cho-JOOK", which cannot show ı, ö or ü. It is now told to write IPA.

**Known limits**

- A word a native would leave out can still be judged. "Evdeyim." for "Ben evdeyim." showed ben as "Said another way".
- Code reads "Istanbul" typed with an English capital I as another word than İstanbul, so it is not found in a text. A code check found this.
- Dialogue and quiz targets are not checked against their lines. A dialogue named kalmamak for a text that has kalmadı.

**Notation.** The tutor is told to write IPA, such as çocuk (tʃoˈdʒuk). In the test it wrote English respellings everywhere, such as "cho-JOOK" and "soo-yoo". No live session has seen the new rule yet.

**Typed letters.**
- Turkish has no accepted typed substitute. A missing ç ş ğ ö ü ı is partly right. The test saw this ("Cocuk evde.", "pogaca").
- A capital I typed for İ is partly right ("Istanbul"). The test saw this.
- A negative is a form of its verb: "kalmadı" goes on kalmak.

**Voice.** No Turkish voice was in the voice list. The listening clips used Alice, a British voice, and the dialogues Alice and Daniel. Nobody has listened to the Turkish audio yet.

## Arabic

**What the test saw**

A lesson and a practice session in Modern Standard Arabic with real models and speech.

- The tutor first asked which Arabic to learn: Modern Standard Arabic, Egyptian or Levantine.
- A missing hamza was partly right: "Write أريد, with أ, rather than اريد." ه for ة was partly right: "Both words end in ة, not ه."
- In a drill, "هذا مستشفي." got a hint first ("What sound does the final ي represent?"), and the next try was right with help.
- A text with vowel marks matched a word saved without them, and the other way round. Lit and bold spans sat on the right letters, marks included.
- The tutor wrote a scholarly transliteration, such as "kaʿka".
- A tap on أكل in a hinge text gave "Its question is now helped."

**What changed since**

Built after the test. Not yet seen in a live session.

- The cards had no text direction. A final "." sat at the start of the sentence, the drill blank showed before it, and the hinge text and the story page read backwards. The plugin's own cards, the hinge text and the story page now carry the language and its direction, so Arabic runs right to left there. A look at made-up data in the app saw this, with no model call.
- The tatweel in "الحسـاب" got "Correct.", and the answer was saved as a separate spelling. Matching now drops the tatweel and the vowel marks.
- "al7isab min fadlak" in Latin letters was saved as right, with two romanised spellings. Such an answer is now partly right and never a spelling.
- A code check found that the pattern check refused "٣ أشخاص". Digits are now accepted.
- A code check found that الكتاب was not found in "بالكتاب". The tutor now names the form a word takes in the text, and the form may be the whole word with its attached letters.
- An unnatural answer ("أنا أريد …، وأنا أريد …") was called right, with no correction scene. The tutor is now told to name the natural form in its verdict line.
- In the test "كتب" became a spelling of both كَتَبَ and كُتُب. A word is now its dictionary form plus its meaning: ذهب "went" and ذهب "gold" can be saved as two words, and كتب meaning "books" goes on كتاب.

**Known limits**

- Text the app draws itself, such as the tutor's messages, still runs left to right.
- Text is still matched by its letters without vowel marks. In a hinge text or a passage, ذهب lights for both saved words ذهب "went" and ذهب "gold".
- The saved word can be a conjugated form. The tutor saved "أريد" as the word.
- Dialogue and quiz targets are not checked against their lines. A target named حليب for a text that has الحليب.

**Notation.** The tutor is told to write a standard transliteration, such as kitāb, with ā ī ū, ḥ ṣ ḍ ṭ ẓ, ʿ and ʾ. The test already saw this kind of transliteration.

**Typed letters.**
- A word written with or without vowel marks is right. A tatweel is no letter.
- A missing hamza is partly right ("اريد"). The test saw this.
- ه for ة is partly right ("قهوه"). The test saw this. ي for ى is partly right ("مستشفي"). In the test the tutor gave a hint first.

**Voice.** No Arabic voice was in the voice list. The listening clips used Alice, and the dialogues Alice and Daniel. The text was sent to speech mostly without vowel marks. Nobody has listened to the Arabic audio yet.

## Hindi

**What the test saw**

A lesson and a practice session with real models and speech.

- The lesson ran with no errors. The practice session had five refusals.
- Devanagari showed correctly on every card in dark and light, including conjuncts, the short i sign before the letter, nukta and chandrabindu. Lit, coloured and bold spans covered whole syllables. In one rebuild, "जाता है" was one span.
- A long or short vowel sign slip was partly right: "दीजिए … starts with दी, not दि."
- The tutor named case forms. For लड़का before को it said that the word changes to लड़के.
- Marks that normal writing leaves out were accepted. "जरूर" without the nukta got "Correct: जरूर is also used without the dot under ज़." and was saved as a spelling. "मां" got "Correct: मां is an accepted spelling." "डाक्टर" without the candra was partly right.

**What changed since**

Built after the test. Not yet seen in a live session.

- Matching dropped every vowel sign, so में counted as माँ, which led to two hinge refusals, and कमी was tied to काम. Matching now uses the exact letters.
- The tutor invited answers in Roman letters ("Romanized Hindi is fine"), and right romanised answers were saved as spellings, such as "bill" and "maa". A romanised answer is now partly right, except in a question by ear, and never a spelling.
- An unnatural answer, "कृपया दो चाय दीजिए जिनमें चीनी नहीं हो।", was called "Correct" with no comment. The tutor is now told to name the natural form in its verdict line.
- The way the tutor wrote pronunciation drifted. It is now told to write IAST.
- Word forms such as लड़कों and अच्छी were saved as spellings. That no longer happens.
- A code check found that the pattern check refused "३ लोग". Digits are now accepted.

**Known limits**

- The polite form can be saved as the word. "दे दो" was saved as wrong on दीजिए, and nothing was saved on देना.
- A story turn can be refused when the tutor puts a missed line in as its own.

**Notation.** The tutor is told to write IAST, such as kitāb. In the test the cards used IAST-like letters (kitāb, laṛkā) mixed with other spellings (chāy, ḍŏkṭar), and the summary used plain "phir se kahiye". No live session has seen the new rule yet.

**Typed letters.**
- A missing nukta is right and is saved as a spelling (जरूर). So is anusvara for chandrabindu (मां), and the nasal conjunct. The test saw the first two.
- A long or short vowel sign slip is partly right. दिजिए for दीजिए is one. The test saw this.
- Romanised Hindi is partly right, except by ear. In the test it was right.

**Voice.** No Hindi voice was in the voice list. The listening clips used Alice, and the dialogues Alice and Daniel. Nobody has listened to the Hindi audio yet.

## Japanese

**What the test saw**

A lesson and a practice session with real models and speech.

- The lesson ran from the probe through the plan and the teaching to the summary card. The tutor closed it by itself. A recall task came only after the learner asked for one.
- In a hinge text each particle was its own word. 人, 月 and 食べる were lit as one box on the right characters.
- A missing dakuten was partly right. For "何名様てすか。" the tutor said to write ですか, with the dakuten on で.
- Kana for a kanji word was right and saved as a spelling: "つき" for 月 got "Kana is accepted here."
- Half-width katakana was right.
- The pronunciation line was mostly the kana reading in brackets, such as "食べた (たべた)".

**What changed since**

Built after the test. Not yet seen in a live session.

- A hinge text was refused: "Question 3: 食べる is not in sentence 3." for 食べます. The tutor now names the form a word takes in the text, also in another script.
- 日本 was drawn bold inside 日本人. A dictogloss passage and a story in Japanese now carry their word boundaries, and words are matched as whole words there. A browser check on made-up data saw 月 no longer found inside 月曜日 in a passage.
- ネコ for 猫 in a rebuild was saved as wrong, though the tutor called it correct. The code now keeps a right answer when the rebuild holds a spelling the background check marks.
- "futari" for 二人 was right and saved as a spelling. Romaji is now partly right, except in a question by ear, and never a spelling.
- を, で, ます and ました were saved as words. The background check is now told that particles and endings are items only when a question is about them.
- An unnatural answer was called right, with no weak point. The tutor is now told to name the natural form in its verdict line.
- The learner asked for かき (persimmon), and the code took it for the saved かぎ (key). Matching now uses the exact letters, so a dakuten makes another word.
- "ご注文は？" was saved as a spelling with its question mark. A spelling that ends in punctuation is now refused.
- A code check found that the pattern check refused "2人". Digits are now accepted.
- A katakana word repeated itself in the pronunciation line ("コーヒー · コーヒー"). The tutor is now told to give no line for a word written only in kana.

**Known limits**

- Your own text, such as a dictogloss rebuild, is still searched by characters. So a short word can be coloured inside a longer one there, such as 月 inside 月曜日 and いく inside いくら. A browser check on made-up data saw this.
- A Latin letter inside a word is refused as a slot, such as "Tシャツ". A code check found this.
- The Words search drops marks, so "かき" finds only かぎ.
- A phrase written without its space ("どうぞよろしく") was saved as a separate spelling.
- Dialogue and quiz targets are not checked against their lines. A dialogue target named 三人 for a dialogue that says 三名様.
- Once the tutor said that its question tools were not available, which was wrong.

**Notation.** The tutor is told to write the kana reading in brackets, such as 食べた (たべた), and no line for a word written only in kana. The test mostly saw the kana reading already.

**Typed letters.**
- Kana for a kanji word is right and is saved as a spelling, such as ねこ for 猫. The test saw this.
- A missing dakuten is partly right. てす for です is one. The test saw this.
- Romaji is partly right, except by ear. In the test it was right.
- Particles and endings (を, で, ます) are items only when a question is about them.

**Voice.** No Japanese voice was in the voice list. The listening clips used Alice, a British voice, and the dialogues Alice and Daniel. Nobody has listened to the Japanese audio yet.

## Korean

**What the test saw**

A lesson and a practice session with real models and speech.

- The lesson ended by itself with the summary card. After an unnatural answer a correction scene came, and the staff said the natural form 커피 한 잔하고 빵 두 개 주세요.
- The tutor named number forms. 셋 명 got "write 세 명", and 둘 명 got "Use 두 명".
- The tutor asked for the missing space each time ("Add a space"). "두명이에요" was partly right on 두 명, and "세명입니다" on 세 and 명. "잘지내요" was right and saved as a spelling.
- In a hinge text particles stayed attached to their word, as in 오늘은. 춥다, 예쁘다 and 케이크 were lit on the right characters.
- 드시다 was saved as its own word beside 먹다.
- Separate jamo typed for 친구 ("ㅊㅣㄴㄱㅜ") were taken apart by the tutor and judged partly right.

**What changed since**

Built after the test. Not yet seen in a live session.

- A hinge text was refused for 추워요, 예뻐요 and 들어요. The tutor now names the form a word takes in the text, and the form may be the whole word with its particle.
- A dictogloss was refused for "두 명이에요". In a rebuild "물을" for 물 was saved as wrong, though the tutor called it grammatical. The code now keeps a right answer when the rebuild holds the form the background check quoted.
- One answer, "두명이에요", was scored on 두, on 명 and on 두 명, each differently. A row on a word inside a recorded expression, from the same answer, is now dropped, unless the question was about that word.
- 에, 이다, 명 and 개 were saved as words. The background check is now told that counters, particles and 이다 are items only when a question is about them.
- A romanised probe answer saved six romanised spellings, such as "juseyo". Romanised answers are now partly right, except by ear, and never a spelling.
- "원합니다" (want) was saved as a spelling of 주다 (give), and "학교에" as a spelling of 학교. That no longer happens.

**Known limits**

- While a card waits there is no message box. A "stop" has to wait for the answer.
- Dialogue and quiz targets are not checked against their lines. The probe quiz named 하나 for a text that has 한.

**Notation.** The tutor is told to write Revised Romanization, such as juseyo. The test saw it used throughout.

**Typed letters.**
- A spacing slip is partly right, such as 세명 for 세 명. The test saw this mostly; "잘지내요" was right.
- The wrong number form is partly right, as 셋 명 for 세 명. The test saw this.
- 드시다 is its own word beside 먹다. 주세요 taught as a phrase is its own expression beside 주다. The test saved both this way.
- Counters and 이다 are items only when a question is about them.

**Voice.** No Korean voice was in the voice list. The listening clips used Alice, a British voice, and the dialogues Alice and Daniel. Nobody has listened to the Korean audio yet.

## Adding a language

1. Add an entry to `PROFILES` in `plugins/language-learning/src/repository/sessions/language-profiles.ts`, keyed by the language's base code. The order of `PROFILES` is the order of this page. The picker then marks the language "Supported". An entry has five fields:
   - `code`: the base code again, such as `nl`.
   - `script`: its main script, as an ISO 15924 code such as `Latn`. It must be a key of `SCRIPT_FACTS`, and the script the runtime gives for the code. A test checks this with `Intl.Locale`.
   - `notation`: the name of the pronunciation notation the tutor writes, such as `IPA`.
   - `block`: the notes on notation and spelling, made with the `block(...)` helper. The helper adds the heading `## {language}: notation and spelling`. Give at most six lines. Name the notation with an example, the typed substitutes that are right, the slips that are partly right, and how nouns or grammar pieces are saved, as the other blocks do. `{language}` is filled in with the language's name.
   - `regions`: the regions you can pick, each with its ISO 3166 `code`, the `name` the picker and the region line use, and an optional `note`, a line that follows the region line (Taiwan has "Write traditional characters."). Leave the list empty when the language has none.
2. If its script is not in `SCRIPT_FACTS` in the same file, add it, keyed by its ISO 15924 code. A key that names one Unicode script must work in `\p{Script=…}`. A script has these fields:
   - `spaces`: whether words are written with spaces between them.
   - `direction`: `ltr` or `rtl`.
   - `optionalMarks`: marks that are reading aids, which matching drops, as the body of a character class.
   - `stressMarks`: stress marks on the script's letters, as `marks` and `vowels`, as Cyrillic has.
   - `writingSystem`: the group `mixedScripts` counts the script's letters in: "CJK" for Han, kana, Hangul and bopomofo, else the script's own code. Without it, the letters count with every other unlisted script.
   - `combines`: only for a writing system of several scripts, such as `Jpan`: the Unicode scripts it is made of.
3. Update the tests in `plugins/language-learning/tests/`:
   - In `prompts.test.ts`, add the SHA-256 hash of the new block to `PROFILE_HASHES`. That test fails until the hash is there.
   - In `repository/sessions/language-profiles.test.ts`, add the code to `TWELVE` and take it out of `OUTSIDE` if it is there. Add a row to the table of scripts, spacing, direction and regions, and the notation to the table of notations. In the first tests, add the code to the set of languages written without spaces if it has none, and to the set of Latin-script languages if it is written in Latin letters. A new script can also change the list of every language written without spaces. Add the code to the order list in the last test, which checks this page.
   - Several tests use a language outside the supported ones as their example, most often Dutch (`nl`). If you add that language, give those tests another example.
4. Run one lesson and one practice session with real models and speech, on a made-up learner whose saved words stress the language: words whose form changes, words that differ only by a mark, letters you may not be able to type, and a few words kept out to bring in during the session. Note what the tutor and the app did, what was saved, and what was refused.
5. Add a section to this page in the same six parts. The page's test checks that every section is there, in order, and that its voice line says nobody has listened to the audio yet.
