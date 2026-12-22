/** End to end through the actual packaged server, managed workers and a local
 * OpenAI-compatible test endpoint. Never inherits the user's model connections. */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { once } from 'node:events';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import puppeteer from 'puppeteer-core';
import { stopOwnedSmokeServer } from '../../../scripts/lib/owned-smoke-lifetime.mjs';
import { fen, task, explanation, alternative, plan, pgn } from './fixtures.mjs';

const root = path.resolve(import.meta.dirname, '../../..');
const payload = process.env.CHESS_PAYLOAD || path.join(root, '.next/standalone');
const chrome = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const runtime = process.env.CHESS_ELECTRON;
const token = randomBytes(32).toString('hex');
const headers = runtime ? { 'x-learnharness-desktop': token } : {};
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'lh-chess-test-'));
const data = path.join(home, 'data');
const auth = path.join(home, 'auth.json');
const profile = path.join(data, 'core-plugin-data/chess/schach-v1.json');
const memory = () => JSON.parse(fs.readFileSync(profile, 'utf8'));
const errors = [],
  requests = [];
let responseGate;
let server,
  browser,
  page,
  logs = '',
  serial = 0;
function choose(body) {
  const user = body.messages.find((m) => m.role === 'user');
  const prompt = typeof user.content === 'string' ? user.content : user.content[0].text;
  const info = JSON.parse(prompt.split('Kontext der Sitzung (Daten):\n')[1]);
  requests.push({ info, model: body.model });
  const last = body.messages.at(-1);
  if (last.role === 'tool' && !last.content.includes('suggestions'))
    console.error('Tool', JSON.stringify(last.content).slice(0, 320));
  if (info.type === 'review' && info.needsBoard && last.role !== 'tool')
    return ['inspect_position', { fen, moves: ['c4d5'] }];
  if (info.kind === 'dialog' && info.history.at(-1)?.text === 'Weiter zur nächsten Stellung.') {
    return [
      'submit_result',
      {
        result: {
          text: 'Welche Idee hast du mit dem Springer?',
          board: 'r3k3/5ppp/8/3N4/8/8/5PPP/6K1 w - - 0 1',
          solution: 'd5c7',
          forkTargets: ['a8', 'e8'],
        },
      },
    ];
  }
  const results = {
    guard: { timing: 'before', reply: info.regularReply, text: 'Welche Antwort droht?' },
    plan: { ...plan, evidence: info.positions?.includes(fen) ? plan.evidence : [] },
    recap: {
      text: 'Schauen wir auf den ersten Zug.',
      moments: [{ ply: 1, reason: 'Welche Felder bleiben offen?' }],
    },
    dialog: info.hintOnly
      ? { text: 'Prüfe, was den Springer bindet.' }
      : info.history.at(-1)?.text === 'Zeig mir eine konkrete Zugfolge.'
        ? explanation
        : info.branch
          ? { ...alternative, text: 'Eine Alternative zum Königszug.', origin: 'previous' }
          : info.needsBoard
            ? task
            : info.provisional && info.move
              ? alternative
              : { text: 'Vergleiche den Schutz beider Figuren.' },
  };
  return ['submit_result', { result: results[info.kind] }];
}
const endpoint = http.createServer(async (req, res) => {
  try {
    if (req.url.endsWith('/models'))
      return res.end(JSON.stringify({ data: [{ id: 'teacher' }, { id: 'planning' }] }));
    assert.equal(req.url, '/v1/chat/completions');
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const [name, args] = choose(JSON.parse(raw));
    if (responseGate) await responseGate.promise;
    const id = 'call_' + ++serial;
    const send = (delta, reason = null) =>
      res.write('data: ' + JSON.stringify({ id, choices: [{ index: 0, delta, finish_reason: reason }] }) + '\n\n');
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    send({
      role: 'assistant',
      tool_calls: [{ index: 0, id, type: 'function', function: { name, arguments: JSON.stringify(args) } }],
    });
    send({}, 'tool_calls');
    res.end('data: [DONE]\n\n');
  } catch (e) {
    errors.push(e.message);
    res.writeHead(400);
    res.end(e.message);
  }
});
async function listen(s) {
  s.listen(0, '127.0.0.1');
  await once(s, 'listening');
  return s.address().port;
}
const take = async (name) => {
  if (process.env.CHESS_SHOTS) {
    await delay(160);
    await page.screenshot({ path: path.join(process.env.CHESS_SHOTS, name + '.png') });
  }
};
try {
  const baseUrl = 'http://127.0.0.1:' + (await listen(endpoint)) + '/v1';
  const id = 'b'.repeat(32);
  fs.mkdirSync(data);
  fs.writeFileSync(
    auth,
    JSON.stringify({
      __learnharness_custom_provider_binding: JSON.stringify({ version: 1, id, baseUrl, authMode: 'keyless' }),
    })
  );
  const slot = (id) => ({ model: { provider: 'custom', id } });
  fs.writeFileSync(
    path.join(data, 'settings.json'),
    JSON.stringify({
      version: 1,
      models: { strong: slot('teacher'), cheap: slot('planning'), vision: slot('teacher') },
      customProvider: {
        baseUrl,
        credentialBindingId: id,
        authMode: 'keyless',
        models: ['teacher', 'planning'].map((id) => ({ id, context: 64000, maxTokens: 4096, reasoning: false })),
      },
    })
  );
  const probe = http.createServer(),
    port = await listen(probe);
  await new Promise((resolve) => probe.close(resolve));
  const origin = 'http://127.0.0.1:' + port;
  const env = {
    PATH: process.env.PATH,
    HOME: home,
    USERPROFILE: home,
    TMPDIR: home,
    LH_DATA_DIR: data,
    LH_AUTH_FILE: auth,
    LH_IGNORE_ENV_KEYS: '1',
    NODE_ENV: 'production',
    NEXT_TELEMETRY_DISABLED: '1',
    PORT: String(port),
    HOSTNAME: '127.0.0.1',
  };
  const args = runtime
    ? ['--require', path.resolve(payload, '../../server-title-guard.cjs'), 'server.js']
    : ['server.js'];
  server = spawn(runtime || process.execPath, args, {
    cwd: payload,
    env: {
      ...env,
      ...(runtime ? { ELECTRON_RUN_AS_NODE: '1', LH_DESKTOP_SERVER: '1', LH_DESKTOP_API_SECRET: token } : {}),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true,
  });
  for (const stream of [server.stdout, server.stderr])
    stream.on('data', (chunk) => {
      logs = (logs + chunk).slice(-6000);
    });
  for (let n = 0; !logs.includes('Ready in'); n++) {
    if (n > 200 || server.exitCode !== null) throw Error('Serverstart');
    await delay(100);
  }
  const plugins = await (await fetch(origin + '/api/plugins', { headers })).json();
  const plugin = plugins.plugins.find((p) => p.id === 'chess');
  assert.equal(plugin.origin, 'core');
  assert.equal(plugin.enabled, false);
  const enabled = await fetch(origin + '/api/plugins/chess', {
    method: 'PUT',
    headers: { ...headers, origin, 'content-type': 'application/json' },
    body: JSON.stringify({ enabled: true }),
  });
  assert.ok(enabled.ok, await enabled.text());
  browser = await puppeteer.launch({
    executablePath: chrome,
    headless: true,
    env,
    userDataDir: path.join(home, 'browser'),
    args: ['--disable-background-networking', '--disable-sync', '--no-first-run'],
  });
  page = await browser.newPage();
  page.setDefaultTimeout(9500);
  page.on('pageerror', (err) => errors.push(err.stack || err.message));
  page.on('response', (r) => {
    if (r.status() >= 400 && r.url().includes('/api/plugins')) errors.push(r.status() + ' ' + r.url());
  });
  await page.setRequestInterception(true);
  page.on('request', (r) => {
    const url = new URL(r.url());
    if (url.origin !== origin) return /^(data:|blob:)/.test(url.href) ? r.continue() : r.abort();
    return r.continue(url.pathname.startsWith('/api/') ? { headers: { ...r.headers(), ...headers } } : {});
  });
  const size = (width = 1350, height = 854) => page.setViewport({ width, height });
  await size();
  const wait = (selector) => page.waitForSelector(selector, { visible: true });
  const click = async (selector) => {
    await wait(selector);
    await page.click(selector);
  };
  const label = (s) => click('.lh-schach button[aria-label="' + s + '"]');
  const square = (s) => click('[data-sq="' + s + '"]');
  const button = async (text, scope = '.lh-schach') => {
    const handle = await page.waitForFunction(
      (text, scope) =>
        [...document.querySelectorAll(scope + ' button')].find(
          (b) => !b.disabled && b.offsetWidth && b.textContent.trim() === text
        ),
      {},
      text,
      scope
    );
    await handle.asElement().click();
    await handle.dispose();
  };
  const text = async (t) =>
    page.waitForFunction((t) => document.querySelector('.chessview')?.textContent.includes(t), {}, t);
  const idle = () =>
    page.waitForFunction(() => !document.querySelector('.pending') && !!document.querySelector('.room'));
  const goHome = async () => {
    await click('.brandname');
    await wait('.start');
  };
  const fill = async (sel, v) => {
    await wait(sel);
    await page.type(sel, v);
  };
  const finish = async () => {
    await button('Abschließen');
    await button('Abschließen und nachbereiten');
    await wait('.start');
  };
  await page.goto(origin + '/plugins/chess/board', { waitUntil: 'domcontentloaded' });
  await wait('.feature .open');
  await take('start');
  assert.equal(requests.length, 0);
  await click('.feature .open');
  await fill('.modal textarea', 'Ich suche Ideen.');
  await take('intro');
  await button('Zum Brett');
  await wait('.answer');
  await wait('.compose');
  await click('.responseTime');
  await text('Modellauftrag inkl.');
  await click('.responseTime');
  await take('first');
  const noSolution = async () => {
    assert.equal(
      await page.$$eval('.answer button', (nodes) =>
        nodes.some((b) => b.textContent.includes('Variante ansehen'))
      ),
      false
    );
    const first = Object.values(memory().sessions)[0].chat.find((m) => m.who === 'coach');
    assert.equal(first.solution, undefined);
    assert.deepEqual(first.steps, []);
  };
  await noSolution();
  await label('Hinweis');
  await text('Prüfe, was den Springer bindet.');
  await idle();
  await noSolution();
  assert.equal(await page.$$eval('.board .cell', (a) => a.length), 64);
  await square('c4');
  await square('d5');
  await wait('.draftmove');
  await label('Vorschlag zurücknehmen');
  await page.waitForSelector('.draftmove', { hidden: true });
  const center = (s) =>
    page.$eval('[data-sq="' + s + '"]', (e) => {
      const r = e.getBoundingClientRect();
      return [r.x + r.width / 2, r.y + r.height / 2];
    });
  const studentMarks = () =>
    page.$$eval('.board .student[data-mark], .board .student [data-mark]', (nodes) =>
      nodes.map((n) => n.dataset.mark).sort()
    );
  const doubleClick = async (sq) => page.mouse.click(...(await center(sq)), { count: 2 });
  const mark = async (sq) => page.mouse.click(...(await center(sq)), { button: 'right' });
  const arrow = async (from, to) => {
    await page.mouse.move(...(await center(from)));
    await page.mouse.down({ button: 'right' });
    await page.mouse.move(...(await center(to)), { steps: 6 });
    await page.mouse.up({ button: 'right' });
  };
  const submitWithMarks = async (name, scope, expected) => {
    responseGate = Promise.withResolvers();
    try {
      await button(name, scope);
      await wait('.pending');
      assert.deepEqual(await studentMarks(), expected);
    } finally {
      responseGate.resolve();
      responseGate = undefined;
    }
  };
  // Drag a marked piece, then edit only the targeted annotation.
  await mark('c4');
  await arrow('a1', 'a6');
  await page.mouse.move(...(await center('c4')));
  await page.mouse.down();
  await page.mouse.move(...(await center('d5')), { steps: 6 });
  await page.mouse.up();
  await wait('.draftmove');
  assert.deepEqual(await studentMarks(), ['a1a6', 'c4']);
  await square('c4');
  assert.deepEqual(await studentMarks(), ['a1a6']);
  await page.keyboard.down('Shift');
  await page.mouse.click(...(await center('c6')), { button: 'right' });
  await page.keyboard.up('Shift');
  await wait('[data-mark="c6:green"]');
  await square('b2');
  assert.deepEqual(await studentMarks(), ['a1a6', 'c6:green']);
  await arrow('b4', 'd5');
  await square('c4');
  assert.deepEqual(await studentMarks(), ['a1a6', 'c6:green']);
  await doubleClick('d5');
  assert.deepEqual(await studentMarks(), ['a1a6', 'c6:green']);
  await doubleClick('a4');
  assert.deepEqual(await studentMarks(), ['c6:green']);
  await mark('b3');
  await doubleClick('c6');
  assert.deepEqual(await studentMarks(), ['b3']);
  await arrow('a1', 'a6');
  await doubleClick('h3');
  assert.deepEqual(await studentMarks(), []);
  await wait('.draftmove');
  await label('Pfeil zeichnen');
  await square('e1');
  await square('e8');
  await label('Feld markieren');
  await square('e7');
  await fill('.compose textarea', 'Ich sehe die Fesselung.');
  const board = await page.$eval('.board', (e) => e.getBoundingClientRect().width);
  assert.ok(board > 450, 'Desktop board width ' + board);
  await take('room');
  await size(1030, 710);
  await take('compact');
  await size();
  await noSolution();
  await button('Zwischenfrage');
  await fill('.compose textarea', 'Zeig mir eine konkrete Zugfolge.');
  await button('Fragen');
  await text(explanation.text);
  await idle();
  await button('Variante ansehen');
  await button('Weiter', '.vcontrols');
  await button('Weiter', '.vcontrols');
  await text('Schritt 2 von 3');
  await take('variation');
  await button('Zurück', '.vcontrols');
  await button('Weiter', '.vcontrols');
  await mark('b3');
  await button('Zur Variante fragen');
  await fill('.variant textarea', 'Kann er stattdessen nach f8?');
  await submitWithMarks('Fragen', '.variant', ['b3']);
  await text('Eine Alternative');
  await idle();
  assert.equal(requests.at(-1).info.branch.step, 2);
  assert.deepEqual(requests.at(-1).info.marks, ['b3']);
  assert.deepEqual(await studentMarks(), ['e1e8', 'e7']);
  await button('Variante ansehen', '.answer:last-child');
  await button('Weiter', '.vcontrols');
  await text('König e8 → f8');
  await button('Zum Entwurf', '.vhead');
  await button('Zwischenfrage');
  await fill('.compose textarea', 'Und König f8?');
  await button('Fragen');
  await text('Der König kann');
  await idle();
  const asked = requests.find((r) => r.info.provisional && r.info.move).info;
  assert.ok(asked.draftFen.includes('3B4'));
  assert.deepEqual(asked.marks, ['e1e8', 'e7']);
  assert.equal(asked.move.uci, 'c4d5');
  await click('.answer:last-child .word:last-child');
  await text('Schritt 1 von 1');
  await page.keyboard.press('Escape');
  await goHome();
  await page.reload({ waitUntil: 'domcontentloaded' });
  await button('Stunde fortsetzen');
  await wait('.draftmove');
  assert.equal(await page.$eval('.compose textarea', (e) => e.value), 'Ich sehe die Fesselung.');
  await page.keyboard.down('Alt');
  await mark('d7');
  await page.keyboard.up('Alt');
  await submitWithMarks('Abschicken', '.compose', ['d7:blue', 'e1e8', 'e7']);
  await text('Vergleiche den Schutz');
  await idle();
  const submitted = requests.at(-1).info;
  assert.equal(submitted.move.uci, 'c4d5');
  assert.deepEqual(submitted.marks, ['e1e8', 'e7', 'd7:blue']);
  assert.deepEqual(submitted.history.at(-1).marks, submitted.marks);
  assert.deepEqual(await studentMarks(), []);
  await finish();
  await text(plan.title);
  await take('next');
  assert.equal(requests.at(-1).model, 'planning');
  assert.ok(memory().memory.evidence.length);
  assert.equal(memory().memory.hypotheses.length, 1);
  await click('.row');
  await wait('.compose');
  assert.equal(requests.at(-1).info.topic, 'Fesselungen');
  // A click at an overlap removes only the topmost of the user's drawings.
  await mark('e7');
  await arrow('e6', 'e8');
  await label('Brett drehen');
  await square('e7');
  assert.deepEqual(await studentMarks(), ['e7']);
  await square('e7');
  assert.deepEqual(await studentMarks(), []);
  await wait('.tint.teacher[data-mark="e7"]');
  await mark('a2');
  await arrow('h2', 'h7');
  await doubleClick('c2');
  assert.deepEqual(await studentMarks(), []);
  await wait('.tint.teacher[data-mark="e7"]');
  await mark('a2');
  await label('Eigene Markierungen entfernen');
  assert.deepEqual(await studentMarks(), []);
  await wait('.tint.teacher[data-mark="e7"]');
  await mark('b3');
  await fill('.compose textarea', 'Ich sehe eine Fesselung.');
  await submitWithMarks('Abschicken', '.compose', ['b3']);
  await text('Vergleiche den Schutz');
  await idle();
  assert.deepEqual(await studentMarks(), ['b3']);
  assert.deepEqual(requests.at(-1).info.teacherMarks, ['e7']);
  await fill('.compose textarea', 'Weiter zur nächsten Stellung.');
  await submitWithMarks('Abschicken', '.compose', ['b3']);
  await text('Welche Idee hast du mit dem Springer?');
  await idle();
  assert.deepEqual(requests.at(-1).info.marks, ['b3']);
  assert.deepEqual(await studentMarks(), []);
  await finish();
  await button('Lernprofil');
  await wait('.modal');
  await page.keyboard.press('Escape');
  await button('Partie spielen');
  await button('Frei');
  await button('Partie starten');
  await wait('.board');
  await mark('e4');
  await arrow('b1', 'c3');
  await square('e2');
  assert.deepEqual(await studentMarks(), ['b1c3', 'e4']);
  await square('e4');
  await page.waitForFunction(
    () =>
      document.querySelectorAll('.board .moved').length === 2 &&
      document.querySelector('.turn')?.textContent.includes('Weiß am Zug')
  );
  await idle();
  assert.deepEqual(await studentMarks(), []);
  await take('game');
  await mark('a5');
  await fill('.compose textarea', 'Worauf achten?');
  await button('Fragen');
  await text('Vergleiche den Schutz');
  await idle();
  assert.equal(Object.values(memory().sessions).at(-1).game.help.length, 1);
  assert.deepEqual(requests.at(-1).info.marks, ['a5']);
  assert.deepEqual(await studentMarks(), ['a5']);
  await button('Aufgeben', 'header');
  await button('Aufgeben', '.modal');
  await button('Gemeinsam analysieren');
  await wait('.moment');
  await label('Engine anzeigen');
  await wait('.engineRow');
  await label('Stellung merken');
  await wait('.movelist button');
  await take('analysis');
  await goHome();
  await button('Partie importieren');
  await wait('.filepick');
  const file = path.join(home, 'game.pgn');
  fs.writeFileSync(file, pgn);
  await (await page.$('.filepick')).uploadFile(file);
  await button('Importieren und analysieren');
  await wait('.moment');
  await label('Zum Ende');
  await text('Partieende');
  await take('import');
  await finish();
  await button('Partie spielen');
  await button('Partie starten');
  await wait('.board');
  await text('Trainingspartie');
  for (const [from, to] of [
    ['a2', 'a3'],
    ['h2', 'h3'],
  ]) {
    const game = Object.values(memory().sessions).at(-1);
    const rev = game.rev;
    await mark('f6');
    await square(from);
    await square(to);
    for (let i = 0; memory().sessions[game.id].rev === rev; i++) {
      if (i > 200) throw Error('Zug nicht gespeichert');
      await delay(50);
    }
    await idle();
    if (memory().sessions[game.id].game.hold) break;
    await page.waitForFunction(() => document.querySelector('.turn').innerText.includes('Weiß'));
  }
  await wait('.continue');
  assert.deepEqual(requests.at(-1).info.marks, ['f6']);
  assert.deepEqual(await studentMarks(), ['f6']);
  await button('Zug überdenken');
  await page.waitForSelector('.continue', { hidden: true });
  await idle();
  assert.deepEqual(await studentMarks(), []);
  await goHome();
  await click('button[aria-label="Plugin settings"]');
  await wait('.lh-schach-settings section button');
  await take('settings');
  assert.deepEqual(errors, []);
  console.log(
    'Schach E2E passed, ' + requests.length + ' offline model calls, all local Stockfish searches completed.'
  );
} catch (e) {
  console.error(logs, errors, 'calls', serial);
  if (page) {
    console.error((await page.evaluate(() => document.body.innerText)).slice(-1600));
    await take('failed');
  }
  throw e;
} finally {
  await browser?.close();
  if (server?.pid) await stopOwnedSmokeServer(server);
  endpoint.closeAllConnections();
  endpoint.close();
  fs.rmSync(home, { recursive: true, force: true });
}
