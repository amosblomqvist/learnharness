import { StyleSheet, Text, View } from "react-native";
import type { MobileMessage, MessagePart } from "../lib/contracts";
import { colors, ui } from "../theme";
import { Prose } from "./Prose";

export function TranscriptMessage({ message }: { message: MobileMessage }) {
  return (
    <View style={message.role === "user" ? styles.user : styles.assistant}>
      <Text style={[ui.subtitle, { fontSize: 10, marginBottom: 7 }]}>
        {message.role === "user" ? "YOU" : "LEARNHARNESS"}
      </Text>
      {message.parts.map((part, index) => (
        <Part key={index} part={part} />
      ))}
    </View>
  );
}
function Part({ part }: { part: MessagePart }) {
  if (part.type === "text") return <Prose text={part.text} />;
  if (part.type === "notice")
    return (
      <Text
        style={[
          ui.mono,
          { fontSize: 12, color: colors.muted, marginVertical: 8 },
        ]}
      >
        {part.text}
      </Text>
    );
  if (part.type === "artifact")
    return (
      <View style={styles.card}>
        <Text style={ui.mono}>{part.title}</Text>
        <Text
          style={[
            ui.prose,
            { fontSize: 15, color: colors.muted, marginTop: 6 },
          ]}
        >
          Open this artifact on your computer.
        </Text>
      </View>
    );
  if (part.type === "problem")
    return (
      <View style={styles.card}>
        <Text style={ui.subtitle}>PRACTICE</Text>
        <Prose text={part.statement} />
      </View>
    );
  if (part.type === "reveal")
    return (
      <View style={styles.card}>
        <Text style={ui.subtitle}>MODEL SOLUTION</Text>
        <Prose text={part.solution} />
        {part.feedback && <Prose text={part.feedback} />}
      </View>
    );
  if (part.type === "question-result")
    return (
      <View style={styles.card}>
        <Text
          style={[
            ui.subtitle,
            {
              color:
                part.correct === undefined
                  ? colors.muted
                  : part.correct
                    ? colors.success
                    : colors.accent,
            },
          ]}
        >
          {part.correct === undefined
            ? "YOUR ANSWER"
            : part.correct
              ? "CORRECT"
              : "KEEP LEARNING"}
        </Text>
        <Prose text={part.question} />
        <Text style={[ui.prose, { color: colors.muted }]}>{part.answer}</Text>
        {part.explanation && (
          <View
            style={{
              borderTopWidth: 1,
              borderColor: colors.border,
              paddingTop: 10,
              marginTop: 14,
            }}
          >
            <Prose text={part.explanation} />
          </View>
        )}
      </View>
    );
  return null;
}
const styles = StyleSheet.create({
  user: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 14,
    paddingHorizontal: 17,
    paddingTop: 15,
    paddingBottom: 8,
    marginTop: 16,
    marginBottom: 28,
    backgroundColor: colors.surface,
  },
  assistant: { marginBottom: 26 },
  card: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 12,
    padding: 15,
    marginVertical: 12,
    backgroundColor: colors.surface,
  },
});
