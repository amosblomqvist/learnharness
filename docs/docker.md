# Running in Docker

The repository includes a `Dockerfile` and `compose.yaml` that run the LearnHarness web server in a container on your own machine. The agent's file tools then see the container's filesystem and one folder you choose, instead of the files of your user account. For the desktop app, see [Getting started](getting-started.md). For running from source without a container, see [Development](development.md).

This is a way to run LearnHarness **locally for one person**. It is not a hosting setup: [browser-only mode has no login](development.md#other-devices-on-your-network).

## Start

Install [Docker Desktop](https://docs.docker.com/get-started/get-docker/) (Windows, macOS) or Docker Engine with the Compose plugin (Linux). From a checkout of this repository:

```sh
docker compose up --build
```

Open <http://localhost:3000> and configure a connection under **Settings → Providers**, as in [Getting started](getting-started.md#connect-models). The first build downloads dependencies and takes several minutes. Add `-d` to run in the background, and use `docker compose down` to stop.

To update, pull the repository and run `docker compose up --build` again. There is no automatic update.

## Settings

Set these in your shell, or in a file named `.env` beside `compose.yaml`:

| Variable | Purpose |
| --- | --- |
| `LH_PORT` | Port on your machine. Default `3000`. |
| `LH_NOTES_DIR` | A folder of study material on your machine. It appears read-only at `/home/node/notes` in the container. Unset, no folder from your machine is visible. |

```sh
# .env
LH_NOTES_DIR=/home/you/Documents/course-notes
# Windows: LH_NOTES_DIR=C:\Users\you\Documents\course-notes
```

Both are read by Compose only. The [development variables](development.md#configuration) are server settings; `LH_DATA_DIR`, `LH_AUTH_FILE`, and `CHROME_PATH` are already set in the image.

## Your files

The agent reads files by path on the machine running the server, which here is the container. Refer to your material by its container path, for example `/home/node/notes/week-3.pdf`, or ask the agent to look in your notes: with no path given, its file tools search `/home/node`. The folder is mounted read-only.

On Linux the container's user has ID 1000. Files that your own account can read only because it owns them are unreadable in the container unless your user ID is also 1000 or the files are readable by others. Docker Desktop on Windows and macOS handles this for you.

The paperclip and drag-and-drop insert paths from your own machine, which do not exist in the container. The graph's **Extract files…** picker uploads file contents and works as usual.

## Your data

Chats, the graph, settings, and saved keys live in the `learnharness_data` volume, at `/var/lib/learnharness` in the container. They survive rebuilds and `docker compose down`. `docker compose down -v` **deletes them**.

To copy the data out:

```sh
docker compose cp learnharness:/var/lib/learnharness ./learnharness-backup
```

The copy includes `auth.json`, which holds your saved keys in plaintext.

## What the container changes

- **File access.** The agent can read the container's filesystem, the data volume, and the notes folder. It cannot read the rest of your machine. The [path guard](architecture.md#file-access-and-external-services) still applies inside the container.
- **Network.** Outbound access is unrestricted so that models and web research work. Content the agent can read can still be sent to your model provider or fetched URLs. The container can also reach other machines on your network.
- **Port.** `compose.yaml` publishes the port on `127.0.0.1` only. Do not change it to `0.0.0.0` or publish it with `-p 3000:3000` on an untrusted network: anyone who can reach the port can read every chat, change saved keys, and start agent turns.
- **Privileges.** The server runs as the unprivileged `node` user with a read-only root filesystem, no Linux capabilities, and `no-new-privileges`.
- **Demo verification.** The image includes Debian's Chromium. As outside the container, it runs model-written demo code without Chromium's own sandbox; the container is the boundary.

Save keys under **Settings → Providers** rather than passing them as environment variables. Saved keys are stored in `auth.json`, which the file tools refuse to open; the process environment has no such guard.

## Limitations

- **ChatGPT sign-in** needs one extra step. Its callback listens on `127.0.0.1` inside the container ([#109](https://github.com/amosblomqvist/learnharness/issues/109)), so after you approve, the browser shows "This site can't be reached". Within three minutes, run this and paste the address from the browser's address bar:

  ```sh
  read -r URL && docker compose exec learnharness \
    node -e 'fetch(process.argv[1]).then((r) =>
    console.log(r.status))' "$URL"
  ```

  `200` means connected. The sign-in is stored in the data volume, so this is needed once. GitHub Copilot and Grok use device codes instead and have not been tested in the container. API keys and custom endpoints are unaffected.
- **Claude Code** is not installed in the image.
- **A model server on your machine** is not at `localhost` from inside the container. With Docker Desktop, use `http://host.docker.internal:<port>` as the [custom endpoint](custom-providers.md) address.
- **Dictation** needs a secure context. `http://localhost` qualifies; other host names over plain HTTP do not.
- The image is built locally (about 1.1 GB). No image is published.
- Tested on Linux x86-64. Windows, macOS, and arm64 hosts use the same files but have not been tested.
