import { parsePgn } from './chess.js';

// Only construct service API endpoints. Never forward a user-provided URL, query,
// credentials or cookies. Even a server-supplied redirect must not escape this list.
async function download(url, signal, limit = 1_000_000) {
  const res = await fetch(url, {
    signal,
    redirect: 'error',
    headers: {
      'User-Agent': 'LearnHarness/0.9.2 (personal chess analysis)',
      Accept: url.startsWith('https://lichess.org/') ? 'application/x-chess-pgn' : 'application/json',
    },
  });
  if (!res.ok || !res.body)
    throw Error('Partie nicht öffentlich abrufbar (HTTP ' + res.status + '). Bitte die PGN einfügen.');
  let size = 0;
  const chunks = [];
  for await (const buf of res.body) {
    size += buf.length;
    if (size > limit) throw Error('Datei zu groß. Bitte einzelne PGN importieren.');
    chunks.push(buf);
  }
  return Buffer.concat(chunks).toString('utf8');
}
export async function importGame(input, parent) {
  if (typeof input !== 'string') throw Error('Link oder PGN benötigt.');
  if (!/^https?:\/\//i.test(input.trim())) return parsePgn(input);
  let u;
  try {
    u = new URL(input.trim());
  } catch {
    throw Error('Ungültiger Partielink.');
  }
  if (u.protocol !== 'https:' || u.port || u.username || u.password)
    throw Error('Öffentlichen HTTPS-Partielink verwenden.');
  const host = u.hostname.replace(/^www\./, '');
  const signal = AbortSignal.any([parent, AbortSignal.timeout(30000)]);
  const li = /^\/(?:game\/)?([a-zA-Z0-9]{8})(?:[a-zA-Z0-9]{4})?(?:\/(?:white|black))?\/?$/.exec(u.pathname);
  const cc =
    /^\/(?:(?:analysis\/)?game\/(live|daily)\/|(?:live|daily)\/game\/)([0-9]{4,16})(?:\/analysis)?\/?$/.exec(
      u.pathname
    );
  try {
    if (host === 'lichess.org' && li)
      return parsePgn(
        await download(
          'https://lichess.org/game/export/' + li[1] + '?evals=false&clocks=false&opening=false',
          signal
        )
      );
    if (host === 'chess.com' && cc) {
      const mode = cc[1] || (u.pathname.startsWith('/daily/') ? 'daily' : 'live');
      const id = cc[2];
      const { game } = JSON.parse(
        await download('https://www.chess.com/callback/' + mode + '/game/' + id, signal)
      );
      if (game?.isFinished === false) throw Error('Nur beendete Partien importieren.');
      const h = game?.pgnHeaders || {};
      if (typeof game?.pgn === 'string') return parsePgn(game.pgn);
      // The public archive contains standard PGN including promotions, unlike the
      // website move list. Keep only the selected game, never persist the archive.
      const date = game?.endTime
        ? new Date(Number(game.endTime) * (game.endTime < 1e12 ? 1000 : 1))
        : new Date(String(h.EndDate || h.Date).replaceAll('.', '-'));
      if (Number.isNaN(+date)) throw Error('Kein Partiedatum gefunden.');
      const month = date.toISOString().slice(0, 7).replace('-', '/');
      for (const player of [h.White, h.Black]) {
        if (!/^[a-zA-Z0-9_-]{1,60}$/.test(player || '')) continue;
        const { games } = JSON.parse(
          await download(
            'https://api.chess.com/pub/player/' + player.toLowerCase() + '/games/' + month,
            signal,
            24_000_000
          )
        );
        const found = games?.find((g) => g.url?.endsWith('/game/' + mode + '/' + id));
        if (found) return parsePgn(found.pgn);
      }
      throw Error('Partie noch nicht im öffentlichen Monatsarchiv.');
    }
  } catch (e) {
    throw Error('Abruf fehlgeschlagen. ' + e.message + ' Alternativ die PGN verwenden.');
  }
  throw Error('Bitte einen einzelnen Partielink von Lichess oder Chess.com verwenden.');
}
