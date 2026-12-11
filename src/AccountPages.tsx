import { createContext, useContext, useEffect, useId, useState, type ComponentProps, type FormEvent, type ReactNode } from 'react'
import { Link, NavLink, Navigate, Outlet, useNavigate } from 'react-router-dom'
import { ArrowLeft, BookOpen, ChartNoAxesColumn, Clock, LayoutDashboard, LogOut, MessageCircle, Send, Settings, ShieldCheck } from 'lucide-react'
import { VisibilityButton } from '@/components/ui/btn-18'
import { accountApi, ApiError, defaults, errorMessage, goals, levels, modes, type Account, type Preferences } from './account'
import { TELEGRAM_BOT_URL } from './content'
import { authMessage, linkError, openSession, redirectTo, supabase } from './supabase'

type Session = {
  account: Account | null
  loading: boolean
  failure: string
  setAccount: (account: Account | null) => void
  refresh: () => Promise<void>
}

const AccountContext = createContext<Session | null>(null)

export function AccountProvider({ children }: { children: ReactNode }) {
  const [account, setAccount] = useState<Account | null>(null)
  const [loading, setLoading] = useState(true)
  const [failure, setFailure] = useState('')
  async function refresh() {
    setLoading(true)
    setFailure('')
    try { setAccount((await accountApi<{ account: Account }>('me')).account) }
    catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        const { data } = await supabase.auth.getSession().catch(() => ({ data: { session: null } }))
        const account = data.session ? await openSession(data.session.access_token).catch(() => null) : null
        setAccount(account)
      }
      else setFailure(errorMessage(error))
    } finally { setLoading(false) }
  }
  useEffect(() => { void refresh() }, [])
  return <AccountContext.Provider value={{ account, loading, failure, setAccount, refresh }}>{children}</AccountContext.Provider>
}

export function useAccount() {
  const session = useContext(AccountContext)
  if (!session) throw new Error('AccountProvider missing')
  return session
}

function PasswordField({ label, ...input }: Omit<ComponentProps<'input'>, 'id' | 'type'> & { label: string }) {
  const id = useId()
  const [visible, setVisible] = useState(false)

  return <div className="account-password">
    <label htmlFor={id}>{label}</label>
    <div className="password-field">
      <input {...input} id={id} type={visible ? 'text' : 'password'} />
      <VisibilityButton theme="dark" visible={visible} onVisibilityChange={setVisible} controls={id}
        fieldLabel={label} disabled={input.disabled} />
    </div>
  </div>
}

type AuthMode = 'register' | 'login' | 'recover' | 'reset'
const authTitles: Record<AuthMode, string> = {
  register: 'Crée ton compte.', login: 'Connecte-toi.', recover: 'Mot de passe oublié ?', reset: 'Choisis un nouveau mot de passe.',
}
const authActions: Record<AuthMode, string> = {
  register: 'Créer mon compte', login: 'Se connecter', recover: 'Envoyer le lien', reset: 'Enregistrer et me connecter',
}

function useFinishSession() {
  const navigate = useNavigate()
  const { setAccount } = useAccount()
  return async (accessToken: string) => {
    const account = await openSession(accessToken)
    setAccount(account)
    navigate(account.preferences ? '/app/dashboard' : '/onboarding', { replace: true })
  }
}

export function AuthPage({ mode }: { mode: AuthMode }) {
  const finish = useFinishSession()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [confirmation, setConfirmation] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [sent, setSent] = useState('')
  const [unconfirmed, setUnconfirmed] = useState(false)
  const [ready, setReady] = useState(mode !== 'reset')
  const choosing = mode === 'register' || mode === 'reset'
  const address = email.trim()

  useEffect(() => {
    if (mode !== 'reset') return
    const failure = linkError()
    if (failure) { setError(failure); return }
    let active = true
    const { data } = supabase.auth.onAuthStateChange((_event, session) => { if (session && active) setReady(true) })
    void supabase.auth.getSession().then(({ data: current }) => { if (current.session && active) setReady(true) })
    const timer = window.setTimeout(() => {
      if (active) setReady(value => {
        if (!value) setError('Ce lien n’est pas valide ou a expiré. Demande un nouveau lien.')
        return value
      })
    }, 5000)
    return () => { active = false; data.subscription.unsubscribe(); window.clearTimeout(timer) }
  }, [mode])

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (busy) return
    setError('')
    setUnconfirmed(false)
    if (choosing && password !== confirmation) {
      setError('Les deux mots de passe doivent être identiques.')
      return
    }
    setBusy(true)
    try {
      if (mode === 'register') {
        const { data, error: failure } = await supabase.auth.signUp({ email: address, password, options: { emailRedirectTo: redirectTo('/auth/callback') } })
        if (failure) throw failure
        if (data.session) await finish(data.session.access_token)
        else setSent(`On vient d’envoyer un lien de confirmation à ${address}. Clique dessus pour activer ton compte.`)
      } else if (mode === 'login') {
        const { data, error: failure } = await supabase.auth.signInWithPassword({ email: address, password })
        if (failure) {
          if (failure.code === 'email_not_confirmed') setUnconfirmed(true)
          throw failure
        }
        await finish(data.session.access_token)
      } else if (mode === 'recover') {
        const { error: failure } = await supabase.auth.resetPasswordForEmail(address, { redirectTo: redirectTo('/reset-password') })
        if (failure) throw failure
        setSent(`Si un compte existe pour ${address}, tu vas recevoir un lien pour choisir un nouveau mot de passe.`)
      } else {
        const { error: failure } = await supabase.auth.updateUser({ password })
        if (failure) throw failure
        const { data } = await supabase.auth.getSession()
        if (!data.session) throw new ApiError('Ta session a expiré. Demande un nouveau lien.', 401)
        await finish(data.session.access_token)
      }
    } catch (reason) {
      setError(reason instanceof ApiError ? reason.message : authMessage(reason as Error))
    } finally { setBusy(false) }
  }

  async function resend() {
    setBusy(true)
    setError('')
    const { error: failure } = await supabase.auth.resend({ type: 'signup', email: address, options: { emailRedirectTo: redirectTo('/auth/callback') } })
    setBusy(false)
    if (failure) setError(authMessage(failure))
    else { setUnconfirmed(false); setSent(`Nouveau lien envoyé à ${address}. Clique dessus pour activer ton compte.`) }
  }

  return <main id="main" className="wrap account-shell">
    <Link to="/" className="text-link"><ArrowLeft size={17} aria-hidden="true" /> Retour à l’accueil</Link>
    <div className="account-card">
      {sent ? <div className="account-form">
        <h1>Vérifie ta boîte mail.</h1>
        <p role="status">{sent}</p>
        <p>Pense à regarder dans tes spams. Le lien est valable une heure.</p>
        {error && <p role="alert" className="practice-error">{error}</p>}
        {mode === 'register' && <button className="button practice-secondary" type="button" disabled={busy} onClick={resend}>Renvoyer l’email</button>}
        <Link to="/login" className="text-link">Retour à la connexion</Link>
      </div> : <form className="account-form" onSubmit={submit}>
        <h1>{authTitles[mode]}</h1>
        {mode === 'register' && <p>Ton adresse email et un mot de passe suffisent. Ton compte est gratuit.</p>}
        {mode === 'recover' && <p>Entre ton adresse email : on t’envoie un lien pour choisir un nouveau mot de passe.</p>}
        {mode !== 'reset' && <label>Adresse email<input type="email" autoComplete="email" inputMode="email" required maxLength={254}
          value={email} onChange={event => setEmail(event.target.value)} /></label>}
        {mode !== 'recover' && ready && <PasswordField label={mode === 'reset' ? 'Nouveau mot de passe' : 'Mot de passe'}
          autoComplete={mode === 'login' ? 'current-password' : 'new-password'} required minLength={mode === 'login' ? 1 : 10} maxLength={128}
          value={password} onChange={event => setPassword(event.target.value)} />}
        {choosing && ready && <PasswordField label="Confirme le mot de passe" required minLength={10} maxLength={128}
          autoComplete="new-password" value={confirmation} onChange={event => setConfirmation(event.target.value)} />}
        {mode === 'reset' && !ready && !error && <p role="status">Vérification du lien…</p>}
        {error && <p role="alert" className="practice-error">{error}</p>}
        {unconfirmed && <button type="button" className="text-link" disabled={busy || !address} onClick={resend}>Renvoyer l’email de confirmation</button>}
        {ready && <button type="submit" className="button" disabled={busy}>{busy ? 'Un instant…' : authActions[mode]}</button>}
        <div className="account-inline">
          {mode === 'login' ? <><Link to="/register">Créer un compte</Link><Link to="/recover">Mot de passe oublié ?</Link></> : <Link to="/login">Se connecter</Link>}
          {mode === 'reset' && error && <Link to="/recover">Demander un nouveau lien</Link>}
          <Link to="/confidentialite">Confidentialité</Link>
        </div>
      </form>}
    </div>
  </main>
}

export function AuthCallback() {
  const finish = useFinishSession()
  const [error, setError] = useState(() => linkError())

  useEffect(() => {
    if (error) return
    let active = true
    let started = false
    function open(token: string) {
      if (started) return
      started = true
      finish(token).catch(reason => { if (active) setError(errorMessage(reason)) })
    }
    const { data } = supabase.auth.onAuthStateChange((_event, session) => { if (session) open(session.access_token) })
    void supabase.auth.getSession().then(({ data: current }) => { if (current.session) open(current.session.access_token) })
    const timer = window.setTimeout(() => {
      if (active && !started) setError('Ce lien n’est pas valide ou a expiré. Connecte-toi pour recevoir un nouveau lien.')
    }, 6000)
    return () => { active = false; data.subscription.unsubscribe(); window.clearTimeout(timer) }
  }, [])

  return <main id="main" className="wrap account-shell"><div className="account-card"><div className="account-form">
    <h1>{error ? 'Lien invalide.' : 'Adresse confirmée !'}</h1>
    {error ? <><p role="alert" className="practice-error">{error}</p><Link to="/login" className="button">Se connecter</Link></>
      : <p role="status">Ouverture de ton espace…</p>}
  </div></div></main>
}

export function RequireAccount({ onboarding = false }: { onboarding?: boolean }) {
  const { account, failure, loading, refresh } = useAccount()
  if (loading) return <main id="main" className="wrap account-shell"><p role="status">Chargement de ton espace…</p></main>
  if (failure) return <main id="main" className="wrap account-shell"><p role="alert">{failure}</p><button className="button" onClick={refresh}>Réessayer</button></main>
  if (!account) return <Navigate to="/login" replace />
  if (!onboarding && !account.preferences) return <Navigate to="/onboarding" replace />
  return <Outlet />
}

function PreferencesForm({ onboarding = false }: { onboarding?: boolean }) {
  const { account, setAccount } = useAccount()
  const navigate = useNavigate()
  const [value, setValue] = useState(account?.preferences || defaults)
  const [step, setStep] = useState(0)
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState('')
  const fields = [
    { title: 'Ton niveau d’anglais', name: 'level', options: levels },
    { title: 'Ton objectif', name: 'goal', options: goals },
    { title: 'Ton mode préféré', name: 'mode', options: modes },
    { title: 'Ton temps quotidien', name: 'dailyMinutes', options: [[10, '10 minutes'], [20, '20 minutes'], [30, '30 minutes']] },
  ] as const

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (onboarding && step < fields.length - 1) { setStep(step + 1); return }
    setBusy(true)
    setStatus('')
    try {
      const result = await accountApi<{ account: Account }>('preferences', value)
      setAccount(result.account)
      if (onboarding) navigate('/app/dashboard', { replace: true })
      else setStatus('Préférences enregistrées.')
    } catch (reason) { setStatus(errorMessage(reason)) }
    finally { setBusy(false) }
  }

  return <form className="account-form" onSubmit={submit}>
    {onboarding && <p className="eyebrow">Étape {step + 1} sur {fields.length}</p>}
    {fields.map((field, index) => (!onboarding || index === step) &&
      <fieldset className="choice-field" key={field.name}>
        <legend>{field.title}</legend>
        <div className="choice-options">{field.options.map(([key, label]) =>
          <label key={key}><input type="radio" name={field.name} checked={value[field.name] === key} onChange={() =>
            setValue(previous => ({ ...previous, [field.name]: key }) as Preferences)} /><span>{label}</span></label>)}</div>
      </fieldset>)}
    <div className="account-inline">
      {onboarding && step > 0 && <button type="button" className="text-link" onClick={() => setStep(step - 1)}>Retour</button>}
      <button className="button" disabled={busy} type="submit">{onboarding ? step < fields.length - 1 ? 'Continuer' : 'Commencer' : 'Enregistrer'}</button>
    </div>
    {status && <p role="status">{status}</p>}
  </form>
}

export function Onboarding() {
  return <main id="main" className="wrap account-shell"><div className="account-card">
    <h1>Configure ta pratique.</h1><PreferencesForm onboarding />
  </div></main>
}

const navigation = [
  ['Dashboard', 'dashboard', LayoutDashboard], ['AI Tutor', 'tutor', MessageCircle],
  ['My Vocabulary', 'vocabulary', BookOpen],
  ['My Progress', 'progress', ChartNoAxesColumn], ['Settings', 'settings', Settings],
] as const

function LocalClock() {
  const [now, setNow] = useState(() => new Date())

  useEffect(() => {
    let timer: number
    function update() {
      window.clearTimeout(timer)
      const current = new Date()
      setNow(current)
      timer = window.setTimeout(update, 60_000 - current.getTime() % 60_000)
    }

    update()
    document.addEventListener('visibilitychange', update)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', update)
    }
  }, [])

  const localTime = new Intl.DateTimeFormat('fr-FR', {
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).format(now)

  return <div className="app-clock">
    <Clock size={16} aria-hidden="true" />
    <span>Heure locale</span>
    <time dateTime={localTime}>{localTime}</time>
  </div>
}

export function AppLayout() {
  const { account, setAccount } = useAccount()
  const navigate = useNavigate()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  async function logout() {
    setBusy(true)
    try {
      await accountApi('logout', {})
      await supabase.auth.signOut({ scope: 'local' }).catch(() => undefined)
      setAccount(null)
      navigate('/login', { replace: true })
    } catch (reason) { setError(errorMessage(reason)) }
    finally { setBusy(false) }
  }
  return <main id="main" className="wrap app-layout">
    <aside className="app-sidebar">
      <p className="app-username">{account?.username}</p>
      <LocalClock />
      <nav aria-label="Espace EnglishMate">
        {navigation.map(([label, route, Icon]) => <NavLink key={route} to={route}><Icon size={18} aria-hidden="true" />{label}</NavLink>)}
        {account?.admin && <NavLink to="admin"><ShieldCheck size={18} aria-hidden="true" />Admin</NavLink>}
        <a href={TELEGRAM_BOT_URL}><Send size={18} aria-hidden="true" />Telegram</a>
        <button type="button" onClick={logout} disabled={busy}><LogOut size={18} aria-hidden="true" />Logout</button>
      </nav>
      {error && <p className="practice-error" role="alert">{error}</p>}
    </aside>
    <div className="app-content"><Outlet /></div>
  </main>
}

type Stats = { seconds: number; messages: number; conversations: number; words: number; activity: { day: string; messages: number; seconds: number }[] }
const duration = (seconds: number) => seconds < 60 ? `${seconds} s` : `${Math.floor(seconds / 60)} min ${seconds % 60} s`

export function Dashboard({ progress = false }: { progress?: boolean }) {
  const { account } = useAccount()
  const preferences = account?.preferences
  const [stats, setStats] = useState<Stats | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    const controller = new AbortController()
    accountApi<Stats>('dashboard', undefined, controller.signal).then(setStats).catch(reason => {
      if (!controller.signal.aborted) setError(errorMessage(reason))
    })
    return () => controller.abort()
  }, [])
  return <section className="app-page">
    <h1 lang="en">{progress ? 'My Progress' : `Welcome back, ${account?.username.split('@')[0]}!`}</h1>
    {!progress && preferences && <article className="app-daily">
      <h2 lang="en">Ready for your {preferences.dailyMinutes}-minute English practice?</h2>
      <p lang="en">{levels.find(([key]) => key === preferences.level)?.[1]} · {goals.find(([key]) => key === preferences.goal)?.[1]}</p>
      <Link to="/app/tutor" className="button">Démarrer ma séance</Link>
    </article>}
    {error && <p role="alert" className="practice-error">{error}</p>}
    {!stats && !error && <p role="status">Chargement de tes statistiques…</p>}
    {stats && <>
      <dl className="app-stats">
        <div><dt>Pratique vocale</dt><dd>{duration(stats.seconds)}</dd></div>
        <div><dt>Mots enregistrés</dt><dd>{stats.words}</dd></div>
        <div><dt>Messages Web</dt><dd>{stats.messages}</dd></div>
      </dl>
      <article className="app-panel"><h2>Les sept derniers jours</h2>
        {stats.activity.length ? <ul className="app-activity">{stats.activity.map(day =>
          <li key={day.day}><time dateTime={day.day}>{new Intl.DateTimeFormat('fr', { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(day.day))}</time>
            <span>{day.messages} {day.messages === 1 ? 'message' : 'messages'} · {duration(day.seconds)} à l’oral</span></li>)}</ul>
          : <p>Ta première séance apparaîtra ici.</p>}
      </article>
    </>}
  </section>
}

type Word = { id: string; term: string; note: string }

export function Vocabulary() {
  const [words, setWords] = useState<Word[]>([])
  const [term, setTerm] = useState('')
  const [note, setNote] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(true)
  useEffect(() => {
    const controller = new AbortController()
    setBusy(true)
    accountApi<{ words: Word[] }>('vocabulary', undefined, controller.signal).then(result => setWords(result.words))
      .catch(reason => { if (!controller.signal.aborted) setError(errorMessage(reason)) })
      .finally(() => { if (!controller.signal.aborted) setBusy(false) })
    return () => controller.abort()
  }, [])

  async function save(event: FormEvent) {
    event.preventDefault()
    setError('')
    setBusy(true)
    try {
      const { word } = await accountApi<{ word: Word }>('vocabulary', { term, note })
      setWords(previous => [word, ...previous.filter(item => item.id !== word.id)])
      setTerm('')
      setNote('')
    } catch (reason) { setError(errorMessage(reason)) }
    finally { setBusy(false) }
  }

  async function remove(id: string) {
    setError('')
    setBusy(true)
    try {
      await accountApi('delete-word', { id })
      setWords(previous => previous.filter(word => word.id !== id))
    } catch (reason) { setError(errorMessage(reason)) }
    finally { setBusy(false) }
  }

  return <section className="app-page"><h1 lang="en">My Vocabulary</h1>
    <form className="account-form app-panel" onSubmit={save}>
      <label>Mot ou expression<input required maxLength={100} value={term} onChange={event => setTerm(event.target.value)} /></label>
      <label>Définition ou exemple<textarea maxLength={500} value={note} onChange={event => setNote(event.target.value)} /></label>
      <button className="button" type="submit" disabled={busy}>Enregistrer le mot</button>
    </form>
    {error && <p role="alert" className="practice-error">{error}</p>}
    <ul className="app-list">{words.map(word => <li className="app-panel" key={word.id}>
      <strong lang="en">{word.term}</strong><p>{word.note}</p>
      <button className="text-link" disabled={busy} onClick={() => remove(word.id)}>Retirer</button>
    </li>)}</ul>
  </section>
}

export function AccountSettings() {
  const { setAccount } = useAccount()
  const navigate = useNavigate()
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  async function remove(event: FormEvent) {
    event.preventDefault()
    setBusy(true)
    setError('')
    try {
      await accountApi('delete-account', { password })
      await supabase.auth.signOut({ scope: 'local' }).catch(() => undefined)
      setAccount(null)
      navigate('/', { replace: true })
    } catch (reason) { setError(errorMessage(reason)) }
    finally { setBusy(false) }
  }
  return <section className="app-page"><h1>Préférences.</h1>
    <div className="app-panel"><PreferencesForm /></div>
    <details className="app-panel account-delete">
      <summary>Supprimer mon compte</summary>
      <form className="account-form" onSubmit={remove}>
        <p>Ton compte, tes conversations et ton vocabulaire seront supprimés.</p>
        <PasswordField label="Confirme avec ton mot de passe" required autoComplete="current-password"
          value={password} onChange={event => setPassword(event.target.value)} />
        {error && <p className="practice-error" role="alert">{error}</p>}
        <button className="button" disabled={busy || !password}>Supprimer définitivement</button>
      </form>
    </details>
  </section>
}

type TelegramUser = {
  id: string; first_name: string | null; last_name: string | null; username: string | null; language_code: string | null
  level: string | null; first_seen: string | null; last_seen: string | null; messages: number; voice_messages: number
}
type TelegramStats = {
  users: number; new_today: number | null; new_week: number | null; active_today: number | null; active_week: number | null
  messages: number | null; voice_messages: number | null; signups: { day: string; users: number }[]; latest: TelegramUser[]
}

type AdminStats = {
  users: number; onboarded: number; new_today: number; new_week: number; new_month: number
  active_today: number; active_week: number; messages: number; voice_messages: number; voice_seconds: number
  words: number; telegram: TelegramStats | null
  email_recipients?: number; email_ready?: boolean
  signups: { day: string; users: number }[]
  latest: { email: string; created_at: string; level: string | null; messages: number; last_active: string | null }[]
}

const shortDate = (value: string) => new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'short' }).format(new Date(value))
const fullDate = (value: string) => new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(new Date(value))

export function AdminPage() {
  const { account } = useAccount()
  const [stats, setStats] = useState<AdminStats | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function load(signal?: AbortSignal) {
    setBusy(true)
    setError('')
    try { setStats(await accountApi<AdminStats>('admin', undefined, signal)) }
    catch (reason) { if (!signal?.aborted) setError(errorMessage(reason)) }
    finally { if (!signal?.aborted) setBusy(false) }
  }

  useEffect(() => {
    if (!account?.admin) return
    const controller = new AbortController()
    void load(controller.signal)
    return () => controller.abort()
  }, [account?.admin])

  if (!account?.admin) return <Navigate to="/app/dashboard" replace />
  const telegramDays = new Map((stats?.telegram?.signups ?? []).map(day => [day.day, day.users]))
  const peak = Math.max(1, ...(stats?.signups.map(day => day.users + (telegramDays.get(day.day) ?? 0)) ?? [1]))
  const tg = stats?.telegram
  const telegramName = (user: TelegramUser) => [user.first_name, user.last_name].filter(Boolean).join(' ') || 'Compte Telegram'

  return <section className="app-page admin-page">
    <div className="admin-head">
      <h1>Espace admin</h1>
      <button type="button" className="button practice-secondary" disabled={busy} onClick={() => load()}>{busy ? 'Actualisation…' : 'Actualiser'}</button>
    </div>
    {error && <p role="alert" className="practice-error">{error}</p>}
    {!stats && !error && <p role="status">Chargement des statistiques…</p>}
    {stats && <>
      <dl className="app-stats admin-stats">
        <div className="admin-highlight"><dt>Utilisateurs au total</dt><dd>{stats.users + (tg?.users ?? 0)}</dd></div>
        <div><dt>Inscrits sur le Web</dt><dd>{stats.users}</dd></div>
        {tg && <div className="admin-telegram"><dt>Utilisateurs Telegram</dt><dd>{tg.users}</dd></div>}
        <div><dt>Nouveaux Web aujourd’hui</dt><dd>{stats.new_today}</dd></div>
        <div><dt>Nouveaux Web (7 jours)</dt><dd>{stats.new_week}</dd></div>
        <div><dt>Nouveaux Web (30 jours)</dt><dd>{stats.new_month}</dd></div>
        <div><dt>Actifs Web aujourd’hui</dt><dd>{stats.active_today}</dd></div>
        <div><dt>Actifs Web (7 jours)</dt><dd>{stats.active_week}</dd></div>
        <div><dt>Profil configuré</dt><dd>{stats.onboarded}</dd></div>
        <div><dt>Messages Web</dt><dd>{stats.messages}</dd></div>
        <div><dt>Vocaux Web</dt><dd>{stats.voice_messages}</dd></div>
        <div><dt>Temps à l’oral</dt><dd>{duration(stats.voice_seconds)}</dd></div>
        <div><dt>Mots enregistrés</dt><dd>{stats.words}</dd></div>
      </dl>
      {tg && <Broadcast recipients={tg.users} />}
      <EmailBroadcast recipients={stats.email_recipients ?? 0} ready={!!stats.email_ready} />
      <EmailOne ready={!!stats.email_ready} />
      <article className="app-panel">
        <h2>Nouveaux utilisateurs sur 14 jours</h2>
        <p className="admin-legend"><span className="web" /> Web <span className="tg" /> Telegram</p>
        <ol className="admin-chart" aria-label="Nouveaux utilisateurs par jour">
          {stats.signups.map(day => {
            const fromTelegram = telegramDays.get(day.day) ?? 0
            return <li key={day.day} title={`${shortDate(day.day)} : ${day.users} Web, ${fromTelegram} Telegram`}>
              <span className="admin-stack">
                <span className="admin-bar tg" style={{ height: `${fromTelegram / peak * 100}%` }} />
                <span className="admin-bar" style={{ height: `${Math.max(day.users || fromTelegram ? 0 : 3, day.users / peak * 100)}%` }} />
              </span>
              <strong>{day.users + fromTelegram}</strong>
              <small>{shortDate(day.day)}</small>
            </li>
          })}
        </ol>
      </article>
      <article className="app-panel">
        <h2>Derniers inscrits sur le Web</h2>
        {stats.latest.length ? <div className="admin-table-wrap"><table className="admin-table">
          <thead><tr><th>Email</th><th>Inscrit le</th><th>Niveau</th><th>Messages</th><th>Dernière activité</th></tr></thead>
          <tbody>{stats.latest.map(user => <tr key={user.email}>
            <td>{user.email}</td><td>{fullDate(user.created_at)}</td>
            <td>{levels.find(([key]) => key === user.level)?.[1] ?? '—'}</td>
            <td>{user.messages}</td><td>{user.last_active ? fullDate(user.last_active) : '—'}</td>
          </tr>)}</tbody>
        </table></div> : <p>Aucun inscrit pour l’instant.</p>}
      </article>
      {tg && <article className="app-panel admin-telegram-panel">
        <h2>Utilisateurs Telegram</h2>
        <dl className="app-stats admin-stats">
          <div><dt>Utilisateurs</dt><dd>{tg.users}</dd></div>
          <div><dt>Nouveaux aujourd’hui</dt><dd>{tg.new_today ?? '—'}</dd></div>
          <div><dt>Nouveaux (7 jours)</dt><dd>{tg.new_week ?? '—'}</dd></div>
          <div><dt>Actifs aujourd’hui</dt><dd>{tg.active_today ?? '—'}</dd></div>
          <div><dt>Actifs (7 jours)</dt><dd>{tg.active_week ?? '—'}</dd></div>
          <div><dt>Messages</dt><dd>{tg.messages ?? '—'}</dd></div>
          <div><dt>Vocaux</dt><dd>{tg.voice_messages ?? '—'}</dd></div>
        </dl>
        {tg.latest.length ? <div className="admin-table-wrap"><table className="admin-table">
          <thead><tr><th>Nom</th><th>Pseudo</th><th>Arrivé le</th><th>Dernière activité</th><th>Messages</th><th>Vocaux</th><th>Niveau</th><th>Langue</th></tr></thead>
          <tbody>{tg.latest.map(user => <tr key={user.id}>
            <td>{telegramName(user)}</td>
            <td>{user.username ? <a href={`https://t.me/${user.username}`} target="_blank" rel="noreferrer">@{user.username}</a> : '—'}</td>
            <td>{user.first_seen ? fullDate(user.first_seen) : 'Avant le suivi'}</td>
            <td>{user.last_seen ? fullDate(user.last_seen) : '—'}</td>
            <td>{user.messages}</td><td>{user.voice_messages}</td>
            <td>{levels.find(([key]) => key === user.level)?.[1] ?? '—'}</td>
            <td>{user.language_code?.toUpperCase() ?? '—'}</td>
          </tr>)}</tbody>
        </table></div> : <p>Les infos des utilisateurs Telegram apparaîtront dès leur prochain message au bot.</p>}
      </article>}
    </>}
  </section>
}

// Message à tous les utilisateurs Telegram, envoyé par le bot avec notification
function Broadcast({ recipients }: { recipients: number }) {
  const [text, setText] = useState('')
  const [state, setState] = useState<'idle' | 'sending'>('idle')
  const [result, setResult] = useState<{ total: number; sent: number; blocked: number; failed: number } | null>(null)
  const [error, setError] = useState('')
  async function send(event: FormEvent) {
    event.preventDefault()
    if (!text.trim() || state === 'sending') return
    if (!window.confirm(`Envoyer ce message à ${recipients} utilisateur(s) Telegram ? Ils recevront une notification.`)) return
    setState('sending'); setError(''); setResult(null)
    try { setResult(await accountApi('broadcast', { text, confirm: recipients })) }
    catch (reason) { setError(errorMessage(reason)) }
    finally { setState('idle') }
  }
  return <article className="app-panel admin-broadcast">
    <h2>Message à tous les utilisateurs Telegram</h2>
    <p className="admin-note">Envoyé par le bot à {recipients} utilisateur(s), avec une notification. Écris <code>{'{prénom}'}</code> pour insérer le prénom de chacun. Les boutons « 💬 Parler avec Nova » et « 🎚️ Changer de niveau » sont ajoutés sous le message.</p>
    <form onSubmit={send}>
      <label htmlFor="broadcast-text" className="sr-only">Message</label>
      <textarea id="broadcast-text" rows={8} maxLength={3500} value={text} onChange={event => setText(event.target.value)} placeholder="👋 Salut {prénom} ! …" />
      <div className="admin-broadcast-foot">
        <small>{text.length} / 3 500</small>
        <button type="submit" className="button" disabled={!text.trim() || state === 'sending'}>{state === 'sending' ? 'Envoi en cours…' : `Envoyer à ${recipients} utilisateur(s)`}</button>
      </div>
    </form>
    {error && <p role="alert" className="practice-error">{error}</p>}
    {result && <p role="status" className="admin-result">✅ {result.sent} message(s) envoyé(s) sur {result.total}{result.blocked ? ` · ${result.blocked} utilisateur(s) ont bloqué le bot ou supprimé la conversation` : ''}{result.failed ? ` · ${result.failed} échec(s)` : ''}.</p>}
  </article>
}

// E-mail à tous les inscrits du site (les désinscrits sont exclus)
function EmailBroadcast({ recipients, ready }: { recipients: number; ready: boolean }) {
  const [subject, setSubject] = useState('')
  const [text, setText] = useState('')
  const [state, setState] = useState<'idle' | 'sending'>('idle')
  const [result, setResult] = useState<{ total: number; sent: number; failed: number; stopped: string } | null>(null)
  const [error, setError] = useState('')
  async function send(event: FormEvent) {
    event.preventDefault()
    if (!subject.trim() || !text.trim() || state === 'sending') return
    if (!window.confirm(`Envoyer cet e-mail à ${recipients} inscrit(s) du site ?`)) return
    setState('sending'); setError(''); setResult(null)
    try { setResult(await accountApi('broadcast-email', { subject, text, confirm: recipients })) }
    catch (reason) { setError(errorMessage(reason)) }
    finally { setState('idle') }
  }
  return <article className="app-panel admin-broadcast">
    <h2>E-mail à tous les inscrits du site</h2>
    <p className="admin-note">Envoyé par e-mail à {recipients} inscrit(s), avec un bouton « 💬 Parler avec Nova » et un lien de désinscription. Les personnes désinscrites ne le reçoivent pas.</p>
    {!ready && <p className="practice-error">L’envoi d’e-mails n’est pas encore configuré : ajoute BREVO_API_KEY et BREVO_SENDER_EMAIL dans les variables du service Render.</p>}
    <form onSubmit={send}>
      <label htmlFor="mail-subject" className="sr-only">Objet</label>
      <input id="mail-subject" className="admin-subject" maxLength={120} value={subject} onChange={event => setSubject(event.target.value)} placeholder="Objet : Nova t’attend pour pratiquer 🇬🇧" />
      <label htmlFor="mail-text" className="sr-only">Message</label>
      <textarea id="mail-text" rows={7} maxLength={3500} value={text} onChange={event => setText(event.target.value)} placeholder="👋 Salut ! …" />
      <div className="admin-broadcast-foot">
        <small>{text.length} / 3 500</small>
        <button type="submit" className="button" disabled={!ready || !recipients || !subject.trim() || !text.trim() || state === 'sending'}>{state === 'sending' ? 'Envoi en cours…' : `Envoyer à ${recipients} inscrit(s)`}</button>
      </div>
    </form>
    {error && <p role="alert" className="practice-error">{error}</p>}
    {result && <p role="status" className="admin-result">✅ {result.sent} e-mail(s) envoyé(s) sur {result.total}{result.failed ? ` · ${result.failed} échec(s)` : ''}{result.stopped ? ` · Arrêt : ${result.stopped}` : ''}.</p>}
  </article>
}

// E-mail personnel à un inscrit précis (anniversaire, message de suivi…)
function EmailOne({ ready }: { ready: boolean }) {
  const [email, setEmail] = useState('')
  const [subject, setSubject] = useState('')
  const [text, setText] = useState('')
  const [state, setState] = useState<'idle' | 'sending'>('idle')
  const [done, setDone] = useState('')
  const [error, setError] = useState('')
  async function send(event: FormEvent) {
    event.preventDefault()
    if (!email.trim() || !subject.trim() || !text.trim() || state === 'sending') return
    if (!window.confirm(`Envoyer cet e-mail à ${email.trim()} ?`)) return
    setState('sending'); setError(''); setDone('')
    try { await accountApi('email-one', { email, subject, text }); setDone(`✅ E-mail envoyé à ${email.trim()}.`) }
    catch (reason) { setError(errorMessage(reason)) }
    finally { setState('idle') }
  }
  return <article className="app-panel admin-broadcast">
    <h2>E-mail à un inscrit</h2>
    <p className="admin-note">Un message personnel envoyé à une seule personne inscrite sur le site, avec le bouton « 💬 Parler avec Nova ».</p>
    {!ready && <p className="practice-error">L’envoi d’e-mails n’est pas encore configuré : ajoute BREVO_API_KEY et BREVO_SENDER_EMAIL dans les variables du service Render.</p>}
    <form onSubmit={send}>
      <label htmlFor="one-email" className="sr-only">Adresse e-mail</label>
      <input id="one-email" type="email" className="admin-subject" value={email} onChange={event => setEmail(event.target.value)} placeholder="Adresse e-mail de l’inscrit" />
      <label htmlFor="one-subject" className="sr-only">Objet</label>
      <input id="one-subject" className="admin-subject" maxLength={120} value={subject} onChange={event => setSubject(event.target.value)} placeholder="Objet" />
      <label htmlFor="one-text" className="sr-only">Message</label>
      <textarea id="one-text" rows={7} maxLength={3500} value={text} onChange={event => setText(event.target.value)} placeholder="Ton message…" />
      <div className="admin-broadcast-foot">
        <small>{text.length} / 3 500</small>
        <button type="submit" className="button" disabled={!ready || !email.trim() || !subject.trim() || !text.trim() || state === 'sending'}>{state === 'sending' ? 'Envoi…' : 'Envoyer'}</button>
      </div>
    </form>
    {error && <p role="alert" className="practice-error">{error}</p>}
    {done && <p role="status" className="admin-result">{done}</p>}
  </article>
}
