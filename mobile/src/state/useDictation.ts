import { useCallback, useEffect, useRef, useState } from "react";
import { Alert } from "react-native";
import {
  ExpoSpeechRecognitionModule,
  useSpeechRecognitionEvent,
} from "expo-speech-recognition";
import { appendDictation } from "../lib/session-state";

export function useDictation(value: string, onChange: (value: string) => void) {
  const [listening, setListening] = useState(false);
  const prefix = useRef("");
  const owner = useRef(false);
  const change = useRef(onChange);
  useEffect(() => {
    change.current = onChange;
  }, [onChange]);
  useSpeechRecognitionEvent("start", () => {
    if (owner.current) setListening(true);
  });
  useSpeechRecognitionEvent("end", () => {
    if (owner.current) {
      owner.current = false;
      setListening(false);
    }
  });
  useSpeechRecognitionEvent("result", (event) => {
    if (!owner.current) return;
    const transcript = event.results[0]?.transcript;
    if (transcript) {
      const next = appendDictation(prefix.current, transcript);
      change.current(next);
      if (event.isFinal) prefix.current = next;
    }
  });
  useSpeechRecognitionEvent("error", (event) => {
    if (!owner.current) return;
    owner.current = false;
    setListening(false);
    if (event.error !== "aborted" && event.error !== "no-speech")
      Alert.alert(
        "Dictation unavailable",
        event.error === "not-allowed"
          ? "Allow microphone and speech recognition in iPhone Settings to dictate."
          : "Speech recognition is not available right now. You can keep typing; your text is saved.",
      );
  });
  useEffect(
    () => () => {
      if (owner.current) {
        owner.current = false;
        ExpoSpeechRecognitionModule.abort();
      }
    },
    [],
  );
  const toggle = useCallback(async () => {
    if (owner.current) {
      ExpoSpeechRecognitionModule.stop();
      return;
    }
    try {
      if (!ExpoSpeechRecognitionModule.isRecognitionAvailable()) {
        Alert.alert(
          "Dictation unavailable",
          "Speech recognition is unavailable on this device. Try it on your iPhone.",
        );
        return;
      }
      const permission =
        await ExpoSpeechRecognitionModule.requestPermissionsAsync();
      if (!permission.granted) {
        Alert.alert(
          "Dictation permission",
          "Enable microphone and speech recognition for LearnHarness in iPhone Settings.",
        );
        return;
      }
      prefix.current = value;
      owner.current = true;
      ExpoSpeechRecognitionModule.start({
        lang: "en-US",
        interimResults: true,
        continuous: true,
        addsPunctuation: true,
      });
    } catch {
      owner.current = false;
      setListening(false);
      Alert.alert(
        "Dictation unavailable",
        "Could not start speech recognition. Your typed text is still here.",
      );
    }
  }, [value]);
  const stop = useCallback(() => {
    if (owner.current) {
      owner.current = false;
      setListening(false);
      ExpoSpeechRecognitionModule.abort();
    }
  }, []);
  return { listening, toggle, stop };
}
