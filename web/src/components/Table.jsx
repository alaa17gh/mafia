import Icon from './Icons.jsx'
import { ROLES, nth, ar } from '../lib/roles.js'

const PHASE_LABEL = { lobby: 'الانتظار', night: 'الليل', day: 'النهار', vote: 'التصويت', ended: 'النهاية' }

// The round table: every player sits around it, you sit at the bottom.
export default function Table({ players, meId, phase, day, selectable, selected, onSeat, marks = {}, center }) {
  const n = players.length || 1
  const myIndex = Math.max(0, players.findIndex((p) => p.id === meId))
  return (
    <div className="table" style={{ '--n': n }}>
      <div className="table-felt" aria-hidden="true" />
      <div className="table-center">
        {center || (
          <>
            <Icon name={phase} size={34} className="table-emblem" />
            <div className="table-phase">{PHASE_LABEL[phase]}</div>
            {phase !== 'lobby' && phase !== 'ended' && <div className="table-sub">الجولة {nth(day)}</div>}
          </>
        )}
      </div>
      {players.map((p, i) => {
        // angle 90° is the bottom of the circle in screen coordinates
        const a = Math.PI / 2 + ((i - myIndex) * 2 * Math.PI) / n
        const x = 50 + 41 * Math.cos(a)
        const y = 50 + 41 * Math.sin(a)
        const can = selectable?.(p)
        const m = marks[p.id] || {}
        const cls = [
          'seat',
          !p.alive && 'is-dead',
          p.id === meId && 'is-me',
          can && 'is-pickable',
          selected === p.id && 'is-selected',
          m.teammate && 'is-teammate',
        ].filter(Boolean).join(' ')
        return (
          <button
            key={p.id}
            className={cls}
            style={{ left: `${x}%`, top: `${y}%`, '--hue': (p.seat * 67) % 360 }}
            disabled={!can}
            onClick={() => can && onSeat?.(p)}
            aria-label={`${p.name}${!p.alive ? '، ميت' : ''}${p.role ? `، ${ROLES[p.role]?.name}` : ''}`}
          >
            <span className="seat-disc">
              {p.role && (!p.alive || m.showRole) ? (
                <Icon name={p.role} size={28} />
              ) : (
                <span className="seat-initial">{[...p.name][0]}</span>
              )}
              {p.is_host && <Icon name="crown" size={16} className="seat-crown" title="صاحب الغرفة" />}
              {m.kills > 0 && (
                <span className="seat-badge badge-blood"><Icon name="knife" size={12} />{m.kills > 1 ? ar(m.kills) : ''}</span>
              )}
              {m.votes > 0 && <span className="seat-badge badge-vote">{ar(m.votes)}</span>}
              {m.voted && <span className="seat-tick"><Icon name="check" size={12} /></span>}
            </span>
            <span className="seat-name">{p.id === meId ? 'انت' : p.name}</span>
            {p.role && (!p.alive || m.showRole) && <span className="seat-role">{ROLES[p.role]?.name}</span>}
          </button>
        )
      })}
    </div>
  )
}
