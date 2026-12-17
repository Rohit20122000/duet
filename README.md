# Duet

![Duet: Ask once. Claude and GPT work it out together.](docs/assets/social.png)

**[Website](https://rohit20122000.github.io/duet/)** · **[Download for Windows](../../releases/latest)**

**Claude and GPT working together on Windows.** Ask once and get one answer both models agree on, or describe some software and let one model build it while the other reviews every change.

![Duet chat: the final answer with an agreement score](docs/screenshots/chat-verdict.png)

- **Chat:** both models answer on their own, check each other's work, and a judge writes one final answer with an agreement score and a list of where they disagreed.
- **Build:** one model plans and writes the code, the other checks the plan and reviews every change, and tests run after each round. You approve the plan first, and you keep, commit or undo everything at the end.
- **Runs on your existing plans:** use your Claude and ChatGPT subscriptions through Claude Code and Codex, so there's no per-token bill. API keys are optional.
- **Private and locked down:** passcode lock, encrypted history and keys, a secret guard that hides passwords and keys before anything is sent, and guardrails on what the AI agents can do.

> Duet is an independent open-source project. It is not affiliated with, endorsed by or sponsored by Anthropic or OpenAI. "Claude", "Claude Code", "ChatGPT", "GPT" and "Codex" are trademarks of their owners. You need your own accounts with them, and their terms of use apply.

## Install (Windows 10/11)

1. Download `Duet-<version>-win-x64.zip` from the [Releases](../../releases) page, unzip it anywhere (for example `C:\Apps\Duet`) and double-click `Duet.exe`.
   The app isn't code-signed, so SmartScreen may say "Windows protected your PC". Click **More info**, then **Run anyway**.
2. Connect each side. You can use your plans, API keys, or both:
   - **Your Claude and ChatGPT plans (no extra cost):** install both CLIs and sign in once.
     - Claude Code: in PowerShell run `irm https://claude.ai/install.ps1 | iex`, then run `claude` and sign in.
     - Codex: run `npm install -g @openai/codex` (or the installer from OpenAI), then run `codex login` and choose **Sign in with ChatGPT**.
   - **API keys (optional, billed per token):** paste an Anthropic key and an OpenAI key in **Settings**. This is the leanest option for chat.
3. Building also needs **Git for Windows**: https://git-scm.com/download/win
4. Open **Settings** and check that both cards say "found". The two dots at the bottom left fill in when each side is ready.

### Build it yourself

```bash
git clone <this repo>
cd duet
npm install
npm start               # run the app
npm test                # engine tests, using fake CLIs and a fake API server (no keys needed)
npm run package:win     # builds dist/Duet-win32-x64/Duet.exe and a zip
```

## Screenshots

| Smart mode: they only debate what they disagree on | Approve the plan before anything is built |
|---|---|
| ![Smart mode](docs/screenshots/chat-settle.png) | ![Build plan approval](docs/screenshots/build-plan.png) |
| **Keep, commit or undo at the end** | **Usage: tokens per day, per model, per chat or build** |
| ![Build final](docs/screenshots/build-final.png) | ![Usage](docs/screenshots/usage.png) |
| **Pick a mode and ask anything** | **Light theme** |
| ![Start screen](docs/screenshots/chat-start.png) | ![Light theme](docs/screenshots/light-theme.png) |
| **Every build round, with tests and the review** | **App lock** |
| ![Build rounds](docs/screenshots/build-rounds.png) | ![Lock screen](docs/screenshots/lock.png) |

## How it chooses a connection

| | Chat | Building |
|---|---|---|
| **Automatic** (default) | API key if one is saved, otherwise the signed-in CLI | — |
| **API key** | Direct API call: fewest tokens | The CLI uses your key: billed per token |
| **Sign-in** | `claude -p` / `codex exec` with no tools | Your Claude / ChatGPT plan: no per-token bill |

## Chat modes

| Mode | Calls | What happens |
|---|---|---|
| **Smart** (default) | 3, or 6 short | Both answer → the judge checks whether they agree. If yes, it merges the answers and stops (3 calls). If not, each model defends or concedes only the contested points in a few lines, then the judge decides (6 calls, the extra 3 are short) |
| Quick compare | 2 | Both answer side by side |
| Deep debate | 3 + 2 × rounds | Answer → anonymous review and improved answer (one call each) → verdict. Rounds stop early when both agree |
| Writer + critic | 3 | The writer drafts, the other model critiques, the writer revises |

## Build loop

```
Plan (builder) → Check plan (reviewer) → You approve or edit the plan
→ Checkpoint → Build → Tests → Review of the diff → Fix … (until approved or the round limit)
→ You: Keep / Keep and commit / Undo everything / Ask for more changes
```

- The checkpoint is a snapshot commit kept under `refs/duet/checkpoints/…`. It never touches your branch, your staging area or your history. **Undo** puts the folder back exactly as it was.
- The builder and the reviewer each keep one CLI session that is resumed at every step, so neither re-reads the project from scratch. The reviewer gets the diff, not the whole codebase.
- The reviewer runs read-only. The builder can edit files, and run commands only if "Let the builder run commands" is on.
- After the first review, the reviewer only gets the changes since it last looked. Failing tests go straight back to the builder without a review.
- **Review my uncommitted changes** has both models review your current diff side by side.

## Security

- **App lock:** passcode (hashed with scrypt, never stored), throttled after 5 wrong tries, auto-lock after idle time, when Windows locks and when the PC sleeps. The lock is enforced in the main process: while locked, every request except unlock is refused.
- **Encryption at rest:** API keys and chat/build history are encrypted with Windows DPAPI (tied to your Windows account).
- **Secret guard:** API keys, tokens, passwords, private keys and credentials in URLs are replaced with `[REDACTED]` before anything is sent to a model. Secrets the builder writes into code are flagged before you commit.
- **Agent guardrails:** the reviewer is read-only. The builder can't `git push`, `git reset --hard`, wipe drives or pipe downloads into a shell, and Claude Code can't open `.env`, key or credential files. Codex runs in its workspace sandbox with no network.
- **Sealed app:** no remote pages or webviews, no camera, mic, location or notification permissions, dev tools off, every request checked against its sender. `Duet.exe` is hardened with Electron fuses (no run-as-Node, no `NODE_OPTIONS`, no debugger flags, app loads only from its archive).
- **Security log** in Settings: unlocks, wrong passcodes, key changes and blocked requests.

## Usage

The Usage page shows tokens per day (stacked Claude and GPT), totals, tokens by model and payment type, chat compared with build, and the biggest chats and builds. Add your API prices to see an estimated cost for calls paid by API key. Sign-in calls are covered by your plan.

## Develop

On Linux you can capture screenshots of the whole flow with the fake CLIs:
`xvfb-run -a npx electron --no-sandbox test/shoot.js`

## Project layout

```
src/main/
  main.js                 window, IPC, chat runs, task registry
  preload.js              the safe bridge the UI uses (window.duet)
  store.js                settings, encrypted keys and history (Windows DPAPI via safeStorage)
  security.js             app lock, auto-lock, throttling, security log
  secrets.js              secret guard (redaction and diff scanning)
  usage.js                usage log and summaries
  proc.js                 run CLIs (Windows .cmd shims, stdin prompts, kill process tree)
  providers/              Anthropic + OpenAI streaming APIs, and routing between API and CLI
  agents/cliAgents.js     drives `claude -p` and `codex exec --json`, normalises their events
  engines/debate.js       the chat debate
  engines/coding.js       the build loop (state machine with your approval gates)
  engines/git.js          checkpoint, diff, undo, commit
src/renderer/             the UI (plain JS, no build step)
  app.js  ui.js  styles.css  views/chat.js  views/build.js  views/settings.js
test/                     engine tests, fake CLIs, screenshot driver
```

Data lives in `%APPDATA%\Duet`: settings, encrypted keys and history.

## Contributing

Issues and pull requests are welcome. Please run `npm test` before opening a pull request. Never include real API keys, tokens or personal data in issues, logs or test files: the tests build fake keys at runtime on purpose.

## Ideas for next versions

- Competition mode: both build the same feature in separate git worktrees, then a judge picks the better one.
- Split mode: divide the plan between the two builders.
- A cost estimate in dollars when you use API keys.
- An installer with auto-update.

## License

[MIT](LICENSE)
