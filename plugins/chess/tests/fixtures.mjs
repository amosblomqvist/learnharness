import { dateKey } from '../src/chess.js';
export const fen = '4k3/4n3/8/3r4/2B5/8/8/4R1K1 w - - 0 1';
export const task = {
  text: 'Sieh dir den schwarzen Turm und den Springer an. Welche Idee hast du?',
  board: fen,
  solution: 'c4d5',
  forkTargets: [],
  marks: ['e7'],
};
export const explanation = {
  text: 'Hier ist die erbetene Zugfolge.',
  variation: [
    { move: 'c4d5', explain: 'Der Läufer nimmt den Turm (Lxd5).', marks: ['e1e8'] },
    { move: 'e8d7', explain: 'Der König geht nach d7 (Kd7).', marks: ['e7'] },
    { move: 'd5b3', explain: 'Der Läufer kehrt nach b3 zurück (Lb3).', marks: [] },
  ],
};
export const alternative = {
  text: 'Der König kann auch nach f8 ziehen (Kf8).',
  origin: 'draft',
  variation: [{ move: 'e8f8', explain: 'Der König verlässt die e-Linie.', marks: ['e7'] }],
};
export const plan = {
  goal: 'Eigene Zugideen prüfen',
  stages: ['Verteidiger erkennen', 'Die nächste Antwort prüfen'],
  current: 0,
  title: 'Welche Figur deckt wirklich?',
  why: 'Wir prüfen den Schutz vor einem Schlagzug.',
  strengths: ['Du findest den Schlagzug.'],
  difficulties: ['Die Antwort des Gegners voraussehen.'],
  hypotheses: ['Möglicherweise beendest du die Suche zu früh.'],
  level: 5,
  reviews: [{ date: dateKey(), topic: 'Fesselungen', why: 'Sieh dir an, was sich bewegen darf.' }],
  evidence: [
    { fen, ply: 0, observation: 'Du hast den Läuferzug gefunden.', check: 'Was passiert ohne Turm auf e1?' },
  ],
};
export const pgn = '[White "Ada"]\n[Black "Max"]\n[Result "0-1"]\n\n1. f3 e5 2. g4 Qh4# 0-1';
