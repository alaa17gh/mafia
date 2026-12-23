import { useEffect, useRef, useState } from 'react'
import Icon from './Icons.jsx'
import { ROLES, SETTABLE, MAX_PLAYERS, isTeam, nth, ar } from '../lib/roles.js'
import { describe } from '../lib/narrator.js'

// ── Narrator announcement ──────────────────────────────────────────
export function Announcement({ item, onClose }) {
  useEffect(() => {
    if (!item) return
    const t = setTimeout(onClose, item.private ? 6000 : 4200)
    return () => clearTimeout(t)
  }, [item, onClose])
  if (!item) return null
  return (
    <div className={`announce tone-${item.tone}`} role="status" onClick={onClose}>
      <div className="announce-card">
        {item.private && <span className="announce-private"><Icon name="lock" size={14} /> لك وحدك</span>}
        <h2 className="announce-title">{item.title}</h2>
        <p className="announce-text">{item.text}</p>
        <span className="announce-dismiss">اضغط للإغلاق</span>
      </div>
    </div>
  )
}

// ── Host settings in the lobby ─────────────────────────────────────
// Settings hold a count per role. citizen = null means "the rest".
const num = (v) => (v === true ? 1 : v === false ? 0 : Number(v) || 0)

export function rolesCount(s, n) {
  const team = num(s.mafia) + num(s.godfather)
  const specials = SETTABLE.reduce((a, r) => a + num(s[r]), 0)
  const auto = s.citizen === null || s.citizen === undefined
  const citizens = auto ? Math.max(0, n - specials) : num(s.citizen)
  return { team, specials, auto, citizens, total: specials + citizens }
}

// Same checks as the server, in words the host can act on.
export function startProblem(s, n) {
  const { team, specials, auto, total } = rolesCount(s, n)
  if (n < 4) return `تحتاجون ${ar(4)} لاعبين على الأقل. هسة ${ar(n)}.`
  if (team * 2 >= n) return `جماعة المافيا (${ar(team)}) لازم يكونون أقل من نص اللاعبين. قلل المافيا أو العراب.`
  if (specials > n) return `الأدوار ${ar(specials)} واللاعبين ${ar(n)}. قلل ${ar(specials - n)}.`
  if (!auto && total !== n) {
    return total < n
      ? `الأدوار ${ar(total)} واللاعبين ${ar(n)}. زيد ${ar(n - total)} أو خلّي المواطنين تلقائي.`
      : `الأدوار ${ar(total)} واللاعبين ${ar(n)}. قلل ${ar(total - n)} أو خلّي المواطنين تلقائي.`
  }
  return null
}

function RoleRow({ role, value, min, max, isHost, onSet, note, children }) {
  const r = ROLES[role]
  return (
    <li className={`count-row team-${r.team} ${value > 0 ? 'on' : ''}`}>
      <Icon name={role} size={24} className="count-icon" />
      <span className="count-name">{r.name}{note && <small className="count-note">{note}</small>}</span>
      {children}
      <div className="stepper" role="group" aria-label={`عدد ${r.name}`}>
        <button disabled={!isHost || value <= min} onClick={() => onSet(value - 1)} aria-label="أقل">−</button>
        <span aria-live="polite">{ar(value)}</span>
        <button disabled={!isHost || value >= max} onClick={() => onSet(value + 1)} aria-label="أكثر">+</button>
      </div>
    </li>
  )
}

export function Settings({ settings, isHost, playerCount, onChange }) {
  // Local copy so quick taps feel instant; sent to the server shortly after.
  const [s, setS] = useState(settings)
  const pending = useRef(null)
  useEffect(() => { if (!pending.current) setS(settings) }, [settings])
  useEffect(() => () => clearTimeout(pending.current), [])
  const set = (patch) => {
    if (!isHost) return
    const next = { ...s, ...patch }
    setS(next)
    clearTimeout(pending.current)
    pending.current = setTimeout(() => { pending.current = null; onChange(next) }, 350)
  }

  const n = playerCount
  const { specials, auto, citizens, total } = rolesCount(s, n)
  const room = MAX_PLAYERS - specials // how many more special roles fit at all
  const problem = startProblem(s, n)
  return (
    <section className="panel settings">
      <div className="settings-head">
        <h3 className="panel-title">الأدوار</h3>
        <span className={`count-total ${problem && n >= 4 ? 'is-off' : ''}`}>
          {ar(total)} أدوار · {ar(n)} لاعبين
        </span>
      </div>
      <ul className="count-list">
        {SETTABLE.map((r) => (
          <RoleRow key={r} role={r} value={num(s[r])} min={r === 'mafia' ? 1 : 0}
            max={num(s[r]) + Math.max(0, room)} isHost={isHost} onSet={(v) => set({ [r]: v })} />
        ))}
        <RoleRow role="citizen" value={citizens} min={0} max={MAX_PLAYERS} isHost={isHost}
          note={auto ? 'تلقائي: الباقين' : null}
          onSet={(v) => set({ citizen: v })}>
          {isHost && !auto && (
            <button className="btn btn-small btn-ghost count-auto" onClick={() => set({ citizen: null })}>تلقائي</button>
          )}
        </RoleRow>
      </ul>
      <label className="switch">
        <input type="checkbox" checked={!!s.reveal_on_death} disabled={!isHost}
          onChange={(e) => set({ reveal_on_death: e.target.checked })} />
        <span className="switch-track" aria-hidden="true" />
        <span>يبين دور اللي يموت</span>
      </label>
      {!isHost && <p className="muted small">صاحب الغرفة يختار عدد كل دور.</p>}
    </section>
  )
}

// ── Event log ──────────────────────────────────────────────────────
export function Log({ events, byId }) {
  const items = events.map((e) => ({ e, d: describe(e, byId) })).filter((x) => x.d && x.e.kind !== 'game_started')
  if (!items.length) return <p className="muted empty">هنا يبين كل شي صار باللعبة.</p>
  let lastDay = 0
  return (
    <ol className="log">
      {items.map(({ e, d }) => {
        const head = e.day !== lastDay ? (lastDay = e.day) : null
        return (
          <li key={e.id}>
            {head && <div className="log-day">الجولة {nth(head)}</div>}
            <div className={`log-item tone-${d.tone}`}>
              {d.private && <Icon name="lock" size={14} className="log-lock" title="لك وحدك" />}
              <strong>{d.title}</strong> <span>{d.text}</span>
            </div>
          </li>
        )
      })}
    </ol>
  )
}

// ── Chat (public + mafia) ──────────────────────────────────────────
export function Chat({ messages, channel, byId, meId, canSend, closedText, onSend }) {
  const [text, setText] = useState('')
  const list = messages.filter((m) => m.channel === channel)
  const end = useRef(null)
  useEffect(() => { end.current?.scrollIntoView({ block: 'nearest' }) }, [list.length])
  const submit = async (e) => {
    e.preventDefault()
    const t = text.trim()
    if (!t) return
    setText('')
    const okSent = await onSend(channel, t)
    if (!okSent) setText(t)
  }
  return (
    <div className={`chat chat-${channel}`}>
      {channel === 'mafia' && <p className="chat-note"><Icon name="lock" size={14} /> بس جماعة المافيا والعراب يشوفون هاي الرسائل</p>}
      <ul className="chat-list">
        {!list.length && <li className="muted empty">ماكو رسائل بعد.</li>}
        {list.map((m) => (
          <li key={m.id} className={m.sender === meId ? 'mine' : ''}>
            <span className="chat-who">{m.sender === meId ? 'انت' : byId[m.sender]?.name}</span>
            <span className="chat-body">{m.body}</span>
          </li>
        ))}
        <li ref={end} className="chat-end" aria-hidden="true" />
      </ul>
      {canSend ? (
        <form className="chat-form" onSubmit={submit}>
          <input value={text} onChange={(e) => setText(e.target.value)} maxLength={300}
            placeholder={channel === 'mafia' ? 'رسالة سرية…' : 'اكتب رسالة…'} aria-label="رسالة" />
          <button className="btn btn-small" disabled={!text.trim()}>إرسال</button>
        </form>
      ) : (
        <p className="muted small chat-closed">{closedText}</p>
      )}
    </div>
  )
}

// ── End screen ─────────────────────────────────────────────────────
export function EndScreen({ winner, players, meId, isHost, onAgain }) {
  const team = (r) => (isTeam(r) ? 'mafia' : ROLES[r]?.team)
  const iWon = (p) => (p.jester_won || p.bet_won || (winner === 'mafia' ? team(p.role) === 'mafia' : team(p.role) === 'town'))
  return (
    <section className={`endscreen win-${winner}`}>
      <Icon name={winner === 'mafia' ? 'mafia' : 'ended'} size={56} className="end-emblem" />
      <h2 className="end-title">{winner === 'mafia' ? 'المافيا فازت' : 'الطيبين فازوا'}</h2>
      <ul className="end-list">
        {players.map((p) => (
          <li key={p.id} className={`team-${team(p.role)} ${iWon(p) ? 'won' : ''}`}>
            <Icon name={p.role || 'citizen'} size={26} />
            <span className="end-name">{p.id === meId ? `${p.name} (انت)` : p.name}</span>
            <span className="end-role">{ROLES[p.role]?.name}{p.promoted ? '، صار القاتل' : ''}</span>
            <span className="end-flag">
              {p.jester_won ? 'فاز المهرج' : p.bet_won ? 'ربح الرهان' : p.role === 'bettor' ? 'خسر الرهان' : iWon(p) ? 'فاز' : ''}
              {p.role === 'bettor' && p.bet_target && `، راهن على ${players.find((x) => x.id === p.bet_target)?.name || ''}`}
            </span>
          </li>
        ))}
      </ul>
      {isHost ? (
        <button className="btn btn-brass btn-wide" onClick={onAgain}>العب مرة ثانية</button>
      ) : (
        <p className="muted">ننتظر صاحب الغرفة يبدي لعبة جديدة.</p>
      )}
    </section>
  )
}
