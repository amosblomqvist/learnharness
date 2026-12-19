import assert from "node:assert/strict";
import { it } from "node:test";
import { captureKey, recallCapture, rememberCapture, type Captured } from "../src/recent.ts";
import type { Reference } from "../src/reference.ts";

it("recalls a picture only for the same session, reference, palette, sheet color, root font size, reading settings and pixel ratio, keeping the 8 most recent", () => {
  const names = ["document", "getComputedStyle", "window"] as const;
  const originals = names.map(name => Object.getOwnPropertyDescriptor(globalThis, name));
  let fontSize = "16px", devicePixelRatio = 1;
  const vars: Record<string, string> = { "--font-prose": "\"Source Sans 3\", sans-serif", "--lh-prose-size": "16px" };
  try {
    Object.defineProperties(globalThis, {
      document: { configurable: true, value: { documentElement: {} } },
      getComputedStyle: { configurable: true, value: () => ({ fontSize, getPropertyValue: (name: string) => vars[name] ?? "" }) },
      window: { configurable: true, get: () => ({ devicePixelRatio }) },
    });
    const reference: Reference = { label: "Quiz", question: "Find $x$.", options: [{ label: "$9$" }], multiple: false };
    const picture = (name: string): Captured => ({ background: `data:image/png;base64,${name}`, backgroundColor: "#141414", width: 10, height: 10, pixelRatio: 1 });
    const key = captureKey("teach", reference, "dark", "#141414");
    rememberCapture(key, picture("first"));
    assert.equal(recallCapture(captureKey("teach", { ...reference }, "dark", "#141414"))?.background, "data:image/png;base64,first");

    const misses = [
      captureKey("practice", reference, "dark", "#141414"),
      captureKey("teach", { ...reference, question: "Find $y$." }, "dark", "#141414"),
      captureKey("teach", { ...reference, options: [{ label: "$6$" }] }, "dark", "#141414"),
      captureKey("teach", reference, "light", "#141414"),
      captureKey("teach", reference, "dark", "#eff1f5"),
      captureKey("teach", reference, "dark", "#141414", { width: 10, height: 10, pixelRatio: 1 }),
    ];
    fontSize = "18px"; misses.push(captureKey("teach", reference, "dark", "#141414")); fontSize = "16px";
    vars["--lh-prose-size"] = "20px"; misses.push(captureKey("teach", reference, "dark", "#141414")); vars["--lh-prose-size"] = "16px";
    vars["--font-prose"] = "\"Literata\", serif"; misses.push(captureKey("teach", reference, "dark", "#141414")); vars["--font-prose"] = "\"Source Sans 3\", sans-serif";
    vars["--lh-code-ligatures"] = "normal"; misses.push(captureKey("teach", reference, "dark", "#141414")); delete vars["--lh-code-ligatures"];
    devicePixelRatio = 1.25; misses.push(captureKey("teach", reference, "dark", "#141414")); devicePixelRatio = 1;
    for (const miss of misses) assert.equal(recallCapture(miss), undefined, miss);

    // Recalling refreshes a picture; the least recently used one leaves first.
    for (let index = 0; index < 7; index++) rememberCapture(captureKey(`other-${index}`, reference, "dark", "#141414"), picture(`other-${index}`));
    assert.ok(recallCapture(key));
    rememberCapture(captureKey("newest", reference, "dark", "#141414"), picture("newest"));
    assert.ok(recallCapture(key), "the recalled picture is kept");
    assert.equal(recallCapture(captureKey("other-0", reference, "dark", "#141414")), undefined, "the oldest picture left");
    assert.ok(recallCapture(captureKey("other-1", reference, "dark", "#141414")));
  } finally {
    names.forEach((name, index) => {
      const descriptor = originals[index];
      if (descriptor) Object.defineProperty(globalThis, name, descriptor); else Reflect.deleteProperty(globalThis, name);
    });
  }
});
