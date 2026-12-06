import { useMemo, useState } from "react";
import {
  FlatList,
  Pressable,
  RefreshControl,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { router } from "expo-router";
import {
  ChevronRight,
  Plus,
  Search,
  Settings2,
  BookOpen,
  MessageCircle,
} from "lucide-react-native";
import { usePolling } from "../state/usePolling";
import { useConnection } from "../state/Connection";
import { filterSessions } from "../lib/session-state";
import type { ChatKind, SessionSummary } from "../lib/contracts";
import { colors, fonts, ui } from "../theme";
import { Button, IconButton, Notice } from "../components/Controls";
import { ConnectionBanner } from "../components/ConnectionBanner";

export default function SessionsScreen() {
  const { computer, status, demo } = useConnection();
  const { data, error, refresh, refreshing } = usePolling<{
    chats: SessionSummary[];
  }>("/api/mobile/chats");
  const [filter, setFilter] = useState<ChatKind | "all">("all");
  const [query, setQuery] = useState("");
  const sessions = useMemo(
    () => filterSessions(data?.chats ?? [], filter, query),
    [data, filter, query],
  );
  return (
    <SafeAreaView style={ui.screen} edges={["top", "left", "right"]}>
      <View style={styles.masthead}>
        <Text style={ui.subtitle}>LEARNHARNESS</Text>
        <IconButton
          icon={Settings2}
          label="Settings"
          testID="settings-button"
          onPress={() => router.push("/settings")}
        />
      </View>
      <View style={styles.heading}>
        <Text accessibilityRole="header" style={ui.title}>
          Sessions
        </Text>
        <IconButton
          icon={Plus}
          label={demo ? "About example sessions" : "New session"}
          testID="new-session-button"
          active
          onPress={() => router.push("/new")}
        />
      </View>
      <View style={styles.filters}>
        {(
          [
            ["teach", "Teaching"],
            ["practice", "Practice"],
            ["all", "All"],
          ] as const
        ).map(([value, label]) => (
          <Pressable
            key={value}
            accessibilityRole="button"
            accessibilityState={{ selected: filter === value }}
            testID={`filter-${value}`}
            onPress={() => setFilter(value)}
            style={[styles.pill, filter === value && styles.selectedPill]}
          >
            <Text
              style={[
                ui.mono,
                styles.pillText,
                filter === value && { color: colors.background },
              ]}
            >
              {label}
            </Text>
          </Pressable>
        ))}
      </View>
      <View style={styles.search}>
        <Search size={17} color={colors.muted} />
        <TextInput
          testID="session-search"
          accessibilityLabel="Search sessions"
          value={query}
          onChangeText={setQuery}
          placeholder="Search your sessions"
          placeholderTextColor={colors.faint}
          style={styles.searchInput}
          returnKeyType="search"
          autoCorrect={false}
        />
      </View>
      <ConnectionBanner />
      {error && <Notice error>{error}</Notice>}
      <FlatList
        testID="sessions-list"
        data={sessions}
        keyExtractor={(item) => item.id}
        contentContainerStyle={sessions.length ? styles.list : styles.emptyList}
        keyboardShouldPersistTaps="handled"
        refreshControl={
          <RefreshControl
            refreshing={refreshing && !!data}
            onRefresh={() => void refresh()}
            tintColor={colors.muted}
          />
        }
        ListHeaderComponent={
          sessions.length ? (
            <Text style={[ui.subtitle, { paddingTop: 22, paddingBottom: 8 }]}>
              {sessions.length}{" "}
              {demo
                ? "EXAMPLE SESSIONS"
                : sessions.length === 1
                  ? "SESSION"
                  : "SESSIONS"}
            </Text>
          ) : undefined
        }
        renderItem={({ item }) => (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${item.title}, ${item.kind === "practice" ? "Practice" : "Teaching"} session`}
            testID={`session-${item.id}`}
            onPress={() => router.push(`/session/${item.id}`)}
            style={({ pressed }) => [
              styles.session,
              { opacity: pressed ? 0.5 : 1 },
            ]}
          >
            <View style={{ flex: 1, gap: 9 }}>
              <Text numberOfLines={2} style={styles.sessionTitle}>
                {item.title || "Untitled session"}
              </Text>
              <View style={ui.row}>
                <Text style={styles.sessionMeta}>
                  {item.kind === "practice" ? "PRACTICE" : "TEACHING"}
                </Text>
                <Text style={styles.sessionMeta}>·</Text>
                <Text style={styles.sessionMeta}>
                  {new Date(item.updatedAt).toLocaleDateString(undefined, {
                    month: "short",
                    day: "numeric",
                  })}
                </Text>
                {item.busy && (
                  <Text style={[styles.sessionMeta, { color: colors.accent }]}>
                    · working
                  </Text>
                )}
                {!item.busy &&
                  (item.pendingQuestion || item.pendingProblem) && (
                    <View style={styles.dot} />
                  )}
              </View>
            </View>
            <ChevronRight size={18} color={colors.faint} />
          </Pressable>
        )}
        ListEmptyComponent={
          <View style={styles.empty}>
            <View style={styles.emptyIcon}>
              {computer ? (
                <BookOpen size={28} color={colors.muted} strokeWidth={1.3} />
              ) : (
                <MessageCircle
                  size={28}
                  color={colors.muted}
                  strokeWidth={1.3}
                />
              )}
            </View>
            <Text
              style={[
                ui.title,
                { fontSize: 29, lineHeight: 35, textAlign: "center" },
              ]}
            >
              {query
                ? "Nothing here yet."
                : computer
                  ? "A little curiosity\ngoes a long way."
                  : "Your learning,\nwherever you are."}
            </Text>
            <Text
              style={[
                ui.prose,
                {
                  color: colors.muted,
                  textAlign: "center",
                  marginVertical: 17,
                },
              ]}
            >
              {query
                ? "Try another search."
                : computer
                  ? "Start a teaching or practice session.\nPick up here or on your computer."
                  : "Connect LearnHarness on your computer\nto bring your sessions along."}
            </Text>
            {!query && (
              <Button
                testID="empty-action"
                disabled={!!computer && status !== "connected"}
                onPress={() => router.push(computer ? "/new" : "/settings")}
              >
                {computer ? "Start a session" : "Connect a computer"}
              </Button>
            )}
          </View>
        }
      />
    </SafeAreaView>
  );
}
const styles = StyleSheet.create({
  masthead: {
    paddingLeft: 24,
    paddingRight: 16,
    paddingTop: 4,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  heading: {
    paddingHorizontal: 24,
    paddingTop: 9,
    paddingBottom: 24,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  filters: { flexDirection: "row", gap: 8, paddingHorizontal: 24 },
  pill: {
    paddingHorizontal: 18,
    paddingVertical: 10,
    minHeight: 42,
    borderRadius: 24,
    borderWidth: 1,
    borderColor: colors.border,
    justifyContent: "center",
  },
  selectedPill: { backgroundColor: colors.text, borderColor: colors.text },
  pillText: { fontSize: 12 },
  search: {
    marginHorizontal: 24,
    marginTop: 22,
    marginBottom: 18,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    borderBottomWidth: 1,
    borderColor: colors.border,
  },
  searchInput: {
    flex: 1,
    minHeight: 43,
    fontFamily: fonts.mono,
    color: colors.text,
    fontSize: 12,
  },
  list: { paddingHorizontal: 24, paddingBottom: 50 },
  emptyList: { flexGrow: 1, paddingHorizontal: 24, paddingBottom: 40 },
  session: {
    paddingVertical: 23,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    flexDirection: "row",
    alignItems: "center",
    gap: 18,
  },
  sessionTitle: {
    fontFamily: fonts.prose,
    fontSize: 22,
    lineHeight: 27,
    color: colors.text,
  },
  sessionMeta: {
    fontFamily: fonts.mono,
    fontSize: 10,
    lineHeight: 16,
    color: colors.muted,
  },
  dot: { width: 5, height: 5, borderRadius: 3, backgroundColor: colors.accent },
  empty: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    paddingVertical: 40,
  },
  emptyIcon: {
    marginBottom: 24,
    width: 66,
    height: 66,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 22,
    alignItems: "center",
    justifyContent: "center",
  },
});
