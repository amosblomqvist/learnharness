import AsyncStorage from "@react-native-async-storage/async-storage";
import { useCallback, useEffect, useRef, useState } from "react";
import { draftAfterSend } from "../lib/session-state";

export function useDraft(scope: string) {
  const key = `learnharness.draft.${scope}`;
  const [state, setState] = useState({ key: "", text: "", ready: false });
  const current = useRef("");
  const writes = useRef(Promise.resolve());
  useEffect(() => {
    let alive = true;
    current.current = "";
    AsyncStorage.getItem(key)
      .then((value) => {
        if (alive) {
          current.current = value ?? "";
          setState({ key, text: current.current, ready: true });
        }
      })
      .catch(() => {
        if (alive) setState({ key, text: "", ready: true });
      });
    return () => {
      alive = false;
    };
  }, [key]);
  const change = useCallback(
    (next: string) => {
      current.current = next;
      setState({ key, text: next, ready: true });
      writes.current = writes.current
        .catch(() => {})
        .then(() =>
          next ? AsyncStorage.setItem(key, next) : AsyncStorage.removeItem(key),
        )
        .catch(() => {});
    },
    [key],
  );
  const clearSent = useCallback(
    (sent: string) => change(draftAfterSend(current.current, sent)),
    [change],
  );
  return {
    text: state.key === key ? state.text : "",
    change,
    clearSent,
    ready: state.key === key && state.ready,
  };
}
