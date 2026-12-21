import { useState } from 'react'
import Icon from './Icons.jsx'
import { ROLES } from '../lib/roles.js'

const TEAM_LABEL = { mafia: 'جماعة المافيا', town: 'الطيبين', neutral: 'لوحده' }

function Face({ role, promoted, team }) {
  const r = ROLES[role]
  return (
    <div className={`card-face card-front team-${r.team}`}>
      <div className="card-corner">{TEAM_LABEL[r.team]}</div>
      <Icon name={role} size={76} className="card-emblem" />
      <div className="card-name">{r.name}</div>
      <p className="card-power">{promoted ? 'المافيا طلعت، وهسة انت اللي تختار منو ينقتل كل ليلة.' : r.power}</p>
      <p className="card-goal">{r.goal}</p>
      {team?.length > 0 && <p className="card-team">جماعتك: {team.join('، ')}</p>}
    </div>
  )
}

function Back() {
  return (
    <div className="card-face card-back">
      <div className="card-back-pattern" aria-hidden="true" />
      <span className="card-back-label">اضغط حتى تشوف دورك</span>
    </div>
  )
}

// Big face-down card shown once when the game starts.
export function RoleReveal({ role, promoted, team, onDone }) {
  const [flipped, setFlipped] = useState(false)
  return (
    <div className="reveal" role="dialog" aria-modal="true" aria-label="دورك">
      <p className="reveal-hint">{flipped ? 'لا تخلي أحد يشوف شاشتك' : 'خبّي الشاشة واقلب كارتك'}</p>
      <button className={`card big ${flipped ? 'is-flipped' : ''}`} onClick={() => setFlipped(true)}>
        <span className="card-inner">
          <Back />
          <Face role={role} promoted={promoted} team={team} />
        </span>
      </button>
      <button className="btn btn-brass" onClick={onDone} disabled={!flipped}>
        حفظت دوري
      </button>
    </div>
  )
}

// Small card that stays at hand; tap to peek, tap again to hide.
export default function RoleCard({ role, promoted }) {
  const [flipped, setFlipped] = useState(false)
  if (!role) return null
  return (
    <button className={`card small ${flipped ? 'is-flipped' : ''}`} onClick={() => setFlipped((f) => !f)}
      aria-label={flipped ? 'خبّي دوري' : 'شوف دوري'}>
      <span className="card-inner">
        <Back />
        <Face role={role} promoted={promoted} />
      </span>
    </button>
  )
}
