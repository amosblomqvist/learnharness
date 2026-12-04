import Markdown from "react-native-markdown-display";
import { Linking } from "react-native";
import { colors, fonts } from "../theme";
const style = {
  body: {
    color: colors.text,
    fontFamily: fonts.prose,
    fontSize: 19,
    lineHeight: 28,
  },
  heading1: {
    fontFamily: fonts.title,
    fontSize: 31,
    lineHeight: 36,
    marginTop: 18,
    marginBottom: 8,
  },
  heading2: {
    fontFamily: fonts.title,
    fontSize: 27,
    lineHeight: 32,
    marginTop: 16,
    marginBottom: 6,
  },
  heading3: {
    fontFamily: fonts.title,
    fontSize: 23,
    lineHeight: 28,
    marginTop: 12,
  },
  strong: { fontFamily: fonts.bold },
  code_inline: {
    fontFamily: fonts.mono,
    fontSize: 14,
    backgroundColor: colors.surface,
    color: colors.text,
  },
  fence: {
    fontFamily: fonts.mono,
    fontSize: 13,
    lineHeight: 21,
    backgroundColor: colors.surface,
    color: colors.text,
    borderColor: colors.border,
    borderRadius: 8,
    padding: 12,
  },
  code_block: {
    fontFamily: fonts.mono,
    fontSize: 13,
    backgroundColor: colors.surface,
    color: colors.text,
  },
  blockquote: {
    borderColor: colors.border,
    backgroundColor: colors.surface,
    paddingHorizontal: 14,
  },
  link: { color: colors.accent },
  hr: { backgroundColor: colors.border, height: 1 },
  table: { borderColor: colors.border },
  tr: { borderColor: colors.border },
};
export function Prose({ text }: { text: string }) {
  return (
    <Markdown
      style={style}
      onLinkPress={(url) => {
        if (/^https?:\/\//i.test(url))
          void Linking.openURL(url).catch(() => {});
        return false;
      }}
    >
      {text}
    </Markdown>
  );
}
