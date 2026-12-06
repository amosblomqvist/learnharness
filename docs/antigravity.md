# Gemini through Google Antigravity

LearnHarness can use Gemini models through an existing Google account sign-in in the Antigravity CLI. The CLI owns your credentials, model access, and quota.

1. [Install Antigravity CLI](https://antigravity.google/docs/cli/install/) on the machine running LearnHarness. This integration was tested with CLI 1.5.25.
2. Run `agy` in a terminal and sign in with the Google account you use for Google AI. Ensure the LearnHarness server can find `agy` on its PATH.
3. Enable **Settings → Providers → External CLI → Google Antigravity**. Use **Check again** if you installed the CLI after opening settings.
4. Choose a Google Antigravity Gemini model in the model picker. Model availability depends on your Google account.

The provider is off by default. The installation check finds the executable. It does not check your sign-in or quota. If a request fails, check your login and model access in `agy`.

LearnHarness sends text prompts, relevant conversation history, and tool results to Antigravity. The CLI may retain conversations according to its own settings. LearnHarness starts one CLI request per model turn and handles LearnHarness tool requests through its normal tool loop. The provider accepts text only and shows the reply once the CLI has validated its structured result. No Gemini API key is passed to the CLI, and LearnHarness does not estimate the price of Google account requests.
