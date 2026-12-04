import { useRef, useState, type ComponentRef } from "react";
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  RefreshControl,
  ScrollView,
  Text,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useLocalSearchParams } from "expo-router";
import { Header, Button, Notice } from "../../components/Controls";
import { ConnectionBanner } from "../../components/ConnectionBanner";
import { Composer } from "../../components/Composer";
import { QuestionCard } from "../../components/QuestionCard";
import { TranscriptMessage } from "../../components/Transcript";
import { Prose } from "../../components/Prose";
import { useConnection } from "../../state/Connection";
import { usePolling } from "../../state/usePolling";
import { useDraft } from "../../state/useDraft";
import type { SessionAction, SessionSnapshot } from "../../lib/contracts";
import { colors, ui } from "../../theme";
import { RpcError } from "../../lib/transport";

export default function SessionScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { scope: connectionScope, demo, request, status } = useConnection();
  const path = `/api/mobile/chats/${encodeURIComponent(id)}`;
  const { data, error, refresh, refreshing } =
    usePolling<SessionSnapshot>(path);
  const scope = `${connectionScope}.${id}`;
  const draft = useDraft(scope, !demo);
  const [submitting, setSubmitting] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [awaitingResponse, setAwaitingResponse] = useState(false);
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const nearBottom = useRef(true);
  const busy = !!data?.busy || awaitingResponse;
  const disabled = status !== "connected" || !data || submitting || busy;
  const action = async (body: SessionAction): Promise<boolean> => {
    if (submitting || status !== "connected") return false;
    setSubmitting(true);
    setActionError(null);
    try {
      await request("POST", path, body);
      setAwaitingResponse(body.type !== "stop");
      // Refresh after the acknowledged action, retaining all drafts on failure.
      await refresh();
      return true;
    } catch (e) {
      setActionError(
        e instanceof Error ? e.message : "Could not send. Your draft is saved.",
      );
      if (e instanceof RpcError && [409, 412].includes(e.status))
        await refresh();
      return false;
    } finally {
      setSubmitting(false);
      setAwaitingResponse(false);
    }
  };
  const send = async () => {
    if (!draft.text.trim() || !data) return;
    const text = draft.text;
    const body: SessionAction = data.pendingProblem
      ? {
          type: "thinking",
          problemCallId: data.pendingProblem.toolCallId,
          occurrence: data.pendingProblem.occurrence,
          text,
        }
      : { type: "text", text };
    if (await action(body)) draft.clearSent(text);
  };
  return (
    <SafeAreaView style={ui.screen} edges={["top", "bottom", "left", "right"]}>
      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === "ios" ? "padding" : "height"}
      >
        <Header title={data?.title ?? "Session"} />
        <ConnectionBanner />
        <ScrollView
          testID="session-transcript"
          ref={scroll}
          contentContainerStyle={{
            paddingHorizontal: 22,
            paddingTop: 24,
            paddingBottom: 24,
          }}
          keyboardShouldPersistTaps="handled"
          refreshControl={
            <RefreshControl
              refreshing={refreshing && !data}
              onRefresh={() => void refresh()}
              tintColor={colors.muted}
            />
          }
          onScroll={(event) => {
            const { layoutMeasurement, contentOffset, contentSize } =
              event.nativeEvent;
            nearBottom.current =
              layoutMeasurement.height + contentOffset.y >
              contentSize.height - 140;
          }}
          scrollEventThrottle={100}
          onContentSizeChange={() => {
            if (nearBottom.current)
              scroll.current?.scrollToEnd({ animated: true });
          }}
        >
          {!data && !error && (
            <ActivityIndicator color={colors.muted} style={{ marginTop: 60 }} />
          )}
          {data && (
            <>
              <Text style={[ui.subtitle, { marginBottom: 18 }]}>
                {data.kind === "practice"
                  ? "PRACTICE SESSION"
                  : "TEACHING SESSION"}
              </Text>
              {data.messages.map((message) => (
                <TranscriptMessage key={message.id} message={message} />
              ))}
              {data.messages.length === 0 && !data.busy && (
                <View style={{ paddingVertical: 65 }}>
                  <Text style={[ui.title, { fontSize: 34, lineHeight: 39 }]}>
                    {"Make room for\nsomething new."}
                  </Text>
                  <Text
                    style={[ui.prose, { marginTop: 15, color: colors.muted }]}
                  >
                    Ask a question to begin this session.
                  </Text>
                </View>
              )}
              {data.pendingQuestion && !busy && (
                <QuestionCard
                  key={`${data.pendingQuestion.toolCallId}.${data.pendingQuestion.occurrence?.messageId}`}
                  scope={scope}
                  persistentDraft={!demo}
                  question={data.pendingQuestion}
                  disabled={disabled}
                  submitting={submitting}
                  onAnswer={(fields) => {
                    const question = data.pendingQuestion!;
                    return action({
                      type: "answer",
                      toolCallId: question.toolCallId,
                      occurrence: question.occurrence,
                      ...fields,
                    });
                  }}
                  onSkip={() => {
                    const question = data.pendingQuestion!;
                    void action({
                      type: "dismiss",
                      toolCallId: question.toolCallId,
                      occurrence: question.occurrence,
                    });
                  }}
                />
              )}
              {data.pendingProblem && !busy && (
                <View style={[ui.panel, { marginTop: 10 }]}>
                  <Text style={ui.subtitle}>WORK THROUGH IT</Text>
                  <Prose text={data.pendingProblem.statement} />
                  <Text
                    style={[ui.prose, { color: colors.muted, fontSize: 16 }]}
                  >
                    {demo
                      ? "Add your reasoning to reveal the prepared example solution."
                      : "Share your reasoning or answer below. You can ask for a hint too."}
                  </Text>
                  <Button
                    secondary
                    disabled={disabled}
                    style={{ marginTop: 18 }}
                    onPress={() => {
                      const problem = data.pendingProblem!;
                      void action({
                        type: "dismiss-problem",
                        problemCallId: problem.toolCallId,
                        occurrence: problem.occurrence,
                      });
                    }}
                  >
                    Skip this problem
                  </Button>
                </View>
              )}
              {data.unsupportedInteraction && (
                <Notice>
                  {data.unsupportedInteraction} Open this session on your
                  computer to continue.
                </Notice>
              )}
              {busy && (
                <View
                  testID="response-working"
                  style={[ui.row, { marginVertical: 20 }]}
                >
                  <ActivityIndicator size="small" color={colors.muted} />
                  <Text
                    style={[ui.mono, { color: colors.muted, fontSize: 12 }]}
                  >
                    Working on your computer…
                  </Text>
                </View>
              )}
              {data.error && (
                <View style={{ gap: 14 }}>
                  <Notice error>{data.error}</Notice>
                  <Button
                    secondary
                    disabled={disabled}
                    onPress={() => void action({ type: "retry" })}
                  >
                    Try again
                  </Button>
                </View>
              )}
              {!busy && data.canNext && (
                <Button
                  testID="next-problem-button"
                  disabled={disabled}
                  onPress={() => void action({ type: "next" })}
                  style={{ marginTop: 12 }}
                >
                  Next problem
                </Button>
              )}
              {!busy &&
                data.canContinue &&
                !data.pendingQuestion &&
                !data.pendingProblem &&
                !data.error && (
                  <Button
                    testID="continue-button"
                    secondary
                    disabled={disabled}
                    onPress={() => void action({ type: "continue" })}
                    style={{ marginTop: 12 }}
                  >
                    Continue
                  </Button>
                )}
            </>
          )}
        </ScrollView>
        {(actionError || error) && (
          <Notice error>{actionError || error}</Notice>
        )}
        {!data?.pendingQuestion &&
        !data?.unsupportedInteraction &&
        (!demo || !!data?.pendingProblem) ? (
          <Composer
            value={draft.text}
            onChange={draft.change}
            onSend={() => void send()}
            busy={busy || submitting}
            onStop={busy ? () => void action({ type: "stop" }) : undefined}
            disabled={status !== "connected" || !data || !draft.ready}
            placeholder={
              data?.pendingProblem
                ? "Your reasoning or answer…"
                : "Type, or say it aloud…"
            }
            label={data?.pendingProblem ? "YOUR THINKING" : undefined}
          />
        ) : busy ? (
          <View style={{ padding: 18 }}>
            <Button secondary onPress={() => void action({ type: "stop" })}>
              Stop response
            </Button>
          </View>
        ) : null}
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}
