import { ROLES, nth, ar } from './roles.js'

const votesText = (n) => (n === 1 ? 'صوت واحد ضده' : n === 2 ? 'صوتين ضده' : `${ar(n)} أصوات ضده`)

// Turns a game event into what the narrator says.
export function describe(e, byId) {
  const name = (id) => byId[id]?.name || 'لاعب'
  const p = e.payload || {}
  const roleTail = (r) => (r ? ` وكان ${ROLES[r]?.name || r}` : '')
  switch (e.kind) {
    case 'game_started':
      return { title: 'اللعبة بدت', text: 'كل واحد يقلب كارته ويشوف دوره. الليل نزل، الكل يغمض.', tone: 'night' }
    case 'night_result':
      return p.killed
        ? { title: 'طلع الصبح', text: `${name(p.killed)} انقتل البارحة${roleTail(p.role)}.`, tone: 'blood', who: p.killed }
        : { title: 'طلع الصبح', text: 'محد مات البارحة.', tone: 'day' }
    case 'voted_out':
      return { title: 'الحكم', text: `${name(p.target)} انطرد بالتصويت${roleTail(p.role)}. ${votesText(p.votes)}.`, tone: 'blood', who: p.target }
    case 'no_elimination':
      return { title: 'محد طلع', text: 'الأصوات تعادلت أو أغلبكم امتنع.', tone: 'day' }
    case 'jester_won':
      return { title: 'المهرج فاز', text: `${name(p.player)} كان المهرج، وضحك عليكم.`, tone: 'gold', who: p.player }
    case 'bettor_won':
      return { title: 'المراهن ربح الرهان', text: `${name(p.bettor)} راهن على ${name(p.target)} وربح.`, tone: 'gold', who: p.bettor }
    case 'left':
      return { title: 'لاعب طلع', text: `${name(p.player)} طلع من اللعبة.`, tone: 'day' }
    case 'game_over':
      return p.winner === 'mafia'
        ? { title: 'المافيا فازت', text: 'المافيا سيطرت على المدينة.', tone: 'blood' }
        : { title: 'الطيبين فازوا', text: 'طلعت المافيا كلها، المدينة بأمان.', tone: 'gold' }
    // private, only the player concerned receives these
    case 'investigation':
      return { title: 'نتيجة التحقيق', text: `${name(p.target)}: ${p.mafia ? 'مافيا' : 'بريء'}`, tone: p.mafia ? 'blood' : 'day', private: true, who: p.target }
    case 'saved':
      return { title: 'أنقذته', text: `المافيا حاولت تقتل ${name(p.target)} وانت حميته.`, tone: 'gold', private: true, who: p.target }
    case 'bet_auto':
      return { title: 'رهانك', text: `ما اخترت، فاخترنالك ${name(p.target)}.`, tone: 'gold', private: true, who: p.target }
    case 'godfather_promoted':
      return { title: 'العراب صار القاتل', text: `${name(p.player)} هسة يختار منو ينقتل كل ليلة.`, tone: 'blood', private: true, who: p.player }
    default:
      return null
  }
}

export function phaseLine(phase, day) {
  if (phase === 'night') return { title: `الليلة ${nth(day)}`, text: 'الكل يغمض. أصحاب الأدوار يختارون.', tone: 'night' }
  if (phase === 'vote') return { title: 'وقت التصويت', text: 'كل واحد يختار منو يطرد.', tone: 'vote' }
  return null
}

// Voice narrator (Web Speech). iPhone Safari needs one tap first, which the
// "enter room" tap already gives.
let voice = null
function pickVoice() {
  const vs = window.speechSynthesis?.getVoices?.() || []
  voice = vs.find((v) => v.lang?.startsWith('ar')) || null
}
if (typeof window !== 'undefined' && window.speechSynthesis) {
  pickVoice()
  window.speechSynthesis.onvoiceschanged = pickVoice
}

export function speak(text) {
  const s = window.speechSynthesis
  if (!s || !text) return
  try {
    s.cancel()
    const u = new SpeechSynthesisUtterance(text)
    u.lang = voice?.lang || 'ar-SA'
    if (voice) u.voice = voice
    u.rate = 0.95
    s.speak(u)
  } catch { /* speech is a nice-to-have */ }
}
