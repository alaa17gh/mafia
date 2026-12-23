// Mafia game rules. Pure functions over one room object, no I/O, so the same
// code runs inside the Durable Object and in the Node tests.
//
// A room lives in one Durable Object, which handles one request at a time,
// so nothing here needs locking.

export class GameError extends Error {
  constructor(code) {
    super(code)
    this.code = code
  }
}
const fail = (code) => { throw new GameError(code) }

export const ROOM_TTL_MS = 12 * 60 * 60 * 1000 // idle rooms are removed after 12 hours
export const MAX_PLAYERS = 10
export const MIN_PLAYERS = 4
export const MAX_MESSAGES = 200

// Roles the host can set a count for. citizen = null means "fill the rest".
export const SPECIAL_ROLES = ['mafia', 'godfather', 'doctor', 'detective', 'bettor', 'jester']
export const DEFAULT_SETTINGS = {
  mafia: 1, godfather: 1, doctor: 1, detective: 1, bettor: 1, jester: 1,
  citizen: null,
  reveal_on_death: true,
}

export const isTeam = (role) => role === 'mafia' || role === 'godfather'

const uid = () => crypto.randomUUID()
const iso = (ms) => new Date(ms).toISOString()

export function newRoom(code, now) {
  return {
    code,
    hostId: null,
    status: 'lobby', // lobby | playing | finished
    phase: 'lobby', // lobby | night | day | vote | ended
    day: 0,
    settings: { ...DEFAULT_SETTINGS },
    winner: null,
    version: 0,
    createdAt: now,
    updatedAt: now,
    seq: 0, // ordering for actions/votes ("latest wins" ties)
    nextEventId: 1,
    nextMessageId: 1,
    players: [],
    nightActions: [],
    votes: [],
    messages: [],
    events: [],
  }
}

// ── settings ──────────────────────────────────────────────────────

const clampInt = (v, lo, hi, dflt) => {
  const n = Number.parseInt(v, 10)
  if (!Number.isFinite(n)) return dflt
  return Math.min(hi, Math.max(lo, n))
}

// Accepts the new count settings and the old on/off ones (true = 1).
export function normalizeSettings(input, prev = DEFAULT_SETTINGS) {
  const n = input && typeof input === 'object' ? input : {}
  const pick = (k) => (n[k] === undefined ? prev[k] : n[k])
  const count = (k, lo) => {
    const v = pick(k)
    return clampInt(v === true ? 1 : v === false ? 0 : v, lo, MAX_PLAYERS, prev[k] ?? 0)
  }
  const out = {}
  for (const r of SPECIAL_ROLES) out[r] = count(r, r === 'mafia' ? 1 : 0)
  const c = pick('citizen')
  out.citizen = c === null || c === 'auto' || c === undefined ? null : clampInt(c, 0, MAX_PLAYERS, 0)
  const rv = pick('reveal_on_death')
  out.reveal_on_death = rv === undefined ? true : Boolean(rv)
  return out
}

// The deck the settings describe for n players, or the reason it can't be dealt.
export function buildDeck(s, n) {
  if (n < MIN_PLAYERS) return { error: 'NOT_ENOUGH_PLAYERS' }
  const team = s.mafia + s.godfather
  const specials = SPECIAL_ROLES.reduce((a, r) => a + s[r], 0)
  // The mafia team must be fewer than half: at half they have already won.
  if (team * 2 >= n) return { error: 'TOO_MANY_MAFIA' }
  if (specials > n) return { error: 'TOO_MANY_ROLES' }
  if (s.citizen !== null && specials + s.citizen !== n) return { error: 'ROLE_COUNT_MISMATCH' }
  const deck = []
  for (const r of SPECIAL_ROLES) for (let i = 0; i < s[r]; i++) deck.push(r)
  while (deck.length < n) deck.push('citizen')
  return { deck }
}

// ── helpers ───────────────────────────────────────────────────────

const player = (room, id) => room.players.find((p) => p.id === id)
const alivePlayers = (room) => room.players.filter((p) => p.alive)
const reveal = (room) => room.settings.reveal_on_death !== false
const publicRole = (room, role) => (reveal(room) ? role : null)

function event(room, now, kind, payload = {}, audience = 'all', playerId = null, day = room.day) {
  room.events.push({ id: room.nextEventId++, day, kind, payload, audience, playerId, at: now })
}

export function actionKind(p) {
  if (!p.alive || p.left) return null
  if (p.role === 'mafia') return 'kill'
  if (p.role === 'godfather' && p.promoted) return 'kill'
  if (p.role === 'doctor') return 'protect'
  if (p.role === 'detective') return 'investigate'
  if (p.role === 'bettor' && !p.betTarget) return 'bet'
  return null
}

function checkBettor(room, now, target) {
  for (const b of room.players) {
    if (b.role === 'bettor' && b.betTarget === target && !b.betWon) {
      b.betWon = true
      event(room, now, 'bettor_won', { bettor: b.id, target })
    }
  }
}

// When the last mafia member dies, the godfather takes over the killing.
function promoteGodfather(room, now) {
  if (room.players.some((p) => p.role === 'mafia' && p.alive)) return
  for (const g of room.players) {
    if (g.role === 'godfather' && g.alive && !g.promoted) {
      g.promoted = true
      event(room, now, 'godfather_promoted', { player: g.id }, 'mafia')
    }
  }
}

function checkWin(room, now) {
  const alive = alivePlayers(room)
  const team = alive.filter((p) => isTeam(p.role)).length
  const others = alive.length - team
  let winner
  if (team === 0) winner = 'town'
  else if (team >= others) winner = 'mafia'
  else return false
  room.status = 'finished'
  room.phase = 'ended'
  room.winner = winner
  event(room, now, 'game_over', { winner })
  return true
}

function nightComplete(room) {
  return room.players.every((p) => {
    const k = actionKind(p)
    return !k || room.nightActions.some((a) => a.night === room.day && a.actor === p.id && a.kind === k)
  })
}

function resolveNight(room, now) {
  const night = room.day
  const acts = room.nightActions.filter((a) => a.night === night)

  // mafia target: most votes, ties go to the latest vote
  const tally = new Map()
  for (const a of acts.filter((a) => a.kind === 'kill')) {
    const t = tally.get(a.target) || { n: 0, last: 0 }
    tally.set(a.target, { n: t.n + 1, last: Math.max(t.last, a.seq) })
  }
  let kill = null
  let best = null
  for (const [target, t] of tally) {
    if (!best || t.n > best.n || (t.n === best.n && t.last > best.last)) { best = t; kill = target }
  }

  const protects = acts.filter((a) => a.kind === 'protect')

  // detective results, private to the detective. The godfather reads as innocent.
  for (const a of acts.filter((a) => a.kind === 'investigate')) {
    const t = player(room, a.target)
    event(room, now, 'investigation', { target: a.target, mafia: t?.role === 'mafia' }, 'player', a.actor)
  }

  // a bettor who never picked gets a random target
  for (const b of room.players) {
    if (b.role === 'bettor' && b.alive && !b.betTarget) {
      const pool = alivePlayers(room).filter((p) => p.id !== b.id)
      if (pool.length) {
        b.betTarget = pool[Math.floor(Math.random() * pool.length)].id
        event(room, now, 'bet_auto', { target: b.betTarget }, 'player', b.id)
      }
    }
  }

  const savers = protects.filter((a) => a.target === kill)
  if (kill && savers.length) {
    for (const d of savers) event(room, now, 'saved', { target: kill }, 'player', d.actor)
    event(room, now, 'night_result', { killed: null })
  } else if (kill) {
    const v = player(room, kill)
    v.alive = false
    event(room, now, 'night_result', { killed: kill, role: publicRole(room, v.role) })
    checkBettor(room, now, kill)
  } else {
    event(room, now, 'night_result', { killed: null })
  }

  promoteGodfather(room, now)
  if (!checkWin(room, now)) room.phase = 'day'
}

function resolveVote(room, now) {
  const day = room.day
  const votes = room.votes.filter((v) => v.day === day)
  const counts = new Map()
  for (const v of votes) {
    if (v.target && player(room, v.target)?.alive) counts.set(v.target, (counts.get(v.target) || 0) + 1)
  }
  const sorted = [...counts.entries()].sort((a, b) => b[1] - a[1])
  const skips = votes.filter((v) => !v.target).length
  const [top, topN] = sorted[0] || [null, 0]
  const secondN = sorted[1]?.[1] || 0

  if (top && secondN < topN && topN > skips) {
    const t = player(room, top)
    t.alive = false
    event(room, now, 'voted_out', { target: top, votes: topN, role: publicRole(room, t.role) })
    if (t.role === 'jester') {
      t.jesterWon = true
      event(room, now, 'jester_won', { player: top })
    }
    checkBettor(room, now, top)
  } else {
    event(room, now, 'no_elimination', {})
  }

  promoteGodfather(room, now)
  if (!checkWin(room, now)) {
    room.phase = 'night'
    room.day += 1
  }
}

function clearRound(room) {
  room.nightActions = []
  room.votes = []
  room.events = []
  room.messages = []
}

const cleanName = (name) => {
  const n = typeof name === 'string' ? name.trim() : ''
  if ([...n].length < 1 || [...n].length > 20) fail('BAD_NAME')
  return n
}

function addPlayer(room, name, tokenHash, now) {
  const seat = room.players.reduce((m, p) => Math.max(m, p.seat), 0) + 1
  const p = {
    id: uid(), tokenHash, name, seat, alive: true, left: false, role: null,
    promoted: false, betTarget: null, betWon: false, jesterWon: false, joinedAt: now,
  }
  room.players.push(p)
  return p
}

function auth(room, tokenHash) {
  const p = room.players.find((x) => x.tokenHash === tokenHash)
  if (!p) fail('NOT_IN_ROOM')
  return p
}
const requireHost = (room, p) => { if (room.hostId !== p.id) fail('NOT_HOST') }
const requireLobby = (room) => { if (room.status !== 'lobby') fail('NOT_IN_LOBBY') }

// ── public API ────────────────────────────────────────────────────
// Each returns { result, changed, deleted }. `changed` bumps the version and
// pushes fresh state to everyone connected.

export function createRoom(room, { name }, tokenHash, now) {
  const n = cleanName(name)
  const p = addPlayer(room, n, tokenHash, now)
  room.hostId = p.id
  return { result: { code: room.code, player_id: p.id }, changed: true }
}

export function joinRoom(room, { name }, tokenHash, now) {
  const existing = room.players.find((x) => x.tokenHash === tokenHash)
  if (existing) return { result: { code: room.code, player_id: existing.id } } // rejoin
  if (room.status !== 'lobby') fail('GAME_IN_PROGRESS')
  const n = cleanName(name)
  if (room.players.length >= MAX_PLAYERS) fail('ROOM_FULL')
  if (room.players.some((x) => x.name.toLowerCase() === n.toLowerCase())) fail('NAME_TAKEN')
  const p = addPlayer(room, n, tokenHash, now)
  return { result: { code: room.code, player_id: p.id }, changed: true }
}

export function leaveRoom(room, _args, tokenHash, now) {
  const p = auth(room, tokenHash)
  if (room.status === 'playing') {
    p.alive = false
    p.left = true
    event(room, now, 'left', { player: p.id })
    promoteGodfather(room, now)
    checkWin(room, now)
  } else {
    room.players = room.players.filter((x) => x.id !== p.id)
  }
  if (room.hostId === p.id) {
    const next = room.players
      .filter((x) => !x.left && x.id !== p.id)
      .sort((a, b) => a.joinedAt - b.joinedAt || a.seat - b.seat)[0]
    if (!next) return { result: null, deleted: true }
    room.hostId = next.id
  }
  return { result: null, changed: true }
}

export function kickPlayer(room, { player: target }, tokenHash) {
  const p = auth(room, tokenHash)
  requireHost(room, p)
  requireLobby(room)
  if (target === p.id) fail('BAD_TARGET')
  room.players = room.players.filter((x) => x.id !== target)
  return { result: null, changed: true }
}

export function updateSettings(room, { settings }, tokenHash) {
  const p = auth(room, tokenHash)
  requireHost(room, p)
  requireLobby(room)
  room.settings = normalizeSettings(settings, room.settings)
  return { result: null, changed: true }
}

export function startGame(room, _args, tokenHash, now) {
  const p = auth(room, tokenHash)
  requireHost(room, p)
  requireLobby(room)
  const { deck, error } = buildDeck(room.settings, room.players.length)
  if (error) fail(error)
  clearRound(room)
  // shuffle (Fisher–Yates)
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]]
  }
  room.players.forEach((pl, i) => {
    Object.assign(pl, { role: deck[i], alive: true, left: false, promoted: false, betTarget: null, betWon: false, jesterWon: false })
  })
  room.status = 'playing'
  room.phase = 'night'
  room.day = 1
  room.winner = null
  event(room, now, 'game_started', { players: deck.length })
  return { result: null, changed: true }
}

export function nightAction(room, { target }, tokenHash, now) {
  const p = auth(room, tokenHash)
  if (room.phase !== 'night') fail('WRONG_PHASE')
  const kind = actionKind(p)
  if (!kind) fail('NO_ACTION')
  const t = player(room, target)
  if (!t || !t.alive) fail('BAD_TARGET')
  if (kind === 'kill' && isTeam(t.role)) fail('BAD_TARGET')
  if ((kind === 'investigate' || kind === 'bet') && t.id === p.id) fail('BAD_TARGET')
  if (kind === 'protect') {
    const last = room.nightActions.find((a) => a.night === room.day - 1 && a.actor === p.id && a.kind === 'protect')
    if (last && last.target === t.id) fail('SAME_PROTECT')
  }
  room.nightActions = room.nightActions.filter((a) => !(a.night === room.day && a.actor === p.id && a.kind === kind))
  room.nightActions.push({ night: room.day, actor: p.id, kind, target: t.id, seq: ++room.seq })
  if (kind === 'bet') p.betTarget = t.id
  if (nightComplete(room)) resolveNight(room, now)
  return { result: null, changed: true }
}

// The host moves the game on (no timers: the group talks on a call).
// phase/day guard against a double tap moving two phases.
export function advance(room, { phase, day }, tokenHash, now) {
  const p = auth(room, tokenHash)
  requireHost(room, p)
  if (room.phase !== phase || room.day !== Number(day)) return { result: null }
  if (room.phase === 'night') resolveNight(room, now)
  else if (room.phase === 'day') room.phase = 'vote'
  else if (room.phase === 'vote') resolveVote(room, now)
  else return { result: null }
  return { result: null, changed: true }
}

export function castVote(room, { target }, tokenHash, now) {
  const p = auth(room, tokenHash)
  if (room.phase !== 'vote') fail('WRONG_PHASE')
  if (!p.alive) fail('DEAD')
  const tgt = target || null
  if (tgt && (tgt === p.id || !player(room, tgt)?.alive)) fail('BAD_TARGET')
  room.votes = room.votes.filter((v) => !(v.day === room.day && v.voter === p.id))
  room.votes.push({ day: room.day, voter: p.id, target: tgt, seq: ++room.seq })
  const done = alivePlayers(room).every((pl) => room.votes.some((v) => v.day === room.day && v.voter === pl.id))
  if (done) resolveVote(room, now)
  return { result: null, changed: true }
}

export function sendMessage(room, { channel, body }, tokenHash, now) {
  const p = auth(room, tokenHash)
  const b = typeof body === 'string' ? body.trim() : ''
  if ([...b].length < 1 || [...b].length > 300) fail('BAD_MESSAGE')
  if (channel === 'public') {
    if (room.status === 'playing' && !(p.alive && (room.phase === 'day' || room.phase === 'vote'))) fail('CHAT_CLOSED')
  } else if (channel === 'mafia') {
    if (room.status !== 'playing' || !isTeam(p.role) || !p.alive) fail('CHAT_CLOSED')
  } else {
    fail('BAD_CHANNEL')
  }
  room.messages.push({ id: room.nextMessageId++, channel, sender: p.id, body: b, at: now })
  if (room.messages.length > MAX_MESSAGES) room.messages.splice(0, room.messages.length - MAX_MESSAGES)
  return { result: null, changed: true }
}

export function playAgain(room, _args, tokenHash) {
  const p = auth(room, tokenHash)
  requireHost(room, p)
  if (room.status !== 'finished') fail('NOT_FINISHED')
  room.players = room.players.filter((x) => !x.left)
  clearRound(room)
  for (const pl of room.players) {
    Object.assign(pl, { role: null, alive: true, promoted: false, betTarget: null, betWon: false, jesterWon: false })
  }
  room.status = 'lobby'
  room.phase = 'lobby'
  room.day = 0
  room.winner = null
  return { result: null, changed: true }
}

// Everything one player is allowed to see, in one read.
export function viewFor(room, playerId, now) {
  const p = player(room, playerId)
  if (!p) fail('NOT_IN_ROOM')
  const team = isTeam(p.role) && room.status !== 'lobby'
  const done = room.status === 'finished'
  const rv = reveal(room)
  const votedToday = (id) => room.votes.some((v) => v.day === room.day && v.voter === id)

  const players = [...room.players].sort((a, b) => a.seat - b.seat).map((x) => ({
    id: x.id, name: x.name, seat: x.seat, alive: x.alive, left: x.left,
    is_host: x.id === room.hostId,
    role: x.id === p.id || done || (team && isTeam(x.role)) || (!x.alive && rv && !x.left && room.status !== 'lobby')
      ? x.role : null,
    teammate: team && isTeam(x.role) && x.id !== p.id,
    promoted: done || (team && isTeam(x.role)) ? x.promoted : false,
    bet_target: done ? x.betTarget : null,
    bet_won: x.betWon, jester_won: x.jesterWon,
    voted: room.phase === 'vote' && votedToday(x.id),
  }))

  const events = room.events
    .filter((e) => e.audience === 'all' || (e.audience === 'mafia' && team) || (e.audience === 'player' && e.playerId === p.id))
    .map((e) => ({ id: e.id, day: e.day, kind: e.kind, payload: e.payload, audience: e.audience, at: iso(e.at) }))

  const messages = room.messages
    .filter((m) => m.channel === 'public' || (m.channel === 'mafia' && team))
    .map((m) => ({ id: m.id, channel: m.channel, sender: m.sender, body: m.body, at: iso(m.at) }))

  const votes = room.phase === 'vote'
    ? room.votes.filter((v) => v.day === room.day).map((v) => ({ voter: v.voter, target: v.target }))
    : []
  const teamKills = team && room.phase === 'night'
    ? room.nightActions.filter((a) => a.night === room.day && a.kind === 'kill').map((a) => ({ actor: a.actor, target: a.target }))
    : []
  const mine = room.phase === 'night'
    ? room.nightActions.filter((a) => a.night === room.day && a.actor === p.id).sort((a, b) => b.seq - a.seq)[0]
    : null
  const lastProtect = room.nightActions.find((a) => a.night === room.day - 1 && a.actor === p.id && a.kind === 'protect')

  return {
    server_now: iso(now),
    room: {
      code: room.code, status: room.status, phase: room.phase, day: room.day, ends_at: null,
      settings: room.settings, winner: room.winner, host_id: room.hostId, version: room.version,
    },
    me: {
      id: p.id, name: p.name, alive: p.alive, role: p.role, promoted: p.promoted,
      bet_target: p.betTarget, bet_won: p.betWon, jester_won: p.jesterWon,
      action: room.phase === 'night' ? actionKind(p) : null,
      my_target: mine?.target || null, last_protect: lastProtect?.target || null,
    },
    players,
    events,
    messages,
    votes,
    team_kills: teamKills,
  }
}

export const ACTIONS = {
  join_room: joinRoom,
  leave_room: leaveRoom,
  kick_player: kickPlayer,
  update_settings: updateSettings,
  start_game: startGame,
  night_action: nightAction,
  advance,
  cast_vote: castVote,
  send_message: sendMessage,
  play_again: playAgain,
}

// Runs one call against a room. Bumps the version on change.
export function apply(room, fn, args, tokenHash, now) {
  const f = fn === 'create_room' ? createRoom : ACTIONS[fn]
  if (!f) fail('BAD_REQUEST')
  const out = f(room, args || {}, tokenHash, now) || {}
  if (out.changed) {
    room.version += 1
    room.updatedAt = now
  }
  return out
}

export async function hashToken(token) {
  if (typeof token !== 'string' || token.length < 16 || token.length > 200) fail('BAD_TOKEN')
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token))
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('')
}
