import { Text, TextInput, View, StyleSheet } from "react-native";
import { ArrowUp, Mic, Square } from "lucide-react-native";
import { colors, fonts, ui } from "../theme";
import { IconButton } from "./Controls";
import { useDictation } from "../state/useDictation";

export function Composer({
  value,
  onChange,
  onSend,
  onStop,
  busy,
  disabled,
  placeholder,
  label,
}: {
  value: string;
  onChange: (value: string) => void;
  onSend: () => void;
  onStop?: () => void;
  busy?: boolean;
  disabled?: boolean;
  placeholder?: string;
  label?: string;
}) {
  const dictation = useDictation(value, onChange);
  const submit = () => {
    dictation.stop();
    onSend();
  };
  return (
    <View style={styles.wrap}>
      {label && <Text style={[ui.subtitle, { marginBottom: 9 }]}>{label}</Text>}
      <View style={styles.box}>
        <TextInput
          testID="message-input"
          accessibilityLabel={placeholder ?? "Message"}
          value={value}
          onChangeText={onChange}
          editable={!disabled && !dictation.listening}
          multiline
          placeholder={
            dictation.listening
              ? "Listening…"
              : (placeholder ?? "Type, or say it aloud…")
          }
          placeholderTextColor={colors.faint}
          style={styles.input}
          textAlignVertical="top"
        />
        <View style={[ui.row, { justifyContent: "space-between" }]}>
          <View style={ui.row}>
            <IconButton
              icon={dictation.listening ? Square : Mic}
              label={dictation.listening ? "Stop dictation" : "Dictate message"}
              testID="dictation-button"
              disabled={disabled || busy}
              active={dictation.listening}
              onPress={() => void dictation.toggle()}
            />
            <Text style={[ui.mono, { color: colors.muted, fontSize: 10 }]}>
              {dictation.listening ? "Listening…" : "Your words, your pace."}
            </Text>
          </View>
          <IconButton
            icon={busy && onStop ? Square : ArrowUp}
            label={busy && onStop ? "Stop response" : "Send message"}
            testID={busy && onStop ? "stop-button" : "send-button"}
            active
            disabled={
              busy && onStop ? false : disabled || busy || !value.trim()
            }
            onPress={busy && onStop ? onStop : submit}
          />
        </View>
      </View>
    </View>
  );
}
const styles = StyleSheet.create({
  wrap: {
    paddingHorizontal: 18,
    paddingTop: 12,
    paddingBottom: 10,
    backgroundColor: colors.background,
  },
  box: {
    padding: 8,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 16,
    backgroundColor: colors.surface,
  },
  input: {
    minHeight: 58,
    maxHeight: 150,
    paddingHorizontal: 8,
    paddingTop: 8,
    paddingBottom: 12,
    color: colors.text,
    fontFamily: fonts.prose,
    fontSize: 19,
    lineHeight: 25,
  },
});
