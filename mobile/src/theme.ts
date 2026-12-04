import { StyleSheet } from "react-native";

export const colors = {
  background: "#141414",
  surface: "#1c1c1c",
  border: "#434343",
  text: "#e6e6e6",
  muted: "#8d8d8d",
  faint: "#626262",
  accent: "#d4c6a5",
  success: "#a5bd9a",
  error: "#dda9a0",
};
export const fonts = {
  mono: "JetBrainsMono_400Regular",
  title: "CMUSerif",
  prose: "SourceSans3_400Regular",
  bold: "SourceSans3_600SemiBold",
};
export const ui = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  row: { flexDirection: "row", alignItems: "center", gap: 10 },
  title: {
    color: colors.text,
    fontFamily: fonts.title,
    fontSize: 40,
    lineHeight: 46,
  },
  subtitle: {
    color: colors.muted,
    fontFamily: fonts.mono,
    fontSize: 11,
    lineHeight: 18,
    letterSpacing: 1.3,
    textTransform: "uppercase",
  },
  mono: {
    color: colors.text,
    fontFamily: fonts.mono,
    fontSize: 13,
    lineHeight: 21,
  },
  prose: {
    color: colors.text,
    fontFamily: fonts.prose,
    fontSize: 18,
    lineHeight: 26,
  },
  muted: { color: colors.muted },
  panel: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 14,
    padding: 18,
  },
  input: {
    color: colors.text,
    fontFamily: fonts.mono,
    fontSize: 14,
    lineHeight: 22,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 10,
    padding: 14,
    backgroundColor: colors.surface,
  },
});
