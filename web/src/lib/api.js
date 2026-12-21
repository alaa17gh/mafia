import { createClient } from '@supabase/supabase-js'
import { SUPABASE_URL, SUPABASE_ANON_KEY } from '../config.js'

export const configured = Boolean(SUPABASE_URL && SUPABASE_ANON_KEY)

export const supabase = configured
  ? createClient(SUPABASE_URL, SUPABASE_ANON_KEY, { auth: { persistSession: false } })
  : null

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
  TOO_MANY_ROLES: 'الأدوار أكثر من اللاعبين. طفّي كم دور.',
  TOO_MANY_MAFIA: 'جماعة المافيا لازم يكونون أقل من نص اللاعبين. قلل المافيا أو طفّي العراب.',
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
  if (!supabase) throw new Error('NOT_CONFIGURED')
  const { data, error } = await supabase.rpc(fn, args)
  if (error) throw error
  return data
}

// Short helpers bound to a room
export const api = (code) => {
  const t = getToken()
  return {
    state: () => rpc('get_state', { p_code: code, p_token: t }),
    leave: () => rpc('leave_room', { p_code: code, p_token: t }),
    kick: (id) => rpc('kick_player', { p_code: code, p_token: t, p_player: id }),
    settings: (s) => rpc('update_settings', { p_code: code, p_token: t, p_settings: s }),
    start: () => rpc('start_game', { p_code: code, p_token: t }),
    act: (target) => rpc('night_action', { p_code: code, p_token: t, p_target: target }),
    advance: (phase, day) => rpc('advance', { p_code: code, p_token: t, p_phase: phase, p_day: day }),
    vote: (target) => rpc('cast_vote', { p_code: code, p_token: t, p_target: target }),
    say: (channel, body) => rpc('send_message', { p_code: code, p_token: t, p_channel: channel, p_body: body }),
    again: () => rpc('play_again', { p_code: code, p_token: t }),
  }
}
