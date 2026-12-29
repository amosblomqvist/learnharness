import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { DUE_DESCRIPTION, LOOKUP_DESCRIPTION, PRACTICE_NOTE, PROBER_NOTE, TOOL_NOTE } from "../src/repository/sessions/instructions.ts";
import { TARGET_DESCRIPTION, meaningOnlyWithFormRefusal } from "../src/repository/questions/declare.ts";
import { DRILL_DIALOGUE_UNAVAILABLE, DRILL_TARGET_DESCRIPTION, HEAR_DRILL_UNAVAILABLE, dialogueTooLong, drillDefinition } from "../src/repository/questions/drill.ts";
import { APPEARS_AS_ASK, APPEARS_AS_DESCRIPTION, PRACTICE_TARGET_DESCRIPTION, TARGET_PRONUNCIATION_DESCRIPTION, emptyAppearsAsRefusal, emptyPronunciationRefusal, needsMeaningRefusal } from "../src/repository/questions/practice-target.ts";
import { typedDefinition, typedQuestionSchema } from "../src/repository/questions/typed-task.ts";
import * as story from "../src/repository/questions/story-relay.ts";
import * as hinge from "../src/repository/questions/hinge-reading.ts";
import * as schema from "../src/repository/store/records.ts";
import * as dictogloss from "../src/repository/questions/dictogloss.ts";
import { SECOND_CARD, SUMMARY_DESCRIPTION, unreachedRefusal } from "../src/repository/questions/lesson-summary.ts";
import { EXTRACT_INSTRUCTIONS, idOrFormRefusal, notJudgedRefusal, notRebuildRefusal, saidAndObservedRefusal, saidQuoteRefusal, spellingOnlyRightRefusal } from "../src/repository/extraction/workers/extract.ts";
import { ASSESS_INSTRUCTIONS } from "../src/repository/extraction/workers/assess.ts";
import { RESOLVE_INSTRUCTIONS } from "../src/repository/extraction/workers/resolve.ts";
import { PRONUNCIATION_INSTRUCTIONS } from "../src/repository/words/pronunciation.ts";
import { MEANINGS_JOIN, NEW_DESCRIPTION, WORD_TEST, alreadySavedRefusal, manyFitsNewRefusal, newOnlyWithMeaningRefusal, notSavedNewRefusal } from "../src/repository/words/word-identity.ts";
import { definition as listeningDefinition, listeningInstructions, PREDICT_TOOL } from "../src/speech/contract.ts";
import { dialogueDefinition, dialogueInstructions, DIALOGUE_OPTION_LETTERS, DIALOGUE_PREDICT_TOOL } from "../src/speech/dialogue-contract.ts";
import { drillAudioInstructions } from "../src/speech/backend.ts";
import { LEARNER_LINE_AT_DESCRIPTION, LINES_DESCRIPTION, MARKED_CUE, MOMENT_KIND, NO_LAST_ANSWER, NO_TYPED_TEXT, ONE_NATURAL_LINE, SCENE_LESSON_ONLY, SECOND_SCENE, SETTING_DESCRIPTION, SPEAKERS_DESCRIPTION, UNKNOWN_WORD_CASE, UNKNOWN_WORD_DESCRIPTION, awkwardRefusal, cueAnswerRefusal, fewLinesRefusal, lateBubbleRefusal, misquoteRefusal, naturalRefusal, noLearnerVoiceRefusal, sceneDefinition, sceneInstructions, sceneQuestionSchema, unusedWordRefusal } from "../src/repository/questions/correction-scene.ts";
import { CHOICE_LESSON_ONLY, CHOICE_PREDICT_TOOL, choiceDefinition } from "../src/repository/questions/lesson-choice.ts";
import { checkAndPredict } from "../src/repository/questions/variants.ts";
import { GRADED_OPTION_LETTERS } from "../src/option-order.ts";
import { concludeDefinition } from "../src/repository/questions/conclude.ts";
import { MODEL_SOLUTION_DESCRIPTION } from "../src/repository/questions-backend.ts";
const MODEL = { id: "m", label: "Voice model", maxTextLength: 1000, languages: ["es", "zh"] };
const VOICES = [{ voiceId: "v1", name: "One" }, { voiceId: "v2", name: "Two" }];
/** Every model-facing code string, filled with a fixed model and voices where the code fills in values.
 * Replacing a text means replacing it in the code and its hash here. */
const CODE_STRINGS: Record<string, string> = {
  TOOL_NOTE, LOOKUP_DESCRIPTION, DUE_DESCRIPTION, PRACTICE_NOTE, PROBER_NOTE, TARGET_DESCRIPTION,
  conclude_question: concludeDefinition.tool.description, MODEL_SOLUTION_DESCRIPTION,
  drill: drillDefinition.tool.description, HEAR_DRILL_UNAVAILABLE, DRILL_DIALOGUE_UNAVAILABLE,
  drillAudioInstructions: drillAudioInstructions(MODEL, VOICES),
  listening_probe: listeningDefinition.probe.description, listening_question: listeningDefinition.teach.description,
  listeningInstructions: listeningInstructions(MODEL, { dialogues: true }),
  dialogue_probe: dialogueDefinition.probe.description, dialogue_question: dialogueDefinition.teach.description,
  dialogueInstructions: dialogueInstructions(MODEL, VOICES),
  typed_probe: typedDefinition.probe.description, typed_question: typedDefinition.teach.description,
  choice_probe: choiceDefinition.probe.description, choice_question: choiceDefinition.teach.description, CHOICE_LESSON_ONLY,
  // Predictions with lettered results append the description of their result shape.
  choice_prediction: checkAndPredict(choiceDefinition, { toolName: CHOICE_PREDICT_TOOL, resultDescription: GRADED_OPTION_LETTERS })[1].teach!.description,
  listening_prediction: checkAndPredict(listeningDefinition, { toolName: PREDICT_TOOL, resultDescription: GRADED_OPTION_LETTERS })[1].teach!.description,
  dialogue_prediction: checkAndPredict(dialogueDefinition, { toolName: DIALOGUE_PREDICT_TOOL, resultDescription: DIALOGUE_OPTION_LETTERS })[1].teach!.description,
  lesson_summary: SUMMARY_DESCRIPTION, unreachedRefusal: unreachedRefusal("n2 (Order)"), SECOND_CARD,
  EXTRACT_INSTRUCTIONS, ASSESS_INSTRUCTIONS,
  // The correction scene, its voice note and its refusals, with their placeholders.
  correction_scene: sceneDefinition.teach.description, sceneInstructions: sceneInstructions(MODEL, VOICES),
  misquoteRefusal: misquoteRefusal("${learnerLine.text}", ["${typed text}"]), awkwardRefusal: awkwardRefusal("${part}"), naturalRefusal: naturalRefusal("${i}" as never, "${part}"),
  ONE_NATURAL_LINE, MOMENT_KIND, MARKED_CUE, SECOND_SCENE, SCENE_LESSON_ONLY,
  // The scene's field descriptions and its other refusals.
  SETTING_DESCRIPTION, UNKNOWN_WORD_DESCRIPTION, LEARNER_LINE_AT_DESCRIPTION, SPEAKERS_DESCRIPTION, LINES_DESCRIPTION,
  NO_TYPED_TEXT, NO_LAST_ANSWER, UNKNOWN_WORD_CASE, fewLinesRefusal: fewLinesRefusal("${learnerLineAt}" as never),
  lateBubbleRefusal: lateBubbleRefusal("${learnerLineAt}" as never, "${i}" as never), unusedWordRefusal: unusedWordRefusal("${word}"),
  cueAnswerRefusal: cueAnswerRefusal("${i}" as never), noLearnerVoiceRefusal: noLearnerVoiceRefusal("${n}" as never),
  // The repository page: the pronunciation button's instruction text.
  PRONUNCIATION_INSTRUCTIONS,
  // The practice target, its refusals and the drill's target description.
  DRILL_TARGET_DESCRIPTION, PRACTICE_TARGET_DESCRIPTION, needsMeaningRefusal: needsMeaningRefusal("${i}" as never, "${form}"), meaningOnlyWithFormRefusal: meaningOnlyWithFormRefusal("${i}" as never),
  // The drill dialogue's refusal.
  dialogueTooLong: dialogueTooLong("${length}" as never),
  // The story_relay tool, its field descriptions and its refusals.
  story_relay: story.storyDefinition.tool.description, STORY_TARGET_DESCRIPTION: story.STORY_TARGET_DESCRIPTION, STORY_FORM_DESCRIPTION: story.STORY_FORM_DESCRIPTION,
  STORY_CUE_DESCRIPTION: story.STORY_CUE_DESCRIPTION, STORY_STORY_DESCRIPTION: story.STORY_STORY_DESCRIPTION, STORY_BY_DESCRIPTION: story.STORY_BY_DESCRIPTION,
  STORY_TEXT_DESCRIPTION: story.STORY_TEXT_DESCRIPTION, STORY_LINE_DESCRIPTION: story.STORY_LINE_DESCRIPTION, STORY_START_DESCRIPTION: story.STORY_START_DESCRIPTION,
  STORY_SUBMISSION_TEXT: story.STORY_SUBMISSION_TEXT, STORY_SUBMISSION_START: story.STORY_SUBMISSION_START, STORY_SUBMISSION_DONT_KNOW: story.STORY_SUBMISSION_DONT_KNOW,
  STORY_PRACTICE_ONLY: story.STORY_PRACTICE_ONLY, STORY_ONE_WORD: story.STORY_ONE_WORD, storyFormRefusal: story.storyFormRefusal("${next}"), storyOutRefusal: story.storyOutRefusal("${form}"),
  STORY_CUE_IS_WORD: story.STORY_CUE_IS_WORD, STORY_CUE_NOT_WORD: story.STORY_CUE_NOT_WORD, STORY_LINE_HAS_WORD: story.STORY_LINE_HAS_WORD, STORY_START_HAS_WORD: story.STORY_START_HAS_WORD,
  STORY_BROKEN: story.STORY_BROKEN, STORY_WRITE_SENTENCE: story.STORY_WRITE_SENTENCE,
  // Who wrote the added line.
  storyByRefusal: story.storyByRefusal("${by}", "${expected}"),
  // The hinge_reading tool, its field descriptions and its refusals.
  hinge_reading: hinge.hingeDefinition.tool.description, HINGE_TARGET_DESCRIPTION: hinge.HINGE_TARGET_DESCRIPTION, HINGE_LANGUAGE_DESCRIPTION: hinge.HINGE_LANGUAGE_DESCRIPTION,
  HINGE_TEXT_DESCRIPTION: hinge.HINGE_TEXT_DESCRIPTION, HINGE_W_DESCRIPTION: hinge.HINGE_W_DESCRIPTION, HINGE_PRONUNCIATION_DESCRIPTION: hinge.HINGE_PRONUNCIATION_DESCRIPTION,
  HINGE_MEANING_DESCRIPTION: hinge.HINGE_MEANING_DESCRIPTION, HINGE_QUESTIONS_DESCRIPTION: hinge.HINGE_QUESTIONS_DESCRIPTION, HINGE_SENTENCE_DESCRIPTION: hinge.HINGE_SENTENCE_DESCRIPTION,
  HINGE_QUESTION_DESCRIPTION: hinge.HINGE_QUESTION_DESCRIPTION, HINGE_OPTIONS_DESCRIPTION: hinge.HINGE_OPTIONS_DESCRIPTION, HINGE_LABEL_DESCRIPTION: hinge.HINGE_LABEL_DESCRIPTION,
  HINGE_STANDS_FOR_DESCRIPTION: hinge.HINGE_STANDS_FOR_DESCRIPTION, HINGE_CORRECT_DESCRIPTION: hinge.HINGE_CORRECT_DESCRIPTION,
  HINGE_SUBMISSION_QUESTION: hinge.HINGE_SUBMISSION_QUESTION, HINGE_SUBMISSION_CHOICE: hinge.HINGE_SUBMISSION_CHOICE, HINGE_SUBMISSION_TAPPED: hinge.HINGE_SUBMISSION_TAPPED,
  HINGE_SUBMISSION_DONT_KNOW: hinge.HINGE_SUBMISSION_DONT_KNOW, HINGE_PRACTICE_ONLY: hinge.HINGE_PRACTICE_ONLY, HINGE_COUNT: hinge.HINGE_COUNT, HINGE_TARGET_ORDER: hinge.HINGE_TARGET_ORDER,
  hingeReliableRefusal: hinge.hingeReliableRefusal("${n}" as never, "${word}"), hingeOnceRefusal: hinge.hingeOnceRefusal("${n}" as never, "${word}", "${s}" as never, "${k}" as never),
  hingeNotInSentenceRefusal: hinge.hingeNotInSentenceRefusal("${n}" as never, "${word}", "${s}" as never), hingeNoSentenceRefusal: hinge.hingeNoSentenceRefusal("${n}" as never, "${s}" as never),
  hingeStandsForRefusal: hinge.hingeStandsForRefusal("${n}" as never, "${label}", "${word}"), hingeRepeatRefusal: hinge.hingeRepeatRefusal("${n}" as never, "${label}", "${phrase}"),
  hingeSameLabelRefusal: hinge.hingeSameLabelRefusal("${n}" as never, "${i}" as never, "${label}"), hingeNoAnswerRefusal: hinge.hingeNoAnswerRefusal("${n}" as never, "${answer}"),
  hingeMeaningRefusal: hinge.hingeMeaningRefusal("${w}", "${s}" as never),
  HINGE_ANSWERED: hinge.HINGE_ANSWERED, HINGE_NOT_QUESTION: hinge.HINGE_NOT_QUESTION, HINGE_NOT_OPTION: hinge.HINGE_NOT_OPTION,
  // The quote of a tapped meaning.
  HINGE_TAP_QUOTE: schema.HINGE_TAP_QUOTE,
  // The dictogloss tool, its field descriptions and its refusals.
  dictogloss: dictogloss.dictoglossDefinition.tool.description, DICTOGLOSS_TARGET_DESCRIPTION: dictogloss.DICTOGLOSS_TARGET_DESCRIPTION,
  DICTOGLOSS_PASSAGE_DESCRIPTION: dictogloss.DICTOGLOSS_PASSAGE_DESCRIPTION, DICTOGLOSS_PASSAGE_TEXT_DESCRIPTION: dictogloss.DICTOGLOSS_PASSAGE_TEXT_DESCRIPTION,
  DICTOGLOSS_PASSAGE_LANGUAGE_DESCRIPTION: dictogloss.DICTOGLOSS_PASSAGE_LANGUAGE_DESCRIPTION,
  DICTOGLOSS_SUBMISSION_REBUILD: dictogloss.DICTOGLOSS_SUBMISSION_REBUILD, DICTOGLOSS_SUBMISSION_LISTENS: dictogloss.DICTOGLOSS_SUBMISSION_LISTENS,
  DICTOGLOSS_SUBMISSION_DONT_KNOW: dictogloss.DICTOGLOSS_SUBMISSION_DONT_KNOW,
  DICTOGLOSS_PRACTICE_ONLY: dictogloss.DICTOGLOSS_PRACTICE_ONLY, DICTOGLOSS_UNAVAILABLE: dictogloss.DICTOGLOSS_UNAVAILABLE, passageTooLong: dictogloss.passageTooLong("${n}" as never),
  notInPassageRefusal: dictogloss.notInPassageRefusal("${word}"), statementHoldsRefusal: dictogloss.statementHoldsRefusal("${sentence}"), DICTOGLOSS_SOLUTION: dictogloss.DICTOGLOSS_SOLUTION,
  DICTOGLOSS_AFTER_SECOND: dictogloss.DICTOGLOSS_AFTER_SECOND, DICTOGLOSS_TEXT_SHOWN: dictogloss.DICTOGLOSS_TEXT_SHOWN, DICTOGLOSS_WRITE: dictogloss.DICTOGLOSS_WRITE,
  // The refusals of said_another_way and the quote of a word left out of a rebuild.
  notRebuildRefusal: notRebuildRefusal("${i}" as never, "${id}"), idOrFormRefusal: idOrFormRefusal("${i}" as never), notJudgedRefusal: notJudgedRefusal("${i}" as never, "${word}"),
  saidQuoteRefusal: saidQuoteRefusal("${i}" as never, "${id}"), saidAndObservedRefusal: saidAndObservedRefusal("${at}", "${word}", "${id}"),
  DICTOGLOSS_LEFT_OUT_QUOTE: dictogloss.DICTOGLOSS_LEFT_OUT_QUOTE,
  // The pronunciation of a dictogloss or story target entry and its refusal.
  TARGET_PRONUNCIATION_DESCRIPTION, emptyPronunciationRefusal: emptyPronunciationRefusal("${i}" as never),
  // The named form, its descriptions and its refusal.
  APPEARS_AS_DESCRIPTION, APPEARS_AS_ASK, STORY_APPEARS_AS_DESCRIPTION: story.STORY_APPEARS_AS_DESCRIPTION, emptyAppearsAsRefusal: emptyAppearsAsRefusal("${i}" as never),
  // A dictogloss's named form not in the passage.
  notInPassageAsRefusal: dictogloss.notInPassageAsRefusal("${word}", "${form}"),
  // A hinge question's named form not in its sentence.
  hingeAsNotInSentenceRefusal: hinge.hingeAsNotInSentenceRefusal("${n}" as never, "${word}", "${form}", "${s}" as never),
  // The extractor's spelling mark on anything but a right written or spoken answer.
  spellingOnlyRightRefusal: spellingOnlyRightRefusal("${oat}"),
  // The resolver's instructions, locked from now on.
  RESOLVE_INSTRUCTIONS,
  // A dictogloss passage's word list, its description and its refusals.
  PASSAGE_WORDS_DESCRIPTION: dictogloss.PASSAGE_WORDS_DESCRIPTION, dictoglossWordsNeeded: dictogloss.dictoglossWordsNeeded("${language}"),
  PASSAGE_WORDS_REFUSAL: dictogloss.PASSAGE_WORDS_REFUSAL,
  // A story turn's word lists, their descriptions and their refusals.
  LINE_WORDS_DESCRIPTION: story.LINE_WORDS_DESCRIPTION, START_WORDS_DESCRIPTION: story.START_WORDS_DESCRIPTION, STORY_WORDS_DESCRIPTION: story.STORY_WORDS_DESCRIPTION,
  storyWordsNeeded: story.storyWordsNeeded("${field}"), storyWordsRefusal: story.storyWordsRefusal("${field}"),
  // A hinge token that is not one word or only punctuation.
  hingeManyWordsRefusal: hinge.hingeManyWordsRefusal("${s}" as never, "${w}"), hingeMixedRefusal: hinge.hingeMixedRefusal("${s}" as never, "${w}"),
  hingeNeitherRefusal: hinge.hingeNeitherRefusal("${s}" as never, "${w}"),
  // The copy before an upgrade could not be made.
  // Several saved meanings in the hinge tap.
  MEANINGS_JOIN,
  // A form that fits more than one saved item.
  manyFitsNewRefusal: manyFitsNewRefusal("${i}" as never, "${form}", "${list}"),
  // "new" on a practice target entry and a hinge token, and its refusals.
  NEW_DESCRIPTION, HINGE_NEW_DESCRIPTION: hinge.HINGE_NEW_DESCRIPTION, alreadySavedRefusal: alreadySavedRefusal("${i}" as never, "${form}", "${list}"),
  newOnlyWithMeaningRefusal: newOnlyWithMeaningRefusal("${i}" as never), notSavedNewRefusal: notSavedNewRefusal("${i}" as never, "${form}"),
  hingeNotSavedNewRefusal: hinge.hingeNotSavedNewRefusal("${s}" as never, "${w}"),
  // The shared examples of what a word is, in the extractor and the resolver.
  WORD_TEST,
  // The typed task's and the correction scene's target descriptions.
  TYPED_TARGET_DESCRIPTION: (typedQuestionSchema.properties.target as { description: string }).description,
  SCENE_TARGET_DESCRIPTION: (sceneQuestionSchema.properties.target as { description: string }).description,
};
const HASHES: Record<string, string> = {
  TOOL_NOTE: "d39699335847cba8d66b32e3c4ac6897e81db38472b7032e626b3f79a20a473b",
  LOOKUP_DESCRIPTION: "3e3740f9f7b300e6e4d42a84e50b1755ddedec2d67eeef62060548f48b6fd557",
  DUE_DESCRIPTION: "56e7a7df570dcfe0de5b9b70b932e7162a3abc3c3931418fc44b516487b6686e",
  conclude_question: "e02dbf586d72b9a3c95d7c1bd2ffefb57cbcec5a78469ceeadcb2ba049d2f713", MODEL_SOLUTION_DESCRIPTION: "4935b129910fc5c5663f3c8b6df1cbe9ef24009022092ef0a5f00e405603eb51",
  PRACTICE_NOTE: "903c4156c6de5c3b4c15fb54c49d7de393c7c27b6e56fa69e6c7540f942b9b23",
  PROBER_NOTE: "2708141b2dbcad8b8c83821323cc98435784049d4e98ffa064c83be82b465cb5",
  TARGET_DESCRIPTION: "8ff1eecdba099a27593e92e9fd839c8b3bef18ad9fa73488402bdd32e85a2893",
  drill: "ee476d72a2049bf00fc5e2cf6bcb98208d69019872d231224df1b18edca6eb83",
  HEAR_DRILL_UNAVAILABLE: "12a3c185bd845f8eb0bad5f604b3e9610d4db17834c0b8ba90a9f5c9858b3ac4",
  DRILL_DIALOGUE_UNAVAILABLE: "3dcdc3b0028f1b03a021f7f6040b8cf63e2fc1fe51bedc48c9fe38b4d5485284",
  drillAudioInstructions: "e5afdc44d743be33fae624554994c233e93b30932297645584d3605854c137e2",
  listening_probe: "82122b32bec337f445dbc846b24ff419dfe663c4bfa7a4b961f4267750985ac2",
  listening_question: "c1459240a7cc2aef3f49118a5b9898aaf16d634b2dbbabcb377934f059ce543c",
  listening_prediction: "ab83fcf6f97b214e4d1d3756afc43eef60c747fcb0fcb71ccb0bf1fc92d2332d",
  listeningInstructions: "3b7860624e8b87edba4bd136ae490105563ca47c1a7d767ffce291be0eff6a90",
  dialogue_probe: "3fa8ec68809c8cb918de95c49aa84db5abb26d9f5c8495cf96bdd24f7db52b42",
  dialogue_question: "42d92d4e6434741d60a7e0d8681c7a354dea0a1f7857a52aad055409debbdf67",
  dialogue_prediction: "11ffe7dbc54c60530b51c3c17f53e552e52f2a713e96cf580842e99f8d2f4998",
  dialogueInstructions: "406ab7041d0e044b42b31783f521dc7ac30245daedb2b8594e332244dbbd6156",
  typed_probe: "62716e7c9d8032244298b450b750a0a0a8f671d7c27888bf0f81b2472d1b137c",
  typed_question: "dafe19396cd0c0ca7cd55e7853e34290325bcdc70da1a5ad2112e1d9ee00e51f",
  lesson_summary: "d4eb38b31d882a4e30961bcd390290560b2d3638e4d5a819df6121a8aa7a0b31",
  unreachedRefusal: "8484c1a65b05abc5ba82d8868205ee797c0b7ee5b2f012129bee56ae386599e4",
  SECOND_CARD: "f68af8387b293b4f651a6d45ba4605d5d2f7f0a0d08cd0e791b169c383fd6e40",
  EXTRACT_INSTRUCTIONS: "a98990f576b5299f85f331734e00eb395ad87c09a7c37beaf3b76808897321cb",
  ASSESS_INSTRUCTIONS: "d68b95f0419f2d56134cc66e872c39c0f113cba3803f7dc81d11bdc7399fbe29",
  correction_scene: "1412087e3a3b5bdf95757a0e839d41139cc84fc4d94c98a66b71353cc3f369b9",
  sceneInstructions: "e78b092d2632a496112b472f39902d5cb68e02085ca6d6a182c705eb6988f2ac",
  misquoteRefusal: "d1ae8b1a67d30b01d585de052f93a0ae5c9310da45281a68afa7b7f95f56a0f8",
  awkwardRefusal: "b58eb996a752036181bf484a6281e17139a940d8d9209763b5772a03de1f0334",
  naturalRefusal: "dd568327bf619f4d185e7cfc6cd349905e41caf84b43e1647b0ada79dfcc1313",
  ONE_NATURAL_LINE: "6f19668c79811218a007008ddf76b9e44f24942a56e9ecf0bd6e9132d9bcc549",
  MOMENT_KIND: "5a0c67192ff850f6c8cb7cecb452a6f2fb854c4557ca77c225b4315e44da8a8f",
  MARKED_CUE: "ef5f43cb4664ace4412ad236c730044689ffecaf26f13c1e084c8900ff62c53c",
  SECOND_SCENE: "99ce21878922cbaabaa1f4874da6752b7e09206962279f969cc2376783ce7ff3",
  SCENE_LESSON_ONLY: "f0f79db65fe1198b0315d2ee1f383f52752d99464eefe3360df7e99a92dd79bf",
  SETTING_DESCRIPTION: "f060c2f325bd4c95b34e1990a141629982d5e45c45c1a8dd38263949d1952033",
  UNKNOWN_WORD_DESCRIPTION: "e597ae2161aa3a332a8f15cccc14b8910db38423f554a3cf02238629c607b285",
  LEARNER_LINE_AT_DESCRIPTION: "7a4905bb6dd2b6d4f78018fead75cb7dd15390f131c604029a6cca1661512151",
  SPEAKERS_DESCRIPTION: "725222d7f049c155a14ad11af6ebd4610ced19816f4052f41ed3a673c9ecd622",
  LINES_DESCRIPTION: "a57cb61de91aff2f42960e027014d647851afe0b8488759b0db54e5b49c9f742",
  NO_TYPED_TEXT: "8c455bf5b536a6280359a6a6405ef5faac117b47be8be6ed7453b50417421b6f",
  NO_LAST_ANSWER: "947bc78b480f52de3bc0e273948653748d015ed39c7d1507dbac117df8152fb4",
  UNKNOWN_WORD_CASE: "280119ff984464800744da3e88ef9b3bbd32dc75525b120d5844d3f3508769b8",
  fewLinesRefusal: "c9bb35724cb5f07e4ca5841ccdd14311f1e3cef2d7ce2483580aade37282bfdf",
  lateBubbleRefusal: "c4c78b6e202ca8bdffa39be871ecaeafcfcc062dafbce9ab115ebc470172cc58",
  unusedWordRefusal: "124a2725b87b0f974ec196f3724f01940ce8e90c546a2b1e4c8de8257da6a8bd",
  cueAnswerRefusal: "e6c0f127326d525f35ac9dbc7109246a76c41cdb005468fa43fd2a5ae216a892",
  noLearnerVoiceRefusal: "044360f447fd38a72d1f3aa0c429f983652121a2685f7845eb5d4b92665874f5",
  PRONUNCIATION_INSTRUCTIONS: "d8422bc26c2e11004deda33f7c5d3fb1aec7d3ee05e2288582265910114ad532",
  DRILL_TARGET_DESCRIPTION: "3cfb0dcdbf3164b6077ecde49acaec26668b81b91bfc9e1560c87996b60c9999",
  PRACTICE_TARGET_DESCRIPTION: "79457647de7bdf5e900a2a5dcacb0e76160c8647aab16adf99fee1f129325633",
  needsMeaningRefusal: "77c4bd58dd464003e2bb66b107d45d97c34178dd6ac17047f7fd1e634f6396c7",
  meaningOnlyWithFormRefusal: "4c79473673b0cebcb3a6b64e4a0da369e5a951d40969929a49aba68b79648797",
  dialogueTooLong: "a42399dc2c305316f97a92179f9b552d4da6452ec1ecc989c6908fe26dfa2152",
  story_relay: "de4f31b49ad6e52fb0850a8b1373883eac50b1585655351d1c0fc2b353b7039f",
  STORY_TARGET_DESCRIPTION: "ba38653395180f120cd68ac162c6a4ecd9fd99bdab2e0f41ba529a4620913b1d",
  STORY_FORM_DESCRIPTION: "f6958ed5c510964102f79bfda7a45c1df53b9d0690ef5f08683fa503e2ba7fe8",
  STORY_CUE_DESCRIPTION: "b72a7270fdcbaa61bd812ff5242caf88b5029c9a0bc21182fd34cca034b4e810",
  STORY_STORY_DESCRIPTION: "5a1cc40547ad3762eb69aaa7af0c06aef2c9a0d76c59ce79465f0d4c23572349",
  STORY_BY_DESCRIPTION: "55a362c2494ca55b72d568e0c9d89b9347b018b6385f5c972b03bcb8ca152c91",
  STORY_TEXT_DESCRIPTION: "36716106c2e8f961368b4824d62e27d05d37cfdc9a0778a71b5bbb39f6a956f6",
  STORY_LINE_DESCRIPTION: "ad69761ff7cb5728322e7994601d50991403637159a2059a4453b0eed83bb092",
  STORY_START_DESCRIPTION: "a78fe65f07b782333bacc5f10f9fceb91293ddcd7ffbdd23ae4e3aee2a16c77a",
  STORY_SUBMISSION_TEXT: "4a90052d1b91a4a2775932c443af2442e99d9891e60d3bf0d4b2938eb3eb8f72",
  STORY_SUBMISSION_START: "d8bcf7f8ddf4f76b26e7ba3258a59fb60a240f762e61389a342b6d0b8dea61a1",
  STORY_SUBMISSION_DONT_KNOW: "8a6926438099856492c8116a6e60211f55bdfba072cb4720921005ebf1f7c256",
  STORY_PRACTICE_ONLY: "a3be392bfb6bcb20c13bfab90a086aee76fae1059d80ceadfad3eda551004dcf",
  STORY_ONE_WORD: "660450fc6c53c2dc80624451e185d91a36ed77b8fe1885d8f5cd7a28f65b18fa",
  storyFormRefusal: "da2a5c472e49e57deb84ecfb5f1df29fe41d850865748955843a79994f0f027c",
  storyOutRefusal: "c4122b977aa1cd3ee544087e16d525f6e12d12ce4fd1dfd1cfc9eb8f517bb89b",
  STORY_CUE_IS_WORD: "4cfe9d22b0ea765e6ed635be56805e806ecfa5a80af86d9bc429486e5c967faf",
  STORY_CUE_NOT_WORD: "ae65f405b45f2bad7ca6f27c0fbafed99d1468ec5ce0867180a0ca5c4d01e9d0",
  STORY_LINE_HAS_WORD: "2b1521960225531b61ba5f35240e070406fa6f9bd9059f5387a947c2372a079d",
  STORY_START_HAS_WORD: "04254abe861ea7f3d4d390eac9cc4f80426b96609099b647e70fa2db58b98a96",
  STORY_BROKEN: "27e370131af39eec77c0c91999c2a854e47adfc233fa562b52267b378b6d36ad",
  storyByRefusal: "c6e9f5c826108e2340a6d3ac027a3176b4b931aa4b66e3ff48ccf4e05f0c5cfc",
  STORY_WRITE_SENTENCE: "34e5ac6b9953f1da6c4e41187fb500e9c8bc94e8c19779d770cf746ce77f21d8",
  hinge_reading: "a204742c42b4b12c27604e535d47e44ac3b090b502589f4a462fa1494e1d25dc",
  HINGE_TARGET_DESCRIPTION: "6f980d7cfebef71fd4588902287c6ec510c8dffb3fc119bd229d3420e328134f",
  HINGE_LANGUAGE_DESCRIPTION: "fa26b92f355496dd3223260bc472eaf4f3c7d64b128f9261959d1cbc6db8d56a",
  HINGE_TEXT_DESCRIPTION: "7af7b7399df0929993a52fde85ab0425f41073dd114e4f9f4e84d201d4343e6b",
  HINGE_W_DESCRIPTION: "1270c1ad520c276ceb09be6e76d98240b906041b1b201bd1f8c946b9fee9e6e8",
  HINGE_PRONUNCIATION_DESCRIPTION: "21c616dc27169884b6f7db53328ebe8d0c3001864fc555b9d637b683b3af290c",
  HINGE_MEANING_DESCRIPTION: "5cb4d6869c5d8af15f814189dfb308d36d0cfb0ae255e220161aa486799c033b",
  HINGE_QUESTIONS_DESCRIPTION: "a4956b52cd2cd4a50cb7b7574c267c55c683da14691c767ecde78c9a9bb1e9ac",
  HINGE_SENTENCE_DESCRIPTION: "ea79253417353e85817662a20435765410bf7149e51232372364f4e98228439a",
  HINGE_QUESTION_DESCRIPTION: "cfd9875790181642b55a989f6193018fa2a682d491c651443381da20951dd231",
  HINGE_OPTIONS_DESCRIPTION: "cf259c36d31f68419227e8655218a8d42b991247c64c99f46d1edf9ef2ac6831",
  HINGE_LABEL_DESCRIPTION: "355f88b810ae8396abbdacf77b60ac2e74130a1d2b16c53cb8745c49d5aac1b8",
  HINGE_STANDS_FOR_DESCRIPTION: "221ab11bdabb7a417035f243e79b98fcf230ae4177453db1243da30d3d4a8a65",
  HINGE_CORRECT_DESCRIPTION: "79f5ac363c6ce26ca0e900ce75b120b39c43db3df3234b5a759c7ff2096c5ee2",
  HINGE_SUBMISSION_QUESTION: "b194da1baddeaa6dadddf54cc881deaf2dda01f7a1b821222d517a94181c930b",
  HINGE_SUBMISSION_CHOICE: "3dda0265cefec73573a5350f63f521a2d7cf2ea15ed13d531543c1072687b3f2",
  HINGE_SUBMISSION_TAPPED: "1937fe2c33e9874cd3e0e935b7707107c81972f2c36b67945c0f8fc7c8dae31c",
  HINGE_SUBMISSION_DONT_KNOW: "8a6926438099856492c8116a6e60211f55bdfba072cb4720921005ebf1f7c256",
  HINGE_PRACTICE_ONLY: "dcb286473fd802b9b94453ff5cf84775d700c5b83f6082131e18577b5a562b64",
  HINGE_COUNT: "2685f88ac19e671435f95e68db7a2239d237cf02e0074edc9ef6dd6bc9d06cee",
  HINGE_TARGET_ORDER: "c28abbca0d338b8cdb34e5c8595605b225ef3dc9b3b31571a6d04635789cf6e6",
  hingeReliableRefusal: "0466f0734784219e5c8f972e4fae55a31eb716dfeb28c2362e04897878db8543",
  hingeOnceRefusal: "dc7b737963557afeb39494212c0b67c00401d81ca25f74d0ad836de9f0f76731",
  hingeNotInSentenceRefusal: "494d868cc2536117f2df9bbd3ced20654ee15490797cccf79f2168dc625186f0",
  hingeNoSentenceRefusal: "d9823c999d3d4ef910aeea4d114851dd5ce4103e6a7c76d96c30589025218a0d",
  hingeStandsForRefusal: "63db875d1db0665e3a4285c927443cb58c94982283c32f1689baaba84937ff32",
  hingeRepeatRefusal: "36bc805223ef2e48a5fe68fd529c6717b01d9f0f002af769e6dbc433de819ec9",
  hingeSameLabelRefusal: "c0b2841aece90c913e5d40a38992497efded02fb3a9c87ba390dc600605bed93",
  hingeNoAnswerRefusal: "e66c22c44dda38a1dbf56296769ce005bde8c64075ffa960f78751c4f825ea8f",
  hingeMeaningRefusal: "f9255ef93e3385321d16437ca0ff8891aa9e23d1dcc21f92e91fde51d2d0f419",
  HINGE_ANSWERED: "d0b47001259db6a68f09bda2ed6df94af70ff9341716fbbc982940c7dfd917dd",
  HINGE_NOT_QUESTION: "92d257f24b8b6f2b99ac48722f0cd60e6b188c9848c388e31a54bfbf1ed8c0d4",
  HINGE_NOT_OPTION: "d7bce2b0229be32726d532210dfa7e60f22f1740dec89aacce884c26bea3a3ed",
  HINGE_TAP_QUOTE: "e3e638c54979eb53521536299edeb28edb49e99c5ff03e917c475fa60ab33841",
  dictogloss: "2a2f29ba920f2970cc24d9337a3050e1dfc18cf91c72e043511ad45136a7907f",
  DICTOGLOSS_TARGET_DESCRIPTION: "c30757f0287753152d7a20cecd8f4e4c54fac06a9fa7689739535da6eb1d09ed",
  DICTOGLOSS_PASSAGE_DESCRIPTION: "1894972a4dbedb58d9ca502e3a10ddbcdc2c0c028e1a2c70c712b8e74bbbf699",
  DICTOGLOSS_PASSAGE_TEXT_DESCRIPTION: "e5b5263667f259639086a1da69e74dca174c4db7a4ca1600d4fc3a67d0f5b3aa",
  DICTOGLOSS_PASSAGE_LANGUAGE_DESCRIPTION: "7c862805577b6b3a6c156d018d6c6ac99c032df70b0c2c577b881da9b1c1d036",
  DICTOGLOSS_SUBMISSION_REBUILD: "3abada14a577dfe2faec39e39cb991a33bd13d3ac45652acba34e2aba633d947",
  DICTOGLOSS_SUBMISSION_LISTENS: "1838d5f687241750584b8e4cb41a4c618f30449c3bd6db794a95886e45c001f6",
  DICTOGLOSS_SUBMISSION_DONT_KNOW: "8a6926438099856492c8116a6e60211f55bdfba072cb4720921005ebf1f7c256",
  DICTOGLOSS_PRACTICE_ONLY: "cfbd53162a28dc0f04e03237162126718c7ff13efe734b4ecb7c5072b8de4f56",
  DICTOGLOSS_UNAVAILABLE: "9fc60353888ada28ebcd4706dad48e65326c96ec4a6dc3f52290c906cd5e2049",
  passageTooLong: "df63873a63c3067d75480b4d03cf580a268dc6565415249d1b08c73f332df9c7",
  notInPassageRefusal: "16f77ce2b26f6ed1dae50b9517aa3934d03f62b16b795f71dd48b14524007c4a",
  statementHoldsRefusal: "faf92f97d2453461dab08ec526732b272042c004c957929c250396919328dbff",
  DICTOGLOSS_SOLUTION: "d3cf1725104312bae3bfab27b82d21472ddd19d81f9d3f879494ec41d6c9e6ba",
  DICTOGLOSS_AFTER_SECOND: "eec189e34cced63948bb1858537db129df231e36d04fc8d7395b69dacffe3f9c",
  DICTOGLOSS_TEXT_SHOWN: "33b009175192ac22c160a77fdd0232f3841d08a86bff3365490b0ca1e449d552",
  DICTOGLOSS_WRITE: "cc3481aa92cda6fe2034acc1f756a0637821072f8ad4082bac0f941dd7474bca",
  notRebuildRefusal: "874a19ee8f1813644a4caf7a380a81f6eb49faffcfb42f052bf87acda1b759ae",
  idOrFormRefusal: "0252b809bffde3f363c54c520e65d046f9a71d4b744557a593133da86924846d",
  notJudgedRefusal: "ab90c428d3e04e845870e462e30905481b614b0af61e9e0010d52bc34cb54fe2",
  saidQuoteRefusal: "0dbb23923dd3133aac86293221fb5c12578cd5b2a0e667cd56b95f6204c180bc",
  saidAndObservedRefusal: "fbc422deacd83a7016404dce8e02083a773910566c4ab775c74853fda94d287a",
  DICTOGLOSS_LEFT_OUT_QUOTE: "cef0841ca43adf9524972cd10e3467a7c3e5186489afdf296381985bae06da72",
  TARGET_PRONUNCIATION_DESCRIPTION: "beae98addfe877329847e7c76882b3881dd3541017450dffa0391bd5bdaab1ab",
  emptyPronunciationRefusal: "d2d83abc6e5a66b88bf7a15381bd6da58c4257aee5917c41622880fe9f60f8a3",
  APPEARS_AS_DESCRIPTION: "53b15d41a9436e5264f6f2c11a9dc7a267479fdf0d4b323cc8af807f0c0cd613",
  APPEARS_AS_ASK: "4ec1e2da393d09c7332433b7f0502755bbc83caa2bf488d91ca5f7224f6220af",
  STORY_APPEARS_AS_DESCRIPTION: "71d29760752089cce407159aae1933600d46f24b1a974d03bdf43394874474a5",
  emptyAppearsAsRefusal: "1b65688dd6f2b5e83aecaa702bac4d4be3544e408265bb185ce51ae56de341a9",
  notInPassageAsRefusal: "8704622928c378491a48e46213fa713cdab9c4876981d62b932b91dff2b27c69",
  hingeAsNotInSentenceRefusal: "0d50f8d69aa1aa8ca26bbdbbd378ef2ccb248e5bd62a10107aa776b81f8c3d4c",
  spellingOnlyRightRefusal: "8cf58651b1e1387149d1f9a96fc96b31695cf32f9a35cbfb85e21f0dc7b295d7",
  RESOLVE_INSTRUCTIONS: "f2565220af959b6b8daacfa7c6eed01dae7b79bc43f6858c52ac8ff0d9cbed5f",
  PASSAGE_WORDS_DESCRIPTION: "0d3b839a7c2e25c7de81542c0e9c8382c8bf0ce9fd09022f6a3d83d9cb013a09",
  dictoglossWordsNeeded: "889b339b403881ea26f0af984e79fc429a57996a1d6f8cfda38c0af5a4a8808f",
  PASSAGE_WORDS_REFUSAL: "1144d50194e59b6ba081cd1e7810d791fb988c68db9dc8fc8b86181a9275c827",
  LINE_WORDS_DESCRIPTION: "6d65ce7e99923b170913ccfff289c92cdb32610863e5629664bb8450ce2997fe",
  START_WORDS_DESCRIPTION: "568dfbde052dcf6d96fa17bd2a5373814c4c131cf7653bd5e2efa5e1f6d4d901",
  STORY_WORDS_DESCRIPTION: "228d81c869d2af96ac7ed13e09ab0d451a2525b598860c171244bf7f4aca1335",
  storyWordsNeeded: "2c79ad69a6a61ee59a81785cae789b5762ef288a69fe0fc9c36aecf61c504aa7",
  storyWordsRefusal: "4a049061d95f77336e16ca33ad6b930f27fe7ed30dc35fd3bb34de37fb61c554",
  hingeManyWordsRefusal: "463671c701398de98f39ad5c260bd5ff884703ec35702a7a49894715b5ee564a",
  hingeMixedRefusal: "d0d74880c959e3f09201c121a8d8de58981b806d9503c86fcea98f5e3c232c1f",
  hingeNeitherRefusal: "944abc6b07146ca2bea5196fb807f462aa2da805a7cb4e86e8266263033d3cd3",
  MEANINGS_JOIN: "005e1574a2b5c816304606c9672c7c18a7f1b343917e36fc1ed596dd80984650",
  manyFitsNewRefusal: "01200a0f06bee0fdae4ce450976aaea36d641bda29471a5319f76ee41bedaf9c",
  NEW_DESCRIPTION: "cce3f5f3dac34b25d2314306d320ea1bc13b71d44952860a24149f70cbb7a90b",
  HINGE_NEW_DESCRIPTION: "aebdb2b7f93c6b13fd1edf99d983f10874b723a09f742a1f9bde95877ba1daa3",
  alreadySavedRefusal: "a78c981a4e1edcf5e4ee72b4ec3b377cc01aae44172e726573a90e5540a7f847",
  newOnlyWithMeaningRefusal: "7b44f75b70affa1c85084f73a39a2841426afeaeca782ecd8ea64004bf2d71cf",
  notSavedNewRefusal: "42ca55b71443c5f71ab48e3509302f67727d813c81a181229ced5bb585b04179",
  hingeNotSavedNewRefusal: "323f16def2c4c269422e979876ebc0e01c42431533a876bc9b81c6f72ffddeaf",
  choice_probe: "35f7871c645bb9fe60f3df11a7599348c45f0233b3a87f966b5d1f0bde6b7438",
  choice_question: "dde99f5cba4d6e659f86421c55b47d68fbe792c68a4a75be250ac76155bcc259",
  CHOICE_LESSON_ONLY: "ff97995ca8dae7400b576f891b1b5dc26b97da34e284ea24143cb587d1a24f64",
  choice_prediction: "fb1a8be12d156fd52446af6a22fec924b7da1e021ef57fc2b41ebd82b25bda24",
  WORD_TEST: "1c1fa9e2c3f7126dcef8dbd28c61b3c4e63f2d388a589ba2094c41308d5586d7",
  TYPED_TARGET_DESCRIPTION: "7b8fc832d668c6a541b13d15f7d3dd1d04dbdfc05d84841ce3e1a3f1e66b6efb",
  SCENE_TARGET_DESCRIPTION: "97cc64dfe42aa356e0e8a63f27eea44a6bb4e69cdbd4fdfd5d38c4616ae971cc",
};

it("keeps every model-facing code string equal to its pinned hash", () => {
  assert.deepEqual(Object.keys(CODE_STRINGS).sort(), Object.keys(HASHES).sort());
  for (const [name, text] of Object.entries(CODE_STRINGS)) assert.equal(createHash("sha256").update(text, "utf8").digest("hex"), HASHES[name], name);
});
