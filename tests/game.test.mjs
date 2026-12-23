// Plays whole games against the rules in worker/src/game.js, calling them the
// way the server does, and checks the rules and what each player can see.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { apply, newRoom, viewFor, buildDeck, normalizeSettings, GameError } from '../worker/src/game.js'

const tok = () => crypto.randomBytes(24).toString('hex')
let clock = Date.now()

function makeRoom(names, settings) {
  const room = newRoom(String(1000 + Math.floor(Math.random() * 9000)), clock)
  const call = (fn, p, args = {}) => apply(room, fn, args, p.token, ++clock).result
  const ps = names.map((name) => ({ name, token: tok() }))
  ps[0].id = call('create_room', ps[0], { name: ps[0].name }).player_id
  for (const p of ps.slice(1)) p.id = call('join_room', p, { name: p.name }).player_id
  if (settings) call('update_settings', ps[0], { settings })
  const fails = (code, fn, p, args) => assert.throws(() => call(fn, p, args), (e) => e instanceof GameError && e.code === code)
  const state = (p) => viewFor(room, room.players.find((x) => x.tokenHash === p.token).id, clock)
  const roles = () => {
    const out = {}
    for (const p of ps) (out[state(p).me.role] ??= []).push(p)
    return out
  }
  return { room, ps, host: ps[0], call, fails, state, roles }
}

test('lobby: names, rejoin, kick, host settings', () => {
  const { room, ps, host, call, fails, state } = makeRoom(['علي', 'حسن', 'زينب', 'مريم', 'كرار'])
  fails('NAME_TAKEN', 'join_room', { token: tok() }, { name: 'علي' })
  fails('BAD_NAME', 'join_room', { token: tok() }, { name: '   ' })
  assert.equal(call('join_room', ps[2], { name: 'ignored' }).player_id, ps[2].id, 'rejoin with same token')
  fails('NOT_IN_ROOM', 'start_game', { token: tok() })

  fails('NOT_HOST', 'start_game', ps[1])
  fails('TOO_MANY_ROLES', 'start_game', host) // 6 special roles by default, 5 players
  call('update_settings', host, { settings: { mafia: 2 } })
  fails('TOO_MANY_MAFIA', 'start_game', host) // team of 3 out of 5
  call('update_settings', host, { settings: { mafia: 1, bettor: 0 } })
  const s = state(ps[3])
  assert.equal(s.room.settings.bettor, 0)
  assert.equal(s.room.settings.mafia, 1)
  fails('NOT_HOST', 'update_settings', ps[1], { settings: { mafia: 2 } })

  call('kick_player', host, { player: ps[4].id })
  assert.equal(state(host).players.length, 4)
  fails('TOO_MANY_MAFIA', 'start_game', host) // 4 players: mafia + godfather is half
  assert.ok(room.version > 0)
})

test('role counts: validation, and the deck is exactly what the host set', () => {
  const S = (o) => normalizeSettings(o)
  assert.equal(buildDeck(S({}), 3).error, 'NOT_ENOUGH_PLAYERS')
  assert.equal(buildDeck(S({ mafia: 2, godfather: 1 }), 6).error, 'TOO_MANY_MAFIA') // 3 of 6 is half
  assert.equal(buildDeck(S({ mafia: 2, godfather: 1, doctor: 1, detective: 1, bettor: 0, jester: 0 }), 7).error, undefined)
  assert.equal(buildDeck(S({ mafia: 1, godfather: 0, doctor: 3, detective: 2, bettor: 0, jester: 0 }), 5).error, 'TOO_MANY_ROLES')
  assert.equal(buildDeck(S({ mafia: 1, godfather: 0, doctor: 1, detective: 1, bettor: 0, jester: 0, citizen: 3 }), 5).error, 'ROLE_COUNT_MISMATCH')
  assert.equal(S({ mafia: 0 }).mafia, 1, 'at least one mafia')
  assert.equal(S({ doctor: -3 }).doctor, 0)
  assert.equal(S({ citizen: 'auto' }).citizen, null)
  assert.equal(S({ doctor: true, jester: false }).doctor, 1, 'old on/off settings still read')

  // 8 players: 2 mafia, 1 godfather, 2 doctors, 1 detective, 2 citizens set by hand
  const g = makeRoom(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'],
    { mafia: 2, godfather: 1, doctor: 2, detective: 1, bettor: 0, jester: 0, citizen: 2 })
  g.call('start_game', g.host)
  const R = g.roles()
  const want = { mafia: 2, godfather: 1, doctor: 2, detective: 1, citizen: 2 }
  assert.deepEqual(Object.keys(R).sort(), Object.keys(want).sort())
  for (const [r, n] of Object.entries(want)) assert.equal(R[r].length, n, r)

  // the mafia team of three see each other, a citizen sees only themselves
  assert.equal(g.state(R.mafia[0]).players.filter((p) => p.teammate).length, 2)
  assert.equal(g.state(R.citizen[0]).players.filter((p) => p.role).length, 1)

  // two mafia agree on a target; two doctors: the one protecting the target saves them
  const [m1, m2] = R.mafia
  const victim = R.citizen[0]
  g.call('night_action', m1, { target: victim.id })
  g.call('night_action', m2, { target: victim.id })
  g.call('night_action', R.doctor[0], { target: R.doctor[0].id })
  g.call('night_action', R.detective[0], { target: m1.id })
  assert.equal(g.state(victim).room.phase, 'night')
  g.call('night_action', R.doctor[1], { target: victim.id }) // last action resolves the night
  const s = g.state(victim)
  assert.equal(s.room.phase, 'day')
  assert.equal(s.players.every((p) => p.alive), true)
  assert.ok(g.state(R.doctor[1]).events.some((e) => e.kind === 'saved'))
  assert.ok(!g.state(R.doctor[0]).events.some((e) => e.kind === 'saved'))

  // a hand-set citizen count must add up; "auto" fills the rest
  const h = makeRoom(['a', 'b', 'c', 'd', 'e'], { godfather: 0, bettor: 0, jester: 0, citizen: 2 })
  h.call('start_game', h.host) // 1 + 1 + 1 + 2 citizens = 5
  const k = makeRoom(['a', 'b', 'c', 'd', 'e', 'f'], { godfather: 0, bettor: 0, jester: 0, citizen: 2 })
  k.fails('ROLE_COUNT_MISMATCH', 'start_game', k.host)
  k.call('update_settings', k.host, { settings: { citizen: null } })
  k.call('start_game', k.host)
  assert.equal(k.roles().citizen.length, 3)
})

test('two godfathers both take over when the mafia is gone', () => {
  const g = makeRoom(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'],
    { mafia: 1, godfather: 2, doctor: 0, detective: 0, bettor: 0, jester: 0 })
  g.call('start_game', g.host)
  const R = g.roles()
  g.call('night_action', R.mafia[0], { target: R.citizen[0].id }) // only actor → resolves
  g.call('advance', g.host, { phase: 'day', day: 1 })
  for (const p of g.ps) if (g.state(p).me.alive && p !== R.mafia[0]) g.call('cast_vote', p, { target: R.mafia[0].id })
  g.call('cast_vote', R.mafia[0], { target: null })
  for (const gf of R.godfather) assert.equal(g.state(gf).me.action, 'kill')
  g.call('night_action', R.godfather[0], { target: R.citizen[1].id })
  assert.equal(g.state(g.host).room.phase, 'night', 'waits for the second godfather')
  g.call('night_action', R.godfather[1], { target: R.citizen[2].id })
  // tie (1–1): the latest pick wins
  assert.equal(g.state(R.citizen[2]).me.alive, false)
  assert.equal(g.state(R.citizen[1]).me.alive, true)
})

test('full game: 5 players, mafia + godfather + doctor + detective + jester', () => {
  const { ps, host, call, fails, state, roles } = makeRoom(['علي', 'حسن', 'زينب', 'مريم', 'كرار'], { bettor: 0 })
  call('start_game', host)
  const R = roles()
  for (const r of ['mafia', 'godfather', 'doctor', 'detective', 'jester']) assert.equal(R[r]?.length, 1, r)
  const [mafia, god, doc, det, jest] = ['mafia', 'godfather', 'doctor', 'detective', 'jester'].map((r) => R[r][0])

  // secrecy
  assert.equal(state(det).players.filter((p) => p.role).length, 1, 'detective sees only own role')
  const ms = state(mafia)
  assert.deepEqual(Object.fromEntries(ms.players.filter((p) => p.role).map((p) => [p.id, p.role])), { [mafia.id]: 'mafia', [god.id]: 'godfather' })
  assert.equal(ms.players.find((p) => p.id === god.id).teammate, true)
  assert.equal(state(god).players.find((p) => p.id === mafia.id).role, 'mafia')
  assert.equal(state(god).me.action, null, 'godfather has no night action while mafia lives')

  call('send_message', god, { channel: 'mafia', body: 'اقتل زينب' })
  assert.equal(state(mafia).messages.length, 1)
  assert.equal(state(det).messages.length, 0)
  fails('CHAT_CLOSED', 'send_message', det, { channel: 'mafia', body: 'hi' })
  fails('CHAT_CLOSED', 'send_message', det, { channel: 'public', body: 'hi' }) // night

  // night 1: mafia targets detective, doctor protects detective → saved
  fails('BAD_TARGET', 'night_action', mafia, { target: god.id })
  fails('BAD_TARGET', 'night_action', det, { target: det.id })
  call('night_action', mafia, { target: det.id })
  assert.deepEqual(state(god).team_kills.map((k) => k.target), [det.id], 'godfather sees the kill')
  call('night_action', doc, { target: det.id })
  assert.equal(state(host).room.phase, 'night')
  call('night_action', det, { target: god.id }) // last action → resolves
  let s = state(det)
  assert.equal(s.room.phase, 'day')
  assert.equal(s.players.every((p) => p.alive), true)
  assert.equal(s.events.find((e) => e.kind === 'investigation').payload.mafia, false, 'godfather reads innocent')
  assert.ok(state(doc).events.some((e) => e.kind === 'saved'))
  assert.ok(!state(jest).events.some((e) => e.kind === 'investigation'))

  // day → vote is the host's call; a double tap is harmless
  fails('NOT_HOST', 'advance', ps.find((p) => p !== host), { phase: 'day', day: 1 })
  call('advance', host, { phase: 'day', day: 1 })
  call('advance', host, { phase: 'day', day: 1 })
  assert.equal(state(host).room.phase, 'vote')
  call('send_message', jest, { channel: 'public', body: 'صوتوا علي' })

  for (const p of ps) if (p !== jest) call('cast_vote', p, { target: jest.id })
  assert.equal(state(host).room.phase, 'vote')
  fails('BAD_TARGET', 'cast_vote', jest, { target: jest.id })
  call('cast_vote', jest, { target: null }) // last vote → resolves
  s = state(det)
  assert.equal(s.players.find((p) => p.id === jest.id).alive, false)
  assert.equal(s.players.find((p) => p.id === jest.id).role, 'jester', 'role revealed on death')
  assert.ok(s.events.some((e) => e.kind === 'jester_won'))
  // alive: mafia, god, doc, det → 2 vs 2 → mafia wins
  assert.equal(s.room.status, 'finished')
  assert.equal(s.room.winner, 'mafia')
  assert.equal(s.players.filter((p) => p.role).length, 5, 'all roles revealed at the end')

  fails('NOT_HOST', 'play_again', mafia === host ? god : mafia)
  call('play_again', host)
  s = state(host)
  assert.equal(s.room.status, 'lobby')
  assert.equal(s.messages.length, 0)
  assert.equal(s.players.every((p) => p.alive && !p.role), true)
})

test('bettor + godfather takeover (6 players)', () => {
  const { host, call, fails, state, roles } = makeRoom(['a1', 'b2', 'c3', 'd4', 'e5', 'f6'], { jester: 0 })
  call('start_game', host)
  const R = roles()
  const [mafia, god, doc, det, bet, cit] = ['mafia', 'godfather', 'doctor', 'detective', 'bettor', 'citizen'].map((r) => R[r][0])
  fails('BAD_TARGET', 'night_action', bet, { target: bet.id })
  call('night_action', bet, { target: cit.id })
  assert.equal(state(bet).me.bet_target, cit.id)
  assert.equal(state(cit).players.find((p) => p.id === bet.id).role, null)
  call('night_action', mafia, { target: cit.id })
  call('night_action', doc, { target: doc.id })
  call('night_action', det, { target: mafia.id })
  let s = state(det)
  assert.equal(s.events.find((e) => e.kind === 'investigation').payload.mafia, true)
  assert.ok(s.events.some((e) => e.kind === 'bettor_won' && e.payload.target === cit.id))
  assert.equal(state(bet).me.bet_won, true)

  call('advance', host, { phase: 'day', day: 1 })
  for (const p of [god, doc, det, bet]) call('cast_vote', p, { target: mafia.id })
  call('cast_vote', mafia, { target: null })
  s = state(god)
  assert.equal(s.me.promoted, true)
  assert.equal(s.me.action, 'kill')
  assert.ok(s.events.some((e) => e.kind === 'godfather_promoted'))
  assert.ok(!state(det).events.some((e) => e.kind === 'godfather_promoted'), 'only the team is told')

  call('night_action', god, { target: det.id })
  call('night_action', doc, { target: bet.id })
  call('night_action', det, { target: god.id })
  assert.equal(state(host).room.phase, 'day')
  call('advance', host, { phase: 'day', day: 2 })
  // alive: god, doc, bet → tie → no elimination
  call('cast_vote', doc, { target: god.id })
  call('cast_vote', god, { target: doc.id })
  call('cast_vote', bet, { target: null })
  s = state(host)
  assert.ok(s.events.some((e) => e.kind === 'no_elimination'))
  assert.equal(s.room.phase, 'night')
  fails('SAME_PROTECT', 'night_action', doc, { target: bet.id }) // protected bet last night
  call('night_action', god, { target: doc.id })
  call('advance', host, { phase: 'night', day: 3 }) // doctor never acted: host ends the night
  assert.equal(state(host).room.winner, 'mafia')
})

test('town win + leaving', () => {
  const { ps, host, call, state, roles, room } = makeRoom(['p1', 'p2', 'p3', 'p4'], { godfather: 0, bettor: 0, jester: 0 })
  call('start_game', host)
  const R = roles()
  const mafia = R.mafia[0]
  call('night_action', mafia, { target: R.citizen[0].id })
  call('advance', host, { phase: 'night', day: 1 })
  call('advance', host, { phase: 'day', day: 1 })
  const alive = state(host).players.filter((p) => p.alive).map((p) => p.id)
  for (const p of ps) if (alive.includes(p.id) && p !== mafia) call('cast_vote', p, { target: mafia.id })
  call('cast_vote', mafia, { target: null })
  assert.equal(state(host).room.winner, 'town')

  apply(room, 'leave_room', {}, host.token, ++clock)
  assert.equal(state(ps[1]).room.host_id, ps[1].id, 'host leaving hands the room to the next player')

  const solo = makeRoom(['x1'])
  assert.equal(apply(solo.room, 'leave_room', {}, solo.host.token, ++clock).deleted, true, 'last one out deletes the room')
})
