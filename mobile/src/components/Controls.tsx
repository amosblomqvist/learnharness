import type { ReactNode } from "react";
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  View,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import { ArrowLeft, type LucideIcon } from "lucide-react-native";
import { router } from "expo-router";
import { colors, fonts, ui } from "../theme";

export function IconButton({
  icon: Icon,
  label,
  onPress,
  disabled,
  active,
  testID,
}: {
  icon: LucideIcon;
  label: string;
  onPress: () => void;
  disabled?: boolean;
  active?: boolean;
  testID?: string;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      testID={testID}
      disabled={disabled}
      onPress={onPress}
      hitSlop={5}
      style={({ pressed }) => [
        styles.icon,
        active && styles.iconActive,
        { opacity: disabled ? 0.3 : pressed ? 0.5 : 1 },
      ]}
    >
      <Icon
        size={22}
        strokeWidth={1.6}
        color={active ? colors.background : colors.text}
      />
    </Pressable>
  );
}
export function Button({
  children,
  onPress,
  disabled,
  busy,
  secondary,
  testID,
  style,
}: {
  children: ReactNode;
  onPress: () => void;
  disabled?: boolean;
  busy?: boolean;
  secondary?: boolean;
  testID?: string;
  style?: StyleProp<ViewStyle>;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: disabled || busy }}
      testID={testID}
      disabled={disabled || busy}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        secondary && styles.secondary,
        { opacity: disabled || busy ? 0.45 : pressed ? 0.7 : 1 },
        style,
      ]}
    >
      {busy ? (
        <ActivityIndicator
          color={secondary ? colors.text : colors.background}
        />
      ) : (
        <Text style={[styles.buttonText, secondary && { color: colors.text }]}>
          {children}
        </Text>
      )}
    </Pressable>
  );
}
export function Header({ title, right }: { title: string; right?: ReactNode }) {
  return (
    <View style={styles.header}>
      <IconButton
        icon={ArrowLeft}
        label="Back to sessions"
        testID="back-button"
        onPress={() =>
          router.canGoBack() ? router.back() : router.replace("/")
        }
      />
      <Text
        numberOfLines={1}
        style={[ui.mono, { flex: 1, textAlign: "center" }]}
      >
        {title}
      </Text>
      <View style={{ minWidth: 44 }}>{right}</View>
    </View>
  );
}
export function Notice({
  children,
  error,
}: {
  children: ReactNode;
  error?: boolean;
}) {
  return (
    <View accessibilityRole="text" style={styles.notice}>
      <Text
        style={[
          ui.mono,
          { fontSize: 12, color: error ? colors.error : colors.muted },
        ]}
      >
        {children}
      </Text>
    </View>
  );
}
const styles = StyleSheet.create({
  icon: {
    minWidth: 44,
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 24,
  },
  iconActive: { backgroundColor: colors.text },
  button: {
    minHeight: 48,
    borderRadius: 10,
    paddingHorizontal: 18,
    justifyContent: "center",
    alignItems: "center",
    backgroundColor: colors.text,
    borderWidth: 1,
    borderColor: colors.text,
  },
  secondary: { backgroundColor: "transparent", borderColor: colors.border },
  buttonText: {
    fontFamily: fonts.mono,
    fontSize: 13,
    color: colors.background,
    textAlign: "center",
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 14,
    minHeight: 58,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
  },
  notice: {
    paddingHorizontal: 20,
    paddingVertical: 12,
    backgroundColor: colors.surface,
  },
});
