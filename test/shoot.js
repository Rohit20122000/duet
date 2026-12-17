'use strict';
// Drives the real app (with fake CLIs) and saves screenshots. Run with:
//   xvfb-run -a npx electron test/shoot.js
const path = require('path');
const fs = require('fs');
const os = require('os');
const { app, BrowserWindow } = require('electron');

const OUT = process.env.SHOT_DIR || path.join(__dirname, '..', 'shots');
fs.mkdirSync(OUT, { recursive: true });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'duet-shot-'));
process.env.DUET_DATA_DIR = path.join(tmp, 'data');
process.env.FAKE_STATE = path.join(tmp, 'state');
process.env.FAKE_RICH = '1';
process.env.FAKE_DELAY = process.env.FAKE_DELAY || '35';
fs.mkdirSync(process.env.DUET_DATA_DIR, { recursive: true });
const fakeClaude = path.join(__dirname, 'fakes', 'fake-claude.js');
const fakeCodex = path.join(__dirname, 'fakes', 'fake-codex.js');
fs.chmodSync(fakeClaude, 0o755);
fs.chmodSync(fakeCodex, 0o755);
fs.writeFileSync(path.join(process.env.DUET_DATA_DIR, 'settings.json'), JSON.stringify({
  claude: { cliPath: fakeClaude, chatVia: 'cli', cliModel: 'sonnet' },
  gpt: { cliPath: fakeCodex, chatVia: 'cli', cliModel: 'gpt-5.6-sol' },
  debate: { mode: 'smart', rounds: 1, judge: 'claude' },
  theme: process.env.SHOT_THEME || 'dark',
}));
const proj = path.join(tmp, 'photo-renamer');
fs.mkdirSync(proj);
fs.writeFileSync(path.join(proj, 'README.md'), '# Photo renamer\n');

app.commandLine.appendSwitch('no-sandbox');
app.commandLine.appendSwitch('disable-gpu');
app.commandLine.appendSwitch('force-device-scale-factor', '1');

require('../src/main/main.js');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

app.on('browser-window-created', (_e, win) => {
  win.setSize(1440, 900);
  win.webContents.on('console-message', (_ev, level, message) => { if (level >= 2) console.log('[renderer]', message); });
  win.webContents.once('did-finish-load', async () => {
    const js = (code) => win.webContents.executeJavaScript(code, true);
    const shot = async (name) => {
      await sleep(350);
      const img = await win.webContents.capturePage();
      fs.writeFileSync(path.join(OUT, `${name}.png`), img.toPNG());
      console.log('shot', name);
    };
    const waitFor = async (code, ms = 30000) => {
      const end = Date.now() + ms;
      while (Date.now() < end) { if (await js(code)) return true; await sleep(200); }
      console.log('timeout waiting for', code);
      return false;
    };
    try {
      await sleep(1500);
      await shot('01-chat-empty');

      await js(`(() => { const ta = document.querySelector('.composer textarea'); ta.value = 'Write a SQL query that finds customers who placed at least one order in every month of this year. Explain edge cases.'; ta.dispatchEvent(new Event('input')); document.querySelector('.send').click(); })()`);
      await sleep(2300);
      await shot('02-chat-live');
      await waitFor(`!!document.querySelector('.verdict .md') && !document.querySelector('.send.stop')`, 60000);
      await sleep(500);
      await js(`document.querySelector('.main .scroll').scrollTop = 0`);
      await shot('03-chat-verdict');
      await js(`(() => { document.querySelector('details.process').open = true; const s = document.querySelector('.main .scroll'); s.scrollTop = document.querySelector('details.process').offsetTop - 40; })()`);
      await shot('04-chat-process');

      await js(`document.getElementById('usageBtn').click()`);
      await sleep(1200);
      await shot('04b-usage');

      await js(`document.getElementById('newBuildBtn').click()`);
      await sleep(1500);
      await shot('05-build-new');

      await js(`(async () => { const st = await window.duet.task.create({ cwd: ${JSON.stringify(proj)}, request: 'Make a Windows tool in Python that renames the photos in a folder by the date they were taken, with a dry-run option and tests.', planReviewRounds: 1, maxRounds: 2, testCmd: 'node -e "console.log(\\'4 passed\\')"' }); await window.App.refreshHistory(); window.App.go('build', st.id); })()`);
      await sleep(1200);
      await shot('06-build-planning');
      await waitFor(`!!document.querySelector('.plan-actions .btn.primary')`, 60000);
      await sleep(400);
      await shot('07-build-approve');
      await js(`document.querySelector('.plan-actions .btn.primary').click()`);
      await sleep(1800);
      await shot('08-build-running');
      await waitFor(`!!document.querySelector('.final-bar .btn.danger')`, 90000);
      await sleep(400);
      await shot('09-build-final');
      await js(`[...document.querySelectorAll('.tab')].find(t => t.textContent.includes('Build rounds')).click()`);
      await shot('10-build-rounds');

      await js(`document.getElementById('usageBtn').click()`);
      await sleep(1200);
      await shot('10b-usage-after-build');

      await js(`document.getElementById('settingsBtn').click()`);
      await sleep(1200);
      await shot('11-settings');
      await js(`(() => { const s = document.querySelector('.sec h2 .ico'); document.querySelector('.main .scroll').scrollTop = s.closest('.sec').offsetTop - 30; })()`);
      await sleep(300);
      await shot('11b-security');
      await js(`window.duet.security.setPasscode('', 'blue-river-42').then(() => window.duet.security.lock())`);
      await sleep(900);
      await js(`(() => { const i = document.querySelector('.lock-box input'); i.value = 'wrong-one'; document.querySelector('.lock-box form').requestSubmit(); })()`);
      await sleep(900);
      await shot('11c-locked');
      await js(`(() => { const i = document.querySelector('.lock-box input'); i.value = 'blue-river-42'; document.querySelector('.lock-box form').requestSubmit(); })()`);
      await sleep(1500);
      await shot('11d-unlocked');

      await js(`(async () => { await window.duet.settings.save({ theme: 'light' }); await window.App.loadSettings(); const first = document.querySelector('.hist-item'); [...document.querySelectorAll('.hist-item')].find(x => x.querySelector('.t').textContent.startsWith('Write a SQL')).click(); })()`);
      await sleep(1200);
      await shot('12-light-chat');
    } catch (e) {
      console.error('shoot failed', e);
    }
    app.quit();
  });
});
