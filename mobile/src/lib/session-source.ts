import { ExampleSessions, EXAMPLE_PREFIX } from "./examples";

type Request = <T>(
  method: "GET" | "POST",
  path: string,
  body?: unknown,
) => Promise<T>;

/** Invalidates old screen callbacks and pending reads whenever the data source changes. */
export class SessionSource {
  private examples = new ExampleSessions();
  demo = false;
  revision = 0;
  setDemo(enabled: boolean) {
    this.demo = enabled;
    this.examples.reset();
    return ++this.revision;
  }
  bind(live: Request, revision = this.revision): Request {
    return async <T>(
      method: "GET" | "POST",
      path: string,
      body?: unknown,
    ): Promise<T> => {
      if (revision !== this.revision)
        throw new Error("Session source changed. Return to Sessions.");
      if (this.demo) return this.examples.request<T>(method, path, body);
      // Example routes are never sent to a paired computer, even from an old back-stack screen.
      if (path.startsWith(`/api/mobile/chats/${EXAMPLE_PREFIX}`))
        throw new Error("Leave this example and return to your sessions.");
      const response = await live<T>(method, path, body);
      if (revision !== this.revision)
        throw new Error("Session source changed. Return to Sessions.");
      return response;
    };
  }
}
