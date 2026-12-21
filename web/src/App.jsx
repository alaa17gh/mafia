import { useEffect, useState } from 'react'
import Icon from './components/Icons.jsx'
import Room from './Room.jsx'
import { configured, rpc, getToken, getName, saveName, errorText } from './lib/api.js'

const parseHash = () => {
  const m = location.hash.match(/^#\/r\/(\d{4})/)
  return { room: m ? m[1] : null }
}

export default function App() {
  const [route, setRoute] = useState(parseHash)
  useEffect(() => {
    const f = () => setRoute(parseHash())
    window.addEventListener('hashchange', f)
    return () => window.removeEventListener('hashchange', f)
  }, [])

  if (!configured) return <NotConfigured />
  if (route.room) return <Room key={route.room} code={route.room} />
  return <Home />
}

function NotConfigured() {
  return (
    <main className="home">
      <h1 className="wordmark">مافيا</h1>
      <p className="home-lede">الموقع جاهز بس بعده ما انربط بالسيرفر. حط رابط Supabase والمفتاح بملف config.</p>
    </main>
  )
}

export function JoinForm({ code: fixedCode, onJoined }) {
  const [name, setName] = useState(getName)
  const [code, setCode] = useState(fixedCode || '')
  const [busy, setBusy] = useState(null)
  const [err, setErr] = useState('')

  const go = async (kind) => {
    const n = name.trim()
    if (!n) return setErr('اكتب اسمك أول.')
    setErr('')
    setBusy(kind)
    try {
      saveName(n)
      const res = kind === 'create'
        ? await rpc('create_room', { p_name: n, p_token: getToken() })
        : await rpc('join_room', { p_code: code, p_name: n, p_token: getToken() })
      if (onJoined) onJoined(res.code)
      else location.hash = `#/r/${res.code}`
    } catch (e) {
      setErr(errorText(e))
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="join">
      <label className="field">
        <span>اسمك</span>
        <input value={name} onChange={(e) => setName(e.target.value)} maxLength={20}
          placeholder="مثلاً: حسن" autoComplete="nickname" enterKeyHint="next" />
      </label>

      {!fixedCode && (
        <button className="btn btn-brass btn-wide" onClick={() => go('create')} disabled={!!busy}>
          {busy === 'create' ? 'ديفتح…' : 'افتح غرفة جديدة'}
        </button>
      )}

      <div className={fixedCode ? 'join-code fixed' : 'join-code'}>
        {!fixedCode && <span className="join-or">أو ادخل غرفة صديقك</span>}
        <div className="join-row">
          <input className="code-input" value={code} inputMode="numeric" pattern="[0-9]*" maxLength={4}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 4))}
            placeholder="0000" aria-label="كود الغرفة" readOnly={!!fixedCode} />
          <button className={fixedCode ? 'btn btn-brass' : 'btn'} onClick={() => go('join')}
            disabled={!!busy || code.length !== 4}>
            {busy === 'join' ? 'يدخل…' : 'ادخل'}
          </button>
        </div>
      </div>
      {err && <p className="error" role="alert">{err}</p>}
    </div>
  )
}

function Home() {
  return (
    <main className="home">
      <div className="home-mark" aria-hidden="true"><Icon name="mafia" size={64} /></div>
      <h1 className="wordmark">مافيا</h1>
      <p className="home-lede">اكتب اسمك، افتح غرفة، ودز الكود لجماعتك بالاتصال.</p>
      <JoinForm />
      <p className="home-foot">من ٤ لاعبين وفوك. ماكو حسابات ولا شي ينحفظ.</p>
    </main>
  )
}
