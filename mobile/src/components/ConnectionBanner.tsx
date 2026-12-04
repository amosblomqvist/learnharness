import { Pressable, Text, View } from "react-native";
import { router } from "expo-router";
import { useConnection } from "../state/Connection";
import { colors, ui } from "../theme";
export function ConnectionBanner() {
  const { computer, status, reconnect } = useConnection();
  if (status === "connected") return null;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={
        computer ? "Reconnect computer" : "Connect a computer"
      }
      onPress={() =>
        computer ? void reconnect().catch(() => {}) : router.push("/settings")
      }
      style={{
        paddingHorizontal: 22,
        paddingVertical: 13,
        backgroundColor: colors.surface,
      }}
    >
      <View style={ui.row}>
        <View
          style={{
            width: 5,
            height: 5,
            borderRadius: 3,
            backgroundColor: colors.accent,
          }}
        />
        <Text style={[ui.mono, { flex: 1, fontSize: 11, color: colors.muted }]}>
          {status === "connecting"
            ? "Connecting to your computer…"
            : computer
              ? "Computer offline · tap to reconnect"
              : "Connect your computer to get started"}
        </Text>
      </View>
    </Pressable>
  );
}
