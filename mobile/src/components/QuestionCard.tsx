import { useState } from "react";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { Check, Mic, Square } from "lucide-react-native";
import type { AnswerFields, PendingQuestion } from "../lib/contracts";
import { toggleValue } from "../lib/session-state";
import { useDictation } from "../state/useDictation";
import { useDraft } from "../state/useDraft";
import { colors, fonts, ui } from "../theme";
import { Button, IconButton } from "./Controls";
import { Prose } from "./Prose";

export function QuestionCard({
  question,
  scope,
  persistentDraft = true,
  disabled,
  submitting,
  onAnswer,
  onSkip,
}: {
  question: PendingQuestion;
  scope: string;
  persistentDraft?: boolean;
  disabled: boolean;
  submitting: boolean;
  onAnswer: (fields: AnswerFields) => Promise<boolean>;
  onSkip: () => void;
}) {
  const [values, setValues] = useState<string[]>([]);
  const [dontKnow, setDontKnow] = useState(false);
  const [otherSelected, setOtherSelected] = useState(false);
  const [other, setOther] = useState("");
  const [thinking, setThinking] = useState("");
  const [confidence, setConfidence] = useState(50);
  const answer = useDraft(
    `${scope}.question.${question.toolCallId}.${question.occurrence?.messageId ?? ""}`,
    persistentDraft,
  );
  const changeAnswer = (text: string) => {
    answer.change(text);
    if (text.trim()) setDontKnow(false);
  };
  const dictation = useDictation(answer.text, changeAnswer);
  const valid =
    dontKnow ||
    (question.mode === "text"
      ? !!answer.text.trim()
      : values.length > 0 || (otherSelected && !!other.trim()));
  const submit = async () => {
    dictation.stop();
    const text = answer.text;
    const accepted = await onAnswer({
      dontKnow,
      ...(dontKnow
        ? {}
        : {
            values,
            text: text.trim() || undefined,
            other: otherSelected ? other.trim() : undefined,
            confidence: question.kind === "quiz" ? confidence : undefined,
          }),
      thinking: thinking.trim() || undefined,
    });
    if (accepted) answer.clearSent(text);
  };
  return (
    <View testID="pending-question" style={styles.card}>
      <Text style={ui.subtitle}>
        {question.kind === "quiz"
          ? "CHECK YOUR UNDERSTANDING"
          : question.kind === "explain"
            ? "IN YOUR OWN WORDS"
            : "A QUESTION FOR YOU"}
      </Text>
      <Prose text={question.question} />
      {question.context && (
        <Text
          style={[
            ui.prose,
            { color: colors.muted, fontSize: 16, marginBottom: 16 },
          ]}
        >
          {question.context}
        </Text>
      )}
      {question.mode === "multi-select" && (
        <Text
          style={[
            ui.mono,
            { fontSize: 11, color: colors.muted, marginBottom: 12 },
          ]}
        >
          Choose all that apply
        </Text>
      )}
      {question.mode !== "text" ? (
        <View style={{ gap: 9 }}>
          {question.options.map((option, index) => {
            const selected = values.includes(option.value);
            return (
              <Pressable
                key={option.value}
                accessibilityRole="checkbox"
                accessibilityState={{ checked: selected, disabled }}
                accessibilityLabel={option.label}
                testID={`question-option-${index}`}
                disabled={disabled || submitting}
                onPress={() => {
                  setDontKnow(false);
                  setValues(
                    toggleValue(
                      values,
                      option.value,
                      question.mode === "multi-select",
                    ),
                  );
                  if (question.mode !== "multi-select") setOtherSelected(false);
                }}
                style={[styles.option, selected && styles.selected]}
              >
                <View
                  style={[
                    styles.check,
                    question.mode === "single-select" && { borderRadius: 10 },
                    selected && { backgroundColor: colors.text },
                  ]}
                >
                  {selected && (
                    <Check
                      size={12}
                      color={colors.background}
                      strokeWidth={2.5}
                    />
                  )}
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={[ui.prose, { fontSize: 18, lineHeight: 24 }]}>
                    {option.label}
                  </Text>
                  {option.description && (
                    <Text
                      style={[
                        ui.prose,
                        { color: colors.muted, fontSize: 15, lineHeight: 21 },
                      ]}
                    >
                      {option.description}
                    </Text>
                  )}
                </View>
              </Pressable>
            );
          })}
          {question.kind === "ask" && (
            <>
              <Pressable
                accessibilityRole="checkbox"
                accessibilityState={{ checked: otherSelected }}
                onPress={() => {
                  setOtherSelected(!otherSelected);
                  setDontKnow(false);
                  if (question.mode !== "multi-select") setValues([]);
                }}
                disabled={disabled || submitting}
                style={[styles.option, otherSelected && styles.selected]}
              >
                <View
                  style={[
                    styles.check,
                    otherSelected && { backgroundColor: colors.text },
                  ]}
                />
                <Text style={ui.prose}>Something else</Text>
              </Pressable>
              {otherSelected && (
                <TextInput
                  accessibilityLabel="Your other answer"
                  value={other}
                  onChangeText={setOther}
                  multiline
                  style={ui.input}
                  placeholder="Tell me…"
                  placeholderTextColor={colors.faint}
                />
              )}
            </>
          )}
        </View>
      ) : (
        <View style={styles.freeAnswer}>
          <TextInput
            testID="question-answer-input"
            accessibilityLabel="Your answer"
            multiline
            value={answer.text}
            onChangeText={changeAnswer}
            editable={
              !disabled && !submitting && !dictation.listening && answer.ready
            }
            placeholder="Put it in your own words…"
            placeholderTextColor={colors.faint}
            style={[
              ui.prose,
              { minHeight: 100, padding: 12, textAlignVertical: "top" },
            ]}
          />
          <View style={{ alignItems: "flex-end" }}>
            <IconButton
              icon={dictation.listening ? Square : Mic}
              label={dictation.listening ? "Stop dictation" : "Dictate answer"}
              disabled={disabled || submitting}
              active={dictation.listening}
              onPress={() => void dictation.toggle()}
            />
          </View>
        </View>
      )}
      {question.kind !== "ask" && (
        <Pressable
          disabled={disabled || submitting}
          accessibilityRole="checkbox"
          accessibilityState={{ checked: dontKnow }}
          testID="question-dont-know"
          onPress={() => {
            setDontKnow(!dontKnow);
            setValues([]);
          }}
          style={[
            styles.option,
            { marginTop: 10 },
            dontKnow && styles.selected,
          ]}
        >
          <View
            style={[styles.check, dontKnow && { backgroundColor: colors.text }]}
          />
          <Text style={[ui.prose, { fontSize: 17 }]}>I don’t know yet</Text>
        </Pressable>
      )}
      {!dontKnow && question.kind === "quiz" && values.length > 0 && (
        <View style={{ marginTop: 22 }}>
          <Text style={[ui.subtitle, { fontSize: 10, letterSpacing: 0.8 }]}>
            HOW CONFIDENT ARE YOU?
          </Text>
          <View style={[ui.row, { gap: 5, marginTop: 10 }]}>
            {[0, 30, 50, 70, 90, 100].map((value) => (
              <Pressable
                key={value}
                accessibilityRole="button"
                accessibilityLabel={`${value}% confident`}
                accessibilityState={{ selected: confidence === value }}
                onPress={() => setConfidence(value)}
                style={[
                  styles.confidence,
                  confidence === value && { backgroundColor: colors.text },
                ]}
              >
                <Text
                  style={[
                    ui.mono,
                    {
                      fontSize: 11,
                      color:
                        confidence === value ? colors.background : colors.muted,
                    },
                  ]}
                >
                  {value}
                </Text>
              </Pressable>
            ))}
          </View>
        </View>
      )}
      <TextInput
        accessibilityLabel="Your reasoning, optional"
        value={thinking}
        onChangeText={setThinking}
        editable={!disabled && !submitting}
        multiline
        placeholder="Your reasoning (optional)…"
        placeholderTextColor={colors.faint}
        style={[
          ui.input,
          {
            marginTop: 18,
            minHeight: 60,
            fontFamily: fonts.prose,
            fontSize: 17,
          },
        ]}
      />
      <Button
        testID="submit-answer-button"
        onPress={() => void submit()}
        disabled={disabled || !valid}
        busy={submitting}
        style={{ marginTop: 18 }}
      >
        Submit answer
      </Button>
      <Pressable
        accessibilityRole="button"
        disabled={disabled || submitting}
        onPress={onSkip}
        style={{
          minHeight: 44,
          justifyContent: "center",
          alignItems: "center",
          marginTop: 6,
        }}
      >
        <Text style={[ui.mono, { fontSize: 11, color: colors.muted }]}>
          Skip this question
        </Text>
      </Pressable>
    </View>
  );
}
const styles = StyleSheet.create({
  card: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 16,
    padding: 18,
    marginTop: 12,
    backgroundColor: colors.surface,
  },
  option: {
    flexDirection: "row",
    alignItems: "center",
    gap: 11,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 10,
    padding: 13,
    minHeight: 52,
  },
  selected: { borderColor: colors.text, backgroundColor: "#242424" },
  check: {
    width: 18,
    height: 18,
    borderWidth: 1,
    borderColor: colors.muted,
    borderRadius: 4,
    justifyContent: "center",
    alignItems: "center",
  },
  freeAnswer: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 10,
    backgroundColor: colors.background,
  },
  confidence: {
    flex: 1,
    minHeight: 40,
    justifyContent: "center",
    alignItems: "center",
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 8,
  },
});
