// Cloudflare Worker: serves the site (static assets from web/dist) and the
// game API under /api. Each room is one Durable Object, named by its 4-digit
// code, holding the whole game in memory and in its own storage.
//
//   POST /api/<fn>   { code, token, ...args }  → { data } or { error: CODE }
//   GET  /api/ws?code=1234   WebSocket; first message { type: 'hello', token }
//                            then the server pushes { type: 'state', state }
import { DurableObject } from 'cloudflare:workers'
import { GameError, ROOM_TTL_MS, apply, hashToken, newRoom, viewFor } from './game.js'

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  })
const err = (code, status = 400) => json({ error: code }, status)
const validCode = (c) => typeof c === 'string' && /^\d{4}$/.test(c.trim())
const roomStub = (env, code) => env.ROOMS.get(env.ROOMS.idFromName(code.trim()))

export default {
  async fetch(request, env) {
    const url = new URL(request.url)
    if (!url.pathname.startsWith('/api/')) {
      // Assets are served before the Worker runs; anything else is a 404.
      return env.ASSETS ? env.ASSETS.fetch(request) : new Response('Not found', { status: 404 })
    }
    const fn = url.pathname.slice(5)

    if (fn === 'ws') {
      const code = url.searchParams.get('code') || ''
      if (!validCode(code)) return err('ROOM_NOT_FOUND', 404)
      if (request.headers.get('Upgrade') !== 'websocket') return err('BAD_REQUEST')
      return roomStub(env, code).fetch(request)
    }

    if (request.method !== 'POST') return err('BAD_REQUEST', 405)
    let body
    try {
      body = await request.json()
    } catch {
      return err('BAD_REQUEST')
    }
    if (!body || typeof body !== 'object') return err('BAD_REQUEST')

    if (fn === 'create_room') {
      // Pick a free code: a room whose object is empty or expired.
      for (let i = 0; i < 30; i++) {
        const code = String(Math.floor(Math.random() * 10000)).padStart(4, '0')
        const res = await roomStub(env, code).call('create_room', { ...body, code })
        if (res.error === 'CODE_TAKEN') continue
        return res.error ? err(res.error) : json({ data: res.data })
      }
      return err('NO_CODE', 503)
    }

    if (!validCode(body.code)) return err('ROOM_NOT_FOUND', 404)
    const res = await roomStub(env, body.code).call(fn, body)
    return res.error ? err(res.error, res.error === 'ROOM_NOT_FOUND' ? 404 : 400) : json({ data: res.data })
  },
}

export class Room extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env)
    this.room = null
    ctx.blockConcurrencyWhile(async () => {
      this.room = (await ctx.storage.get('room')) || null
    })
  }

  expired(now) {
    return this.room && now - this.room.updatedAt > ROOM_TTL_MS
  }

  async wipe() {
    this.room = null
    await this.ctx.storage.deleteAll()
    await this.ctx.storage.deleteAlarm()
  }

  async save() {
    await this.ctx.storage.put('room', this.room)
    await this.ctx.storage.setAlarm(this.room.updatedAt + ROOM_TTL_MS + 60_000)
  }

  // RPC from the Worker. Never throws: returns { data } or { error }.
  async call(fn, body) {
    const now = Date.now()
    try {
      if (this.expired(now)) await this.wipe()
      const tokenHash = await hashToken(body.token)
      const { token, code, ...args } = body

      if (fn === 'create_room') {
        if (this.room) return { error: 'CODE_TAKEN' }
        this.room = newRoom(code, now)
        try {
          apply(this.room, fn, args, tokenHash, now)
        } catch (e) {
          this.room = null
          throw e
        }
        await this.save()
        return { data: { code, player_id: this.room.players[0].id } }
      }

      if (!this.room) return { error: 'ROOM_NOT_FOUND' }

      if (fn === 'get_state') {
        const me = this.room.players.find((p) => p.tokenHash === tokenHash)
        if (!me) return { error: 'NOT_IN_ROOM' }
        return { data: viewFor(this.room, me.id, now) }
      }

      const out = apply(this.room, fn, args, tokenHash, now)
      if (out.deleted) {
        this.broadcast(true)
        await this.wipe()
      } else if (out.changed) {
        await this.save()
        this.broadcast()
      }
      return { data: out.result ?? null }
    } catch (e) {
      if (e instanceof GameError) return { error: e.code }
      console.error(fn, e)
      this.room = (await this.ctx.storage.get('room')) || null // drop a half-applied change
      return { error: 'SERVER_ERROR' }
    }
  }

  // ── realtime (hibernatable WebSockets) ──
  async fetch(request) {
    if (!this.room || this.expired(Date.now())) return err('ROOM_NOT_FOUND', 404)
    const pair = new WebSocketPair()
    this.ctx.acceptWebSocket(pair[1])
    pair[1].serializeAttachment({ playerId: null })
    return new Response(null, { status: 101, webSocket: pair[0] })
  }

  async webSocketMessage(ws, msg) {
    let m
    try {
      m = JSON.parse(typeof msg === 'string' ? msg : new TextDecoder().decode(msg))
    } catch {
      return
    }
    if (m?.type === 'ping') return ws.send('{"type":"pong"}')
    if (m?.type !== 'hello') return
    if (!this.room) return this.close(ws, 'ROOM_NOT_FOUND')
    let hash
    try {
      hash = await hashToken(m.token)
    } catch {
      return this.close(ws, 'NOT_IN_ROOM')
    }
    const me = this.room.players.find((p) => p.tokenHash === hash)
    if (!me) return this.close(ws, 'NOT_IN_ROOM')
    ws.serializeAttachment({ playerId: me.id })
    this.push(ws, me.id)
  }

  webSocketClose(ws, code) {
    try { ws.close(code === 1005 ? 1000 : code, 'bye') } catch { /* already closed */ }
  }

  webSocketError() {}

  close(ws, reason) {
    try {
      ws.send(JSON.stringify({ type: 'gone', reason }))
      ws.close(1000, reason)
    } catch { /* gone already */ }
  }

  push(ws, playerId) {
    try {
      ws.send(JSON.stringify({ type: 'state', state: viewFor(this.room, playerId, Date.now()) }))
    } catch (e) {
      if (e instanceof GameError) this.close(ws, e.code)
    }
  }

  broadcast(deleted = false) {
    for (const ws of this.ctx.getWebSockets()) {
      const { playerId } = ws.deserializeAttachment() || {}
      if (!playerId) continue
      if (deleted) this.close(ws, 'ROOM_NOT_FOUND')
      else this.push(ws, playerId)
    }
  }

  async alarm() {
    if (!this.room) return
    if (this.expired(Date.now())) {
      for (const ws of this.ctx.getWebSockets()) this.close(ws, 'ROOM_NOT_FOUND')
      await this.wipe()
    } else {
      await this.ctx.storage.setAlarm(this.room.updatedAt + ROOM_TTL_MS + 60_000)
    }
  }
}
