import { useEffect, useRef, useState } from 'react'
import Icon from './Icons.jsx'
import { ROLES, SETTABLE, isTeam, nth, ar } from '../lib/roles.js'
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
export function rolesCount(s) {
  const team = (s.mafia || 1) + (s.godfather ? 1 : 0)
  const total = team + SETTABLE.filter((r) => r !== 'godfather' && s[r]).length
  return { team, total }
}

export function startProblem(s, n) {
  const { team, total } = rolesCount(s)
  if (n < 4) return `تحتاجون ${ar(4)} لاعبين على الأقل. هسة ${ar(n)}.`
  if (team * 2 >= n) return 'جماعة المافيا لازم يكونون أقل من نص اللاعبين. قلل المافيا أو طفّي العراب.'
  if (total > n) return `الأدوار ${ar(total)} واللاعبين ${ar(n)}. طفّي ${ar(total - n)}.`
  return null
}

export function Settings({ settings, isHost, playerCount, onChange }) {
  const s = settings
  const { total } = rolesCount(s)
  const citizens = Math.max(0, playerCount - total)
  const set = (patch) => isHost && onChange({ ...s, ...patch })
  return (
    <section className="panel settings">
      <h3 className="panel-title">الأدوار</h3>
      <div className="role-row">
        <span className="role-chip on team-mafia"><Icon name="mafia" size={22} />المافيا</span>
        <div className="stepper" aria-label="عدد المافيا">
          <button disabled={!isHost || s.mafia <= 1} onClick={() => set({ mafia: s.mafia - 1 })} aria-label="أقل">−</button>
          <span>{ar(s.mafia)}</span>
          <button disabled={!isHost || s.mafia >= 3} onClick={() => set({ mafia: s.mafia + 1 })} aria-label="أكثر">+</button>
        </div>
      </div>
      <div className="role-grid">
        {SETTABLE.map((r) => (
          <button key={r} className={`role-chip team-${ROLES[r].team} ${s[r] ? 'on' : ''}`}
            onClick={() => set({ [r]: !s[r] })} disabled={!isHost} aria-pressed={!!s[r]}>
            <Icon name={r} size={22} />{ROLES[r].name}
          </button>
        ))}
        <span className="role-chip on team-town is-static"><Icon name="citizen" size={22} />مواطن × {ar(citizens)}</span>
      </div>
      <label className="switch">
        <input type="checkbox" checked={!!s.reveal_on_death} disabled={!isHost}
          onChange={(e) => set({ reveal_on_death: e.target.checked })} />
        <span className="switch-track" aria-hidden="true" />
        <span>يبين دور اللي يموت</span>
      </label>
      {!isHost && <p className="muted small">صاحب الغرفة يختار الأدوار.</p>}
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
