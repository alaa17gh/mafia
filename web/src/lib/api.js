import { API_BASE } from '../config.js'

// One random secret per device. It is how the server knows which player you are.
export function getToken() {
  let t = localStorage.getItem('mafia:token')
  if (!t) {
    const b = crypto.getRandomValues(new Uint8Array(24))
    t = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')
    localStorage.setItem('mafia:token', t)
  }
  return t
}

export const getName = () => localStorage.getItem('mafia:name') || ''
export const saveName = (n) => localStorage.setItem('mafia:name', n)

const ERRORS = {
  ROOM_NOT_FOUND: 'ما لكينا غرفة بهذا الكود. تأكد من الأرقام.',
  NOT_IN_ROOM: 'انت مو بهذه الغرفة. ادخل بالكود من جديد.',
  GAME_IN_PROGRESS: 'اللعبة بادية بهذه الغرفة. انتظر لحد ما تخلص.',
  NAME_TAKEN: 'هذا الاسم مأخوذ بالغرفة. اختار اسم ثاني.',
  BAD_NAME: 'اكتب اسمك، من حرف إلى ٢٠ حرف.',
  ROOM_FULL: 'الغرفة مليانة.',
  NOT_HOST: 'هذا الشي بيد صاحب الغرفة.',
  NOT_IN_LOBBY: 'اللعبة بادية، ما تكدر تغيّر هسة.',
  NOT_ENOUGH_PLAYERS: 'تحتاجون ٤ لاعبين على الأقل.',
  TOO_MANY_ROLES: 'الأدوار أكثر من اللاعبين. قلل كم دور.',
  ROLE_COUNT_MISMATCH: 'عدد الأدوار ما يساوي عدد اللاعبين. عدّل المواطنين أو خليهم تلقائي.',
  TOO_MANY_MAFIA: 'جماعة المافيا لازم يكونون أقل من نص اللاعبين. قلل المافيا أو العراب.',
  WRONG_PHASE: 'المرحلة تغيرت، جرّب مرة ثانية.',
  NO_ACTION: 'ماعندك حركة بهذه الليلة.',
  BAD_TARGET: 'ما تكدر تختار هذا الشخص.',
  SAME_PROTECT: 'حميته البارحة. اختار شخص ثاني.',
  DEAD: 'الميتين ما يصوتون.',
  CHAT_CLOSED: 'الدردشة مسكّرة هسة.',
  BAD_MESSAGE: 'الرسالة فارغة أو طويلة.',
}

export function errorText(e) {
  const m = String(e?.message || e || '')
  const key = Object.keys(ERRORS).find((k) => m.includes(k))
  if (key) return ERRORS[key]
  if (/fetch|network/i.test(m)) return 'ماكو اتصال بالسيرفر. تأكد من النت.'
  return 'صار خطأ. جرّب مرة ثانية.'
}

export async function rpc(fn, args) {
  let res
  try {
    res = await fetch(`${API_BASE}/api/${fn}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(args),
    })
  } catch {
    throw new Error('network')
  }
  const body = await res.json().catch(() => ({}))
  if (!res.ok || body.error) throw new Error(body.error || `HTTP_${res.status}`)
  return body.data
}

// Live updates: the server pushes this player's own view whenever the room
// changes. Reconnects by itself; returns a function that closes it.
export function subscribe(code, { onState, onGone, onStatus }) {
  let ws = null
  let closed = false
  let retry = 0
  let timer = null
  let ping = null
  const open = () => {
    if (closed) return
    const base = API_BASE || location.origin
    const url = `${base.replace(/^http/, 'ws')}/api/ws?code=${encodeURIComponent(code)}`
    ws = new WebSocket(url)
    ws.onopen = () => {
      retry = 0
      onStatus?.(true)
      ws.send(JSON.stringify({ type: 'hello', token: getToken() }))
      ping = setInterval(() => ws.readyState === 1 && ws.send('{"type":"ping"}'), 25000)
    }
    ws.onmessage = (e) => {
      let m
      try { m = JSON.parse(e.data) } catch { return }
      if (m.type === 'state') onState(m.state)
      else if (m.type === 'gone') { closed = true; onGone?.(m.reason) }
    }
    ws.onclose = () => {
      clearInterval(ping)
      onStatus?.(false)
      if (closed) return
      timer = setTimeout(open, Math.min(10000, 500 * 2 ** retry++))
    }
    ws.onerror = () => ws.close()
  }
  open()
  return () => {
    closed = true
    clearTimeout(timer)
    clearInterval(ping)
    ws?.close()
  }
}

// Short helpers bound to a room
export const api = (code) => {
  const t = getToken()
  return {
    state: () => rpc('get_state', { code, token: t }),
    leave: () => rpc('leave_room', { code, token: t }),
    kick: (id) => rpc('kick_player', { code, token: t, player: id }),
    settings: (s) => rpc('update_settings', { code, token: t, settings: s }),
    start: () => rpc('start_game', { code, token: t }),
    act: (target) => rpc('night_action', { code, token: t, target }),
    advance: (phase, day) => rpc('advance', { code, token: t, phase, day }),
    vote: (target) => rpc('cast_vote', { code, token: t, target }),
    say: (channel, body) => rpc('send_message', { code, token: t, channel, body }),
    again: () => rpc('play_again', { code, token: t }),
  }
}
