import { useRef, useState } from "react";
import {
  Alert,
  Linking,
  Modal,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { CameraView, useCameraPermissions } from "expo-camera";
import { useLocalSearchParams, router } from "expo-router";
import { Check, Laptop, X } from "lucide-react-native";
import { Button, Header, IconButton, Notice } from "../components/Controls";
import { useConnection } from "../state/Connection";
import { parsePairingLink, type PairingCode } from "../lib/pairing";
import { colors, fonts, ui } from "../theme";

export default function SettingsScreen() {
  const params = useLocalSearchParams<{ code?: string }>();
  const {
    computer,
    status,
    error,
    pair,
    reconnect,
    forget,
    demo,
    enterDemo,
    leaveDemo,
    resetDemo,
  } = useConnection();
  const [link, setLink] = useState(
    params.code ? `learnharness://pair?code=${params.code}` : "",
  );
  const [candidate, setCandidate] = useState<PairingCode | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [permission, requestPermission] = useCameraPermissions();
  const scanned = useRef(false);
  const preview = (value: string) => {
    setLocalError(null);
    try {
      setCandidate(parsePairingLink(value));
      setLink("");
    } catch (e) {
      setLocalError(
        e instanceof Error ? e.message : "Could not read pairing code.",
      );
    }
  };
  const startScanner = async () => {
    const allowed = permission?.granted || (await requestPermission()).granted;
    if (!allowed) {
      Alert.alert(
        "Camera access",
        "Allow the camera in iPhone Settings to scan, or paste a pairing link below.",
        [
          { text: "Cancel", style: "cancel" },
          { text: "Open Settings", onPress: () => void Linking.openSettings() },
        ],
      );
      return;
    }
    scanned.current = false;
    setScanning(true);
  };
  const connect = async () => {
    if (!candidate) return;
    setWorking(true);
    setLocalError(null);
    try {
      await pair(candidate);
      setCandidate(null);
      router.replace("/");
    } catch (e) {
      setLocalError(e instanceof Error ? e.message : "Could not pair.");
    } finally {
      setWorking(false);
    }
  };
  if (demo)
    return (
      <SafeAreaView style={ui.screen} edges={["top", "left", "right"]}>
        <Header title="Settings" />
        <ScrollView contentContainerStyle={styles.content}>
          <Text style={ui.subtitle}>DEMO MODE</Text>
          <Text style={[ui.title, { marginTop: 16 }]}>
            A little room to explore.
          </Text>
          <Text style={[ui.prose, styles.intro]}>
            These are scripted example conversations stored only in this app’s
            memory. Quiz feedback and worked solutions are prepared; no AI model
            is running. Your computer’s sessions and saved pairing stay
            separate.
          </Text>
          <View style={{ gap: 12 }}>
            <Button
              testID="reset-demo-button"
              secondary
              onPress={() => {
                resetDemo();
                router.replace("/");
              }}
            >
              Reset example sessions
            </Button>
            <Button
              testID="leave-demo-button"
              onPress={() => {
                leaveDemo();
                router.replace("/");
              }}
            >
              Leave demo mode
            </Button>
          </View>
          <Text
            style={[
              ui.prose,
              { color: colors.muted, marginTop: 24, fontSize: 16 },
            ]}
          >
            {computer
              ? "Your saved computer will reconnect when you leave."
              : "Connect a computer after leaving to start a live session."}
            {"\n\n"}Open generated demos on your computer; lessons and native
            questions are available here.
          </Text>
        </ScrollView>
      </SafeAreaView>
    );
  return (
    <SafeAreaView style={ui.screen} edges={["top", "left", "right"]}>
      <Header title="Settings" />
      <ScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={styles.content}
      >
        <View style={{ marginBottom: 34, gap: 12 }}>
          <Text style={ui.subtitle}>TAKE A LOOK AROUND</Text>
          <Text style={[ui.prose, { color: colors.muted, fontSize: 17 }]}>
            Try five scripted conversations, quizzes and worked examples. No
            computer or account needed.
          </Text>
          <Button
            testID="enter-demo-button"
            secondary
            disabled={working}
            onPress={() => {
              enterDemo();
              router.replace("/");
            }}
          >
            Explore example sessions
          </Button>
        </View>
        <Text accessibilityRole="header" style={ui.title}>
          Your computer
        </Text>
        <Text style={[ui.prose, styles.intro]}>
          Your sessions and models live on your computer. This is your way back
          to them.
        </Text>
        {computer && (
          <View style={[ui.panel, { marginBottom: 28 }]}>
            <View style={[ui.row, { alignItems: "flex-start" }]}>
              <Laptop size={26} color={colors.muted} strokeWidth={1.3} />
              <View style={{ flex: 1, gap: 6 }}>
                <Text style={[ui.prose, { fontFamily: fonts.bold }]}>
                  {computer.name}
                </Text>
                <Text
                  selectable
                  style={[ui.mono, { color: colors.muted, fontSize: 11 }]}
                >
                  {new URL(computer.endpoint).host}
                </Text>
              </View>
            </View>
            <View style={[ui.row, { marginTop: 22, marginBottom: 18 }]}>
              <View
                style={[
                  styles.dot,
                  {
                    backgroundColor:
                      status === "connected" ? colors.success : colors.accent,
                  },
                ]}
              />
              <Text
                testID="connection-status"
                style={[ui.mono, { fontSize: 12 }]}
              >
                {status === "connected"
                  ? "Connected · encrypted"
                  : status === "connecting"
                    ? "Connecting…"
                    : "Not connected"}
              </Text>
            </View>
            <View style={[ui.row, { gap: 10 }]}>
              <Button
                secondary
                style={{ flex: 1 }}
                busy={status === "connecting"}
                testID="reconnect-button"
                onPress={() => void reconnect().catch(() => {})}
              >
                Reconnect
              </Button>
              <Button
                secondary
                style={{ flex: 1 }}
                testID="forget-computer-button"
                onPress={() =>
                  Alert.alert(
                    "Remove this computer?",
                    "Your sessions stay on your computer. You can pair again any time.",
                    [
                      { text: "Cancel", style: "cancel" },
                      {
                        text: "Remove",
                        style: "destructive",
                        onPress: () =>
                          void forget().catch((e) => setLocalError(e.message)),
                      },
                    ],
                  )
                }
              >
                Remove
              </Button>
            </View>
          </View>
        )}
        <Text style={ui.subtitle}>
          {computer ? "PAIR ANOTHER COMPUTER" : "CONNECT A COMPUTER"}
        </Text>
        <View style={{ marginTop: 18, marginBottom: 24, gap: 17 }}>
          <Instruction
            number="1"
            title="Open LearnHarness on your computer."
            text="Go to Settings → Mobile and enable mobile access."
          />
          <Instruction
            number="2"
            title="Choose Wi-Fi or Tailscale."
            text="Use the same Wi-Fi, or connect both devices to your Tailscale network."
          />
          <Instruction
            number="3"
            title="Scan the pairing code."
            text="Generate a code on your computer, then scan it here."
          />
        </View>
        <Button
          testID="scan-pairing-button"
          onPress={() => void startScanner()}
        >
          Scan pairing code
        </Button>
        <Text style={[ui.subtitle, { marginTop: 28, marginBottom: 12 }]}>
          OR PASTE A PAIRING LINK
        </Text>
        <TextInput
          testID="pairing-link-input"
          accessibilityLabel="Pairing link"
          value={link}
          onChangeText={setLink}
          autoCapitalize="none"
          autoCorrect={false}
          placeholder="learnharness://pair?code=…"
          placeholderTextColor={colors.faint}
          style={[ui.input, { fontSize: 12 }]}
          returnKeyType="go"
          onSubmitEditing={() => preview(link)}
        />
        <Button
          testID="review-pairing-button"
          secondary
          disabled={!link.trim()}
          onPress={() => preview(link)}
          style={{ marginTop: 10 }}
        >
          Review connection
        </Button>
        {candidate && (
          <View style={[ui.panel, { marginTop: 22, gap: 14 }]}>
            <Text style={ui.subtitle}>CONNECT TO</Text>
            <Text style={[ui.title, { fontSize: 27, lineHeight: 32 }]}>
              {candidate.name}
            </Text>
            <Text
              selectable
              style={[ui.mono, { color: colors.muted, fontSize: 12 }]}
            >
              {new URL(candidate.endpoint).host}
            </Text>
            <Text style={[ui.prose, { fontSize: 16 }]}>
              Only continue if this is the code shown on your computer.
            </Text>
            <Button
              testID="confirm-pairing-button"
              busy={working}
              onPress={() => void connect()}
            >
              Connect securely
            </Button>
            <Button
              secondary
              disabled={working}
              onPress={() => setCandidate(null)}
            >
              Cancel
            </Button>
          </View>
        )}
        {(localError || error) && (
          <View style={{ marginTop: 18 }}>
            <Notice error>{localError || error}</Notice>
          </View>
        )}
        <View style={styles.footer}>
          <Check size={15} color={colors.muted} />
          <Text
            style={[
              ui.mono,
              { flex: 1, color: colors.muted, fontSize: 10, lineHeight: 17 },
            ]}
          >
            No LearnHarness account needed. Your provider keys stay on your
            computer. Keep it awake with LearnHarness open.
          </Text>
        </View>
      </ScrollView>
      <Modal
        visible={scanning}
        animationType="slide"
        onRequestClose={() => setScanning(false)}
      >
        <SafeAreaView style={ui.screen}>
          <View
            style={[
              ui.row,
              { justifyContent: "space-between", paddingHorizontal: 20 },
            ]}
          >
            <Text style={ui.mono}>Scan pairing code</Text>
            <IconButton
              icon={X}
              label="Close scanner"
              onPress={() => setScanning(false)}
            />
          </View>
          <View
            style={{
              flex: 1,
              margin: 20,
              borderRadius: 22,
              overflow: "hidden",
            }}
          >
            {scanning && (
              <CameraView
                style={{ flex: 1 }}
                barcodeScannerSettings={{ barcodeTypes: ["qr"] }}
                onBarcodeScanned={({ data }) => {
                  if (scanned.current) return;
                  scanned.current = true;
                  setScanning(false);
                  preview(data);
                }}
                onMountError={() => {
                  setScanning(false);
                  setLocalError(
                    "Camera could not start. Paste the pairing link instead.",
                  );
                }}
              />
            )}
          </View>
          <Text
            style={[
              ui.prose,
              { padding: 24, textAlign: "center", color: colors.muted },
            ]}
          >
            Point your camera at the QR code in LearnHarness → Settings →
            Mobile.
          </Text>
        </SafeAreaView>
      </Modal>
    </SafeAreaView>
  );
}
function Instruction({
  number,
  title,
  text,
}: {
  number: string;
  title: string;
  text: string;
}) {
  return (
    <View style={[ui.row, { alignItems: "flex-start", gap: 14 }]}>
      <View style={styles.number}>
        <Text style={[ui.mono, { fontSize: 11 }]}>{number}</Text>
      </View>
      <View style={{ flex: 1 }}>
        <Text style={[ui.prose, { fontSize: 17 }]}>{title}</Text>
        <Text
          style={[
            ui.prose,
            { fontSize: 16, color: colors.muted, lineHeight: 23, marginTop: 2 },
          ]}
        >
          {text}
        </Text>
      </View>
    </View>
  );
}
const styles = StyleSheet.create({
  content: { paddingHorizontal: 24, paddingTop: 32, paddingBottom: 55 },
  intro: { color: colors.muted, marginTop: 12, marginBottom: 30 },
  number: {
    width: 27,
    height: 27,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: colors.border,
    justifyContent: "center",
    alignItems: "center",
  },
  dot: { width: 6, height: 6, borderRadius: 3 },
  footer: {
    flexDirection: "row",
    gap: 10,
    borderTopWidth: 1,
    borderColor: colors.border,
    paddingTop: 22,
    marginTop: 35,
  },
});
