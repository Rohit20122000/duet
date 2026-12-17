# Duet — notes for Claude Code

Electron app (plain JavaScript, no bundler). Main process in `src/main`, UI in `src/renderer`, loaded as classic scripts (not ES modules: module scripts are unreliable from file:// in packaged apps).

- Run `npm test` after changing anything in `src/main`. It uses the fake CLIs in `test/fakes` and a fake API server, so it needs no keys.
- To check the UI, run the screenshot driver on Linux: `xvfb-run -a npx electron --no-sandbox test/shoot.js`. It writes PNGs to `shots/`.
- To build the Windows app, run `npm run package:win`. It works from any OS and needs no Wine.
- Every model call goes through `providers/index.js` (chat) or `agents/cliAgents.js` (CLIs). Keep the UI event shape (`kind: delta | text | tool | cmd | file | status | warn`) stable.
- Prompts ask for `VERDICT: …` lines and a trailing JSON block. The parsers are in `engines/debate.js` and `engines/coding.js`. Update both sides together.
- Design: Claude is amber (`--claude`), GPT is teal (`--gpt`). The two colours only meet on results (the verdict edge and the agreement bar). There are no all-caps labels, and no shadows on cards.
