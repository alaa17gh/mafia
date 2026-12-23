// Talks to a running Worker (npx wrangler dev) over HTTP and WebSockets, the
// way the browser does: plays a game, checks live pushes and secrecy.
//   node tests/worker.e2e.mjs [http://127.0.0.1:8787]
import assert from 'node:assert/strict'
import crypto from 'node:crypto'

const BASE = process.argv[2] || 'http://127.0.0.1:8787'
const tok = () => crypto.randomBytes(24).toString('hex')
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
let passed = 0
const ok = (m) => { passed++; console.log('  ✓', m) }

async function call(fn, body) {
  const r = await fetch(`${BASE}/api/${fn}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  const j = await r.json()
  if (j.error) { const e = new Error(j.error); e.status = r.status; throw e }
  return j.data
}
const fails = (code, fn, body) => assert.rejects(call(fn, body), (e) => e.message === code)

function live(code, token) {
  const ws = new WebSocket(`${BASE.replace(/^http/, 'ws')}/api/ws?code=${code}`)
  const box = { last: null, gone: null, all: [], ws }
  ws.onopen = () => ws.send(JSON.stringify({ type: 'hello', token }))
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data)
    if (m.type === 'state') { box.last = m.state; box.all.push(m.state) }
    if (m.type === 'gone') box.gone = m.reason
  }
  return box
}
async function until(fn, ms = 3000) {
  const t = Date.now()
  while (Date.now() - t < ms) { if (fn()) return; await wait(30) }
  assert.fail('timed out waiting')
}

// errors and the basics
await fails('ROOM_NOT_FOUND', 'get_state', { code: '12', token: tok() })
await fails('BAD_TOKEN', 'create_room', { name: 'x', token: 'short' })
await fails('BAD_NAME', 'create_room', { name: '', token: tok() })
ok('bad input is refused with the right codes')

const names = ['علي', 'حسن', 'زينب', 'مريم', 'كرار']
const ps = names.map((name) => ({ name, token: tok() }))
const { code } = await call('create_room', { name: ps[0].name, token: ps[0].token })
assert.match(code, /^\d{4}$/)
for (const p of ps.slice(1)) await call('join_room', { code, name: p.name, token: p.token })
await fails('NAME_TAKEN', 'join_room', { code, name: 'علي', token: tok() })
await fails('ROOM_NOT_FOUND', 'join_room', { code: '12x4', name: 'x', token: tok() })
ok(`room ${code} made, 5 joined`)

const L = ps.map((p) => live(code, p.token))
await until(() => L.every((b) => b.last?.players.length === 5))
ok('every player gets their view pushed on connect')

const host = ps[0]
await call('update_settings', { code, token: host.token, settings: { bettor: 0, citizen: null } })
await until(() => L.every((b) => b.last?.room.settings.bettor === 0))
ok('settings change reaches everyone live')

await call('start_game', { code, token: host.token })
await until(() => L.every((b) => b.last?.room.phase === 'night'))
const roleOf = Object.fromEntries(ps.map((p, i) => [L[i].last.me.role, { ...p, id: L[i].last.me.id, box: L[i] }]))
for (const r of ['mafia', 'godfather', 'doctor', 'detective', 'jester']) assert.ok(roleOf[r], r)
const { mafia, godfather: god, doctor: doc, detective: det, jester: jest } = roleOf
for (const b of L) {
  const seen = b.last.players.filter((p) => p.role).length
  const role = b.last.me.role
  assert.equal(seen, role === 'mafia' || role === 'godfather' ? 2 : 1, `${role} sees only what they may`)
}
ok('roles dealt; pushes carry only what each player may see')

await call('send_message', { code, token: god.token, channel: 'mafia', body: 'سر' })
await until(() => mafia.box.last.messages.length === 1)
await wait(200)
assert.ok(det.box.all.every((s) => s.messages.every((m) => m.channel !== 'mafia')), 'detective never got the mafia chat')
ok('mafia chat pushed to the team only')

await call('night_action', { code, token: mafia.token, target: doc.id })
await until(() => god.box.last.team_kills.length === 1)
assert.ok(det.box.all.every((s) => s.team_kills.length === 0))
await call('night_action', { code, token: doc.token, target: doc.id })
await call('night_action', { code, token: det.token, target: mafia.id })
await until(() => L.every((b) => b.last.room.phase === 'day'))
assert.equal(det.box.last.events.find((e) => e.kind === 'investigation').payload.mafia, true)
assert.ok(!doc.box.last.events.some((e) => e.kind === 'investigation'))
assert.ok(doc.box.last.events.some((e) => e.kind === 'saved'))
assert.ok(L.every((b) => b.last.players.every((p) => p.alive)))
ok('night resolves when all acted; doctor saves; detective result private')

await call('advance', { code, token: host.token, phase: 'day', day: 1 })
await until(() => L.every((b) => b.last.room.phase === 'vote'))
for (const p of [god, doc, det, jest]) await call('cast_vote', { code, token: p.token, target: mafia.id })
await call('cast_vote', { code, token: mafia.token, target: det.id })
await until(() => L.every((b) => b.last.room.phase === 'night' || b.last.room.phase === 'ended'))
const st = det.box.last
assert.ok(st.events.some((e) => e.kind === 'voted_out' && e.payload.target === mafia.id))
await until(() => god.box.last.me.action === 'kill')
ok('vote resolves live; godfather takes over')

// state over plain HTTP matches the push
const viaHttp = await call('get_state', { code, token: god.token })
assert.equal(viaHttp.room.version, god.box.last.room.version)
ok('HTTP read and live push agree')

// a second room: kicking pushes "gone", last one out deletes the room
const a = { token: tok() }, b = { token: tok() }
const r2 = await call('create_room', { name: 'a', token: a.token })
await call('join_room', { code: r2.code, name: 'b', token: b.token })
const bl = live(r2.code, b.token)
await until(() => bl.last)
const bId = bl.last.me.id
await call('kick_player', { code: r2.code, token: a.token, player: bId })
await until(() => bl.gone === 'NOT_IN_ROOM')
await call('leave_room', { code: r2.code, token: a.token })
await fails('ROOM_NOT_FOUND', 'get_state', { code: r2.code, token: a.token })
ok('kicked player is told live; empty room is deleted')

for (const x of L) x.ws.close()
bl.ws.close()
console.log(`\n${passed} checks passed`)
process.exit(0)
