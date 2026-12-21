import fs from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

const initial = () => ({
  version: 1,
  revision: 0,
  settings: { coach: null, plan: null },
  sessions: {},
  memory: {
    goal: 'Eigene Zugideen finden und begründen',
    stages: [],
    current: 0,
    title: 'Kennenlernen am Brett',
    why: 'Erzähl mir, was du schon kannst. An ein paar Stellungen finden wir gemeinsam heraus, womit wir anfangen.',
    level: 4,
    strengths: [],
    difficulties: [],
    hypotheses: [],
    reviews: [],
    evidence: [],
  },
});
export function openStore(dir, signal) {
  fs.mkdirSync(dir, { recursive: true });
  const file = join(dir, 'schach-v1.json');
  let state;
  try {
    state = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (state?.version !== 1 || !state.sessions || !state.memory?.reviews || !Number.isSafeInteger(state.revision))
      throw Error('Unbekanntes Format der Schachdaten. Die Datei bleibt unverändert.');
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
    state = initial();
  }
  function change(update) {
    signal.throwIfAborted();
    const next = structuredClone(state);
    update(next);
    next.revision++;
    const tmp = join(dir, '.chess-' + randomUUID() + '.tmp');
    try {
      fs.writeFileSync(tmp, JSON.stringify(next), { flag: 'wx', mode: 0o600, flush: true });
      fs.renameSync(tmp, file);
      state = next;
    } finally {
      fs.rmSync(tmp, { force: true });
    }
  }
  const interrupted = Object.values(state.sessions).filter((s) => s.pending);
  if (interrupted.length)
    change((next) => {
      for (const { id } of interrupted) {
        const s = next.sessions[id];
        s.error = 'Bearbeitung unterbrochen. Du kannst sie erneut starten.';
        s.retry = s.pending;
        delete s.pending;
      }
    });
  return { get: () => state, change };
}

export function updateProfile(memory, report, s) {
  const { reviews, evidence, ...next } = report;
  const indexed = new Map(memory.reviews.map((r) => [r.topic.toLowerCase(), r]));
  for (const r of reviews) {
    const key = r.topic.trim().toLowerCase();
    indexed.set(key, { ...r, id: indexed.get(key)?.id || randomUUID(), source: s.id });
  }
  const observations = evidence.map((e) => ({ ...e, session: s.id, at: new Date().toISOString() }));
  return {
    ...next,
    reviews: [...indexed.values()].sort((a, b) => a.date.localeCompare(b.date)),
    evidence: [...memory.evidence, ...observations],
  };
}
