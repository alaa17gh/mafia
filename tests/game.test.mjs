// End-to-end test of the game rules against a local Postgres, calling the
// functions exactly as the browser does (as the `anon` role).
import pg from 'pg';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

const db = new pg.Client({ host: '/tmp/pg', port: 5544, user: 'postgres', database: 'mafia_test' });
await db.connect();
await db.query('set role anon');

let passed = 0;
const ok = (name) => { passed++; console.log('  ✓', name); };
const tok = () => crypto.randomBytes(24).toString('hex');
const call = async (fn, ...args) => {
  const ph = args.map((_, i) => `$${i + 1}`).join(',');
  const { rows } = await db.query(`select public.${fn}(${ph}) as v`, args);
  return rows[0].v;
};
const fails = async (code, fn, ...args) => {
  await assert.rejects(call(fn, ...args), (e) => { assert.match(e.message, new RegExp(code)); return true; });
};

// players: { name, token, id }
async function makeRoom(names, settings) {
  const host = { name: names[0], token: tok() };
  const c = await call('create_room', host.name, host.token);
  host.id = c.player_id;
  const ps = [host];
  for (const n of names.slice(1)) {
    const p = { name: n, token: tok() };
    p.id = (await call('join_room', c.code, n, p.token)).player_id;
    ps.push(p);
  }
  if (settings) await call('update_settings', c.code, host.token, settings);
  return { code: c.code, ps, host };
}
const state = (code, p) => call('get_state', code, p.token);
async function rolesOf(code, ps) {
  // read every player's own view to learn roles (each sees only themselves)
  const out = {};
  for (const p of ps) out[(await state(code, p)).me.role] ??= [], out[(await state(code, p)).me.role].push(p);
  return out;
}

console.log('security');
await assert.rejects(db.query('select * from public.players'), /permission denied/);
await assert.rejects(db.query('select public._resolve_night(null::public.rooms)'), /permission denied/);
ok('anon cannot read tables or call internal helpers');

console.log('lobby');
{
  const { code, ps, host } = await makeRoom(['علي', 'حسن', 'زينب', 'مريم', 'كرار']);
  assert.match(code, /^\d{4}$/);
  await fails('NAME_TAKEN', 'join_room', code, 'علي', tok());
  await fails('ROOM_NOT_FOUND', 'join_room', '0000x', 'x', tok());
  const again = await call('join_room', code, 'ignored', ps[2].token);
  assert.equal(again.player_id, ps[2].id);
  ok('codes, duplicate names, rejoin with same token');

  await fails('NOT_HOST', 'start_game', code, ps[1].token);
  await fails('TOO_MANY_ROLES', 'start_game', code, host.token); // 6 roles on, 5 players
  await call('update_settings', code, host.token, { mafia: 2 });
  await fails('TOO_MANY_MAFIA', 'start_game', code, host.token); // 3 team of 5
  await call('update_settings', code, host.token, { mafia: 1, bettor: false });
  const s = await state(code, ps[3]);
  assert.equal(s.room.settings.bettor, false);
  assert.equal(s.room.settings.mafia, 1);
  ok('host settings validated (roles vs players, mafia count)');

  await call('kick_player', code, host.token, ps[4].id);
  assert.equal((await state(code, host)).players.length, 4);
  await fails('TOO_MANY_MAFIA', 'start_game', code, host.token); // 4 players: mafia+godfather is half
  ok('kick player');
}

console.log('full game: 5 players, mafia+godfather+doctor+detective+jester');
{
  const { code, ps, host } = await makeRoom(['علي', 'حسن', 'زينب', 'مريم', 'كرار'], { bettor: false });
  await call('start_game', code, host.token);
  const R = await rolesOf(code, ps);
  for (const r of ['mafia', 'godfather', 'doctor', 'detective', 'jester']) assert.equal(R[r]?.length, 1, r);
  const [mafia, god, doc, det, jest] = ['mafia', 'godfather', 'doctor', 'detective', 'jester'].map((r) => R[r][0]);
  ok('every role dealt once');

  // secrecy
  const ds = await state(code, det);
  assert.equal(ds.players.filter((p) => p.role).length, 1, 'detective sees only own role');
  const ms = await state(code, mafia);
  const seen = Object.fromEntries(ms.players.filter((p) => p.role).map((p) => [p.id, p.role]));
  assert.deepEqual(seen, { [mafia.id]: 'mafia', [god.id]: 'godfather' });
  assert.equal(ms.players.find((p) => p.id === god.id).teammate, true);
  const gs = await state(code, god);
  assert.equal(gs.players.find((p) => p.id === mafia.id).role, 'mafia');
  assert.equal(gs.me.action, null, 'godfather has no night action while mafia lives');
  ok('roles hidden; mafia and godfather see each other');

  await call('send_message', code, god.token, 'mafia', 'اقتل زينب');
  assert.equal((await state(code, mafia)).messages.length, 1);
  assert.equal((await state(code, det)).messages.length, 0);
  await fails('CHAT_CLOSED', 'send_message', code, det.token, 'mafia', 'hi');
  await fails('CHAT_CLOSED', 'send_message', code, det.token, 'public', 'hi'); // night
  ok('private mafia–godfather chat only reaches the two of them');

  // night 1: mafia targets detective, doctor protects detective → saved
  await fails('BAD_TARGET', 'night_action', code, mafia.token, god.id);
  await fails('BAD_TARGET', 'night_action', code, det.token, det.id);
  await call('night_action', code, mafia.token, det.id);
  assert.deepEqual((await state(code, god)).team_kills.map((k) => k.target), [det.id], 'godfather sees the kill');
  await call('night_action', code, doc.token, det.id);
  assert.equal((await state(code, host)).room.phase, 'night');
  await call('night_action', code, det.token, god.id); // last action → resolves
  let s = await state(code, det);
  assert.equal(s.room.phase, 'day');
  assert.equal(s.players.every((p) => p.alive), true);
  const inv = s.events.find((e) => e.kind === 'investigation');
  assert.equal(inv.payload.mafia, false, 'godfather reads innocent');
  assert.equal((await state(code, doc)).events.some((e) => e.kind === 'saved'), true);
  assert.equal((await state(code, jest)).events.some((e) => e.kind === 'investigation'), false);
  ok('night resolves itself once everyone acted; doctor save; godfather passes as innocent');

  // day → vote is the host's call
  await fails('NOT_HOST', 'advance', code, (ps.find((p) => p !== host)).token, 'day', 1);
  await call('advance', code, host.token, 'day', 1);
  await call('advance', code, host.token, 'day', 1); // double tap: no-op
  assert.equal((await state(code, host)).room.phase, 'vote');
  await call('send_message', code, jest.token, 'public', 'صوتوا علي 😂');
  ok('host moves day to vote; double tap is harmless');

  // vote out the jester
  for (const p of ps) if (p !== jest) await call('cast_vote', code, p.token, jest.id);
  assert.equal((await state(code, host)).room.phase, 'vote');
  await fails('BAD_TARGET', 'cast_vote', code, jest.token, jest.id);
  await call('cast_vote', code, jest.token, null); // last vote → resolves
  s = await state(code, det);
  assert.equal(s.players.find((p) => p.id === jest.id).alive, false);
  assert.equal(s.players.find((p) => p.id === jest.id).role, 'jester', 'role revealed on death');
  assert.ok(s.events.some((e) => e.kind === 'jester_won'));
  ok('jester voted out → jester wins');
  // alive: mafia, god, doc, det → 2 vs 2 → mafia wins
  assert.equal(s.room.status, 'finished');
  assert.equal(s.room.winner, 'mafia');
  assert.equal(s.players.filter((p) => p.role).length, 5, 'all roles revealed at the end');
  assert.equal(s.players.find((p) => p.id === jest.id).jester_won, true);
  ok('mafia wins at parity; end screen reveals all roles');

  await fails('NOT_HOST', 'play_again', code, mafia === host ? god.token : mafia.token);
  await call('play_again', code, host.token);
  s = await state(code, host);
  assert.equal(s.room.status, 'lobby');
  assert.equal(s.messages.length, 0);
  assert.equal(s.players.every((p) => p.alive && !p.role), true);
  ok('play again resets the room');
}

console.log('bettor + godfather takeover (6 players)');
{
  const { code, ps, host } = await makeRoom(['a1', 'b2', 'c3', 'd4', 'e5', 'f6'], { jester: false });
  await call('start_game', code, host.token);
  const R = await rolesOf(code, ps);
  const [mafia, god, doc, det, bet, cit] = ['mafia', 'godfather', 'doctor', 'detective', 'bettor', 'citizen'].map((r) => R[r][0]);
  await fails('BAD_TARGET', 'night_action', code, bet.token, bet.id);
  await call('night_action', code, bet.token, cit.id);
  const bs = await state(code, bet);
  assert.equal(bs.me.bet_target, cit.id);
  assert.equal((await state(code, cit)).players.find((p) => p.id === bet.id).role, null);
  await call('night_action', code, mafia.token, cit.id);
  await call('night_action', code, doc.token, doc.id);
  await call('night_action', code, det.token, mafia.id);
  let s = await state(code, det);
  assert.equal(s.events.find((e) => e.kind === 'investigation').payload.mafia, true);
  assert.ok(s.events.some((e) => e.kind === 'bettor_won' && e.payload.target === cit.id));
  assert.equal((await state(code, bet)).me.bet_won, true);
  ok('bettor wins when the mafia kills their pick; detective spots the mafia');

  // vote out the mafia → godfather takes over
  await call('advance', code, host.token, 'day', 1);
  for (const p of [god, doc, det, bet]) await call('cast_vote', code, p.token, mafia.id);
  await call('cast_vote', code, mafia.token, null);
  s = await state(code, god);
  assert.equal(s.me.promoted, true);
  assert.equal(s.me.action, 'kill');
  assert.ok(s.events.some((e) => e.kind === 'godfather_promoted'));
  assert.equal((await state(code, det)).events.some((e) => e.kind === 'godfather_promoted'), false);
  ok('godfather takes over the killing when the mafia is out (only the team is told)');

  // night 2: godfather kills detective, then a tie vote means no one leaves
  await call('night_action', code, god.token, det.id);
  await call('night_action', code, doc.token, bet.id);
  await call('night_action', code, det.token, god.id);
  s = await state(code, host);
  assert.equal(s.room.phase, 'day');
  await call('advance', code, host.token, 'day', 2);
  // alive: god, doc, bet → doc votes god, god votes doc, bet skips → tie → no elimination
  await call('cast_vote', code, doc.token, god.id);
  await call('cast_vote', code, god.token, doc.id);
  await call('cast_vote', code, bet.token, null);
  s = await state(code, host);
  assert.ok(s.events.some((e) => e.kind === 'no_elimination'));
  assert.equal(s.room.phase, 'night');
  // night 3: godfather kills doctor → 1 vs 1 → mafia wins
  await call('night_action', code, god.token, doc.id);
  await call('advance', code, host.token, 'night', 3); // doctor never acted: host ends the night
  s = await state(code, host);
  assert.equal(s.room.winner, 'mafia');
  ok('tie vote eliminates nobody; game ends');
}

console.log('town win + leaving');
{
  const { code, ps, host } = await makeRoom(['p1', 'p2', 'p3', 'p4'],
    { godfather: false, bettor: false, jester: false });
  await call('start_game', code, host.token);
  const R = await rolesOf(code, ps);
  const mafia = R.mafia[0];
  await call('night_action', code, mafia.token, R.citizen[0].id);
  await call('advance', code, host.token, 'night', 1);
  await call('advance', code, host.token, 'day', 1);
  const alive = (await state(code, host)).players.filter((p) => p.alive).map((p) => p.id);
  for (const p of ps) if (alive.includes(p.id) && p !== mafia) await call('cast_vote', code, p.token, mafia.id);
  await call('cast_vote', code, mafia.token, null);
  const s = await state(code, host);
  assert.equal(s.room.winner, 'town');
  ok('town wins when the mafia is voted out');

  await call('leave_room', code, host.token);
  const s2 = await state(code, ps[1]);
  assert.equal(s2.room.host_id, ps[1].id);
  ok('host leaving hands the room to the next player');
}

const { rows } = await db.query("select count(*)::int n, min(topic) t from realtime.sent");
assert.ok(rows[0].n > 10 && rows[0].t.startsWith('room-'));
ok(`realtime pings sent (${rows[0].n}), payload carries no game data`);
const leak = await db.query("select payload from realtime.sent where payload::text ~ 'role|mafia|target'");
assert.equal(leak.rowCount, 0);

console.log(`\n${passed} checks passed`);
await db.end();
