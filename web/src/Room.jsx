import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Icon from './components/Icons.jsx'
import Table from './components/Table.jsx'
import RoleCard, { RoleReveal } from './components/RoleCard.jsx'
import { Announcement, Settings, Log, Chat, EndScreen, startProblem } from './components/Panels.jsx'
import { JoinForm } from './App.jsx'
import { api, subscribe, errorText } from './lib/api.js'
import { ACTION_PROMPT, ACTION_DONE, ACTION_CONFIRM, ar } from './lib/roles.js'
import { describe, phaseLine, speak } from './lib/narrator.js'

export default function Room({ code }) {
  const A = useMemo(() => api(code), [code])
  const [st, setSt] = useState(null)
  const [gone, setGone] = useState(null)
  const [toast, setToast] = useState('')
  const [busy, setBusy] = useState(false)
  const [selected, setSelected] = useState(null)
  const [queue, setQueue] = useState([])
  const [voice, setVoice] = useState(() => localStorage.getItem('mafia:voice') !== 'off')
  const [revealOpen, setRevealOpen] = useState(false)
  const [tab, setTab] = useState('log')
  const ver = useRef(-1)
  const seen = useRef(null)
  const phaseKey = useRef(null)

  // ── sync: the server pushes our view over a WebSocket; polling is the safety net ──
  const take = useCallback((s) => {
    if (s.room.version >= ver.current) {
      ver.current = s.room.version
      setSt(s)
    }
    setGone(null)
  }, [])
  const lost = useCallback((m) => {
    if (m.includes('NOT_IN_ROOM')) setGone('join')
    else if (m.includes('ROOM_NOT_FOUND')) setGone('missing')
  }, [])
  const refresh = useCallback(async () => {
    try {
      take(await A.state())
    } catch (e) {
      lost(String(e?.message || ''))
    }
  }, [A, take, lost])

  const [live, setLive] = useState(false)
  const [joinedAt, setJoinedAt] = useState(0) // reconnect after joining by link
  useEffect(() => {
    if (gone) return undefined
    return subscribe(code, { onState: take, onGone: lost, onStatus: setLive })
  }, [code, take, lost, gone, joinedAt])

  useEffect(() => {
    refresh()
    // slow poll while the live link is up, faster if it dropped
    const iv = setInterval(refresh, live ? 20000 : 4000)
    const vis = () => document.visibilityState === 'visible' && refresh()
    document.addEventListener('visibilitychange', vis)
    return () => {
      clearInterval(iv)
      document.removeEventListener('visibilitychange', vis)
    }
  }, [refresh, live])

  const byId = useMemo(() => Object.fromEntries((st?.players || []).map((p) => [p.id, p])), [st])
  const gameId = st?.events.find((e) => e.kind === 'game_started')?.id

  // ── narrator: queue new events and phase changes ──
  useEffect(() => {
    if (!st) return
    const evs = st.events
    const maxId = evs.length ? evs[evs.length - 1].id : 0
    const key = `${st.room.phase}:${st.room.day}`
    if (seen.current === null) {
      seen.current = maxId
      phaseKey.current = key
      if (st.room.status === 'playing' && gameId && !localStorage.getItem(`mafia:seen:${code}:${gameId}`)) setRevealOpen(true)
      return
    }
    const fresh = evs.filter((e) => e.id > seen.current)
    seen.current = Math.max(seen.current, maxId)
    const items = fresh.map((e) => describe(e, byId)).filter(Boolean)
    if (phaseKey.current !== key) {
      phaseKey.current = key
      setSelected(null)
      const pl = phaseLine(st.room.phase, st.room.day)
      if (pl && !(st.room.phase === 'night' && st.room.day === 1)) items.push(pl)
    }
    if (fresh.some((e) => e.kind === 'game_started')) {
      setRevealOpen(true)
      setTab('log')
    }
    if (items.length) setQueue((q) => [...q, ...items])
  }, [st, byId, code, gameId])

  const current = queue[0]
  useEffect(() => {
    // never read private news out loud: the others are on the call
    if (current && voice && !current.private) speak(`${current.title}. ${current.text}`)
  }, [current, voice])
  const nextAnnouncement = useCallback(() => setQueue((q) => q.slice(1)), [])

  const run = async (fn) => {
    if (busy) return false
    setBusy(true)
    try {
      await fn()
      await refresh()
      return true
    } catch (e) {
      setToast(errorText(e))
      setTimeout(() => setToast(''), 3500)
      return false
    } finally {
      setBusy(false)
    }
  }

  if (gone === 'join') {
    return (
      <main className="home">
        <h1 className="wordmark small">غرفة {code}</h1>
        <p className="home-lede">اكتب اسمك حتى تدخل.</p>
        <JoinForm code={code} onJoined={() => { setGone(null); setJoinedAt(Date.now()); refresh() }} />
      </main>
    )
  }
  if (gone === 'missing') {
    return (
      <main className="home">
        <h1 className="wordmark small">الغرفة ما موجودة</h1>
        <p className="home-lede">يمكن انحذفت أو الكود غلط.</p>
        <a className="btn btn-brass" href="#/">ارجع للبداية</a>
      </main>
    )
  }
  if (!st) return <main className="home"><p className="muted">ديحمّل…</p></main>

  const { room, me, players } = st
  const phase = room.phase
  const isHost = room.host_id === me.id
  const isTeamMe = players.some((p) => p.teammate) || me.role === 'mafia' || me.role === 'godfather'
  const name = (id) => (id === me.id ? 'انت' : byId[id]?.name || '')

  // ── marks on the table ──
  const marks = {}
  for (const p of players) if (p.teammate) marks[p.id] = { teammate: true, showRole: true }
  for (const k of st.team_kills) marks[k.target] = { ...marks[k.target], kills: (marks[k.target]?.kills || 0) + 1 }
  if (phase === 'vote') {
    for (const v of st.votes) if (v.target) marks[v.target] = { ...marks[v.target], votes: (marks[v.target]?.votes || 0) + 1 }
    for (const p of players) if (p.voted) marks[p.id] = { ...marks[p.id], voted: true }
  }

  let selectable = null
  if (phase === 'night' && me.action && me.alive) {
    selectable = (p) => p.alive && (
      me.action === 'kill' ? !p.teammate && p.id !== me.id
        : me.action === 'protect' ? p.id !== me.last_protect
          : p.id !== me.id)
  } else if (phase === 'vote' && me.alive) {
    selectable = (p) => p.alive && p.id !== me.id
  }
  const myVote = st.votes.find((v) => v.voter === me.id)
  const highlighted = selected || (phase === 'night' ? me.my_target : phase === 'vote' ? myVote?.target : null)

  const share = async () => {
    const url = `${location.origin}${location.pathname}#/r/${code}`
    try {
      if (navigator.share) await navigator.share({ title: 'مافيا', text: `ادخل غرفتي بالكود ${code}`, url })
      else { await navigator.clipboard.writeText(url); setToast('انسخ الرابط'); setTimeout(() => setToast(''), 2000) }
    } catch { /* closed the share sheet */ }
  }
  const leave = () => {
    if (!confirm(room.status === 'playing' ? 'إذا طلعت هسة تعتبر ميت باللعبة. تطلع؟' : 'تطلع من الغرفة؟')) return
    run(async () => { await A.leave(); location.hash = '#/' })
  }
  const toggleVoice = () => {
    const v = !voice
    setVoice(v)
    localStorage.setItem('mafia:voice', v ? 'on' : 'off')
    if (v) speak('الراوي شغّال')
    else window.speechSynthesis?.cancel()
  }
  const closeReveal = () => {
    if (gameId) localStorage.setItem(`mafia:seen:${code}:${gameId}`, '1')
    setRevealOpen(false)
  }

  // ── what you can do right now ──
  const alive = players.filter((p) => p.alive)
  const problem = phase === 'lobby' ? startProblem(room.settings, players.length) : null
  let prompt = null
  let actions = null

  if (phase === 'lobby') {
    prompt = isHost ? (problem || 'كلشي جاهز. من يدخل الكل ابدي.') : 'ننتظر صاحب الغرفة يبدي اللعبة.'
    if (isHost) actions = <button className="btn btn-brass btn-wide" disabled={!!problem || busy} onClick={() => run(A.start)}>ابدي اللعبة</button>
  } else if (phase === 'night') {
    if (!me.alive) prompt = 'انت برا اللعبة. تابع بس لا تكشف شي.'
    else if (me.action) {
      prompt = selected ? `${ACTION_CONFIRM[me.action]} ${name(selected)}؟` : me.my_target
        ? `${ACTION_DONE[me.action]} ${name(me.my_target)}. تكدر تغيّر لحد ما يخلص الليل.`
        : ACTION_PROMPT[me.action]
      if (selected) actions = (
        <button className={`btn btn-wide ${me.action === 'kill' ? 'btn-blood' : 'btn-brass'}`} disabled={busy}
          onClick={() => run(() => A.act(selected)).then((ok) => ok && setSelected(null))}>
          تأكيد
        </button>
      )
    } else if (me.role === 'godfather') prompt = 'تشوف اختيار المافيا على الطاولة. ماعندك حركة الليلة.'
    else if (me.role === 'bettor' && me.bet_target) prompt = `راهنت على ${name(me.bet_target)}. غمّض لحد الصبح.`
    else prompt = 'غمّض عيونك. الليل يخلص من يختار أصحاب الأدوار.'
  } else if (phase === 'day') {
    prompt = isHost ? 'تناقشوا بالاتصال، ومن تخلصون ابدي التصويت.' : 'تناقشوا بالاتصال. صاحب الغرفة يبدي التصويت.'
  } else if (phase === 'vote') {
    const count = players.filter((p) => p.alive && p.voted).length
    if (!me.alive) prompt = `الأحياء يصوتون (${ar(count)} من ${ar(alive.length)}).`
    else if (selected) prompt = `تطرد ${name(selected)}؟`
    else if (myVote) prompt = myVote.target ? `صوّتت على ${name(myVote.target)}. تكدر تغيّر.` : 'امتنعت. تكدر تغيّر.'
    else prompt = `اختار منو تطرد (${ar(count)} من ${ar(alive.length)} صوّتوا).`
    if (me.alive) actions = (
      <div className="btn-row">
        <button className="btn btn-blood" disabled={!selected || busy}
          onClick={() => run(() => A.vote(selected)).then((ok) => ok && setSelected(null))}>صوّت</button>
        <button className="btn" disabled={busy} onClick={() => run(() => A.vote(null)).then(() => setSelected(null))}>امتنع</button>
      </div>
    )
  }

  const hostNext = isHost && {
    night: { label: 'أنهي الليل', ask: 'اللي ما اختار تنلغي حركته. تنهي الليل؟' },
    day: { label: 'ابدي التصويت' },
    vote: { label: 'أنهي التصويت', ask: 'اللي ما صوّت يعتبر ممتنع. تنهي التصويت؟' },
  }[phase]

  return (
    <div className="app" data-phase={phase}>
      <header className="bar">
        <button className="code-chip" onClick={share} aria-label={`كود الغرفة ${code}، شارك`}>
          <span className="code-digits">{code}</span><Icon name="share" size={16} />
        </button>
        <div className="bar-tools">
          <button className="icon-btn" onClick={toggleVoice} aria-label={voice ? 'سكّت الراوي' : 'شغّل الراوي'}>
            <Icon name={voice ? 'speaker' : 'mute'} size={22} />
          </button>
          <button className="icon-btn" onClick={leave} aria-label="اطلع من الغرفة"><Icon name="exit" size={22} /></button>
        </div>
      </header>

      <main className="stage">
        {phase === 'ended' ? (
          <EndScreen winner={room.winner} players={players} meId={me.id} isHost={isHost} onAgain={() => run(A.again)} />
        ) : (
          <>
            <Table players={players} meId={me.id} phase={phase} day={room.day}
              selectable={selectable} selected={highlighted} marks={marks}
              onSeat={(p) => setSelected((s) => (s === p.id ? null : p.id))}
              center={phase === 'lobby' ? (
                <>
                  <span className="table-sub">كود الغرفة</span>
                  <span className="table-code">{code}</span>
                  <span className="table-sub">{ar(players.length)} لاعبين</span>
                </>
              ) : null} />

            <section className="action" aria-live="polite">
              <p className="action-prompt">{prompt}</p>
              {actions}
              {hostNext && (
                <button className={`btn btn-wide ${phase === 'day' ? 'btn-brass' : 'btn-ghost'}`} disabled={busy}
                  onClick={() => (!hostNext.ask || confirm(hostNext.ask)) && run(() => A.advance(phase, room.day))}>
                  {hostNext.label}
                </button>
              )}
            </section>
          </>
        )}

        {phase === 'lobby' ? (
          <>
            <Settings settings={room.settings} isHost={isHost} playerCount={players.length}
              onChange={(s) => A.settings(s).catch((e) => {
                setToast(errorText(e)); setTimeout(() => setToast(''), 3500); refresh()
              })} />
            {isHost && players.length > 1 && (
              <section className="panel">
                <h3 className="panel-title">اللاعبين</h3>
                <ul className="kick-list">
                  {players.filter((p) => p.id !== me.id).map((p) => (
                    <li key={p.id}><span>{p.name}</span>
                      <button className="btn btn-small btn-ghost" onClick={() => confirm(`تطلّع ${p.name}؟`) && run(() => A.kick(p.id))}>طلّعه</button>
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </>
        ) : (
          <>
            {me.role && phase !== 'ended' && (
              <div className="hand">
                <RoleCard role={me.role} promoted={me.promoted} />
              </div>
            )}
            <section className="panel tabs-panel">
              <div className="tabs" role="tablist">
                <button role="tab" aria-selected={tab === 'log'} onClick={() => setTab('log')}>اللي صار</button>
                <button role="tab" aria-selected={tab === 'public'} onClick={() => setTab('public')}>الدردشة</button>
                {isTeamMe && <button role="tab" className="tab-mafia" aria-selected={tab === 'mafia'} onClick={() => setTab('mafia')}>
                  <Icon name="lock" size={14} /> المافيا</button>}
              </div>
              {tab === 'log' && <Log events={st.events} byId={byId} />}
              {tab === 'public' && (
                <Chat messages={st.messages} channel="public" byId={byId} meId={me.id}
                  canSend={room.status !== 'playing' || (me.alive && (phase === 'day' || phase === 'vote'))}
                  closedText={!me.alive ? 'الميتين ما يكتبون.' : 'الدردشة العامة تفتح بالنهار.'}
                  onSend={(c, b) => run(() => A.say(c, b))} />
              )}
              {tab === 'mafia' && isTeamMe && (
                <Chat messages={st.messages} channel="mafia" byId={byId} meId={me.id}
                  canSend={room.status === 'playing' && me.alive} closedText="ما تكدر تكتب هسة."
                  onSend={(c, b) => run(() => A.say(c, b))} />
              )}
            </section>
          </>
        )}
        {phase === 'lobby' && (
          <section className="panel tabs-panel">
            <Chat messages={st.messages} channel="public" byId={byId} meId={me.id} canSend
              onSend={(c, b) => run(() => A.say(c, b))} />
          </section>
        )}
      </main>

      {toast && <div className="toast" role="alert">{toast}</div>}
      {revealOpen && me.role && <RoleReveal role={me.role} promoted={me.promoted} onDone={closeReveal}
        team={players.filter((p) => p.teammate).map((p) => p.name)} />}
      {!revealOpen && <Announcement item={current} onClose={nextAnnouncement} />}
    </div>
  )
}
