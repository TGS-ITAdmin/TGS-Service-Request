import { useState, useEffect, useCallback } from 'react'
import { notifyError } from './lib/errors.js'
import { api } from './api.js'
import Dashboard from './pages/Dashboard.jsx'
import TicketsWorkspace from './pages/TicketsWorkspace.jsx'
import NewTicket from './pages/NewTicket.jsx'
import PeopleSettings from './pages/PeopleSettings.jsx'
import Projects from './pages/Projects.jsx'
import Archive from './pages/Archive.jsx'
import MyTasks from './pages/MyTasks.jsx'
import Login from './pages/Login.jsx'
import ChangePassword from './pages/ChangePassword.jsx'
import { AuthProvider, useAuth, isStaff, isAdmin } from './AuthContext.jsx'
import { Avatar } from './components/Badge.jsx'
import { Bi } from './components/Icons.jsx'

// A shared ticket link looks like https://your-site/?ticket=<id>. Remember it across the sign-in screen, then open it.
const OPEN_KEY = 'hd_open_ticket'
try {
  const q = new URLSearchParams(window.location.search).get('ticket')
  if (q) { sessionStorage.setItem(OPEN_KEY, q); window.history.replaceState({}, '', window.location.pathname) }
} catch {}

function Shell() {
  const { user, checking, unreachable, retry, logout, viewing, canViewAs, startViewAs, stopViewAs } = useAuth()
  const [page, setPage] = useState('dashboard')
  const [selectedTicket, setSelectedTicket] = useState(null)
  const [selectedProject, setSelectedProject] = useState(null)
  const [showNew, setShowNew] = useState(false)
  const [refreshKey, setRefreshKey] = useState(0)
  const [showPassword, setShowPassword] = useState(false)

  const refresh = () => setRefreshKey(k => k + 1)

  useEffect(() => {
    if (!user) return
    try {
      const id = sessionStorage.getItem(OPEN_KEY)
      if (id) {
        sessionStorage.removeItem(OPEN_KEY)
        // emails link by ticket number (…/?ticket=1051), the copied link uses the id
        const open = (tid) => { setSelectedTicket(tid); setPage('tickets') }
        if (/^\d+$/.test(id)) api.tickets.idByNum(id).then(r => open(r.id)).catch(() => { setPage('tickets'); notifyError(new Error(`Ticket #${id} was not found, or you do not have access to it.`)) })
        else open(id)
      }
    } catch {}
  }, [user])

  // Projects feed both the Projects page and the sidebar shortcuts (null = still loading / not staff)
  const [projects, setProjects] = useState(null)
  const staff = isStaff(user)
  const loadProjects = useCallback(() => staff ? api.projects.list().then(setProjects).catch(() => setProjects(p => p ?? [])) : Promise.resolve(), [staff])
  useEffect(() => { loadProjects() }, [loadProjects])
  const openProject = (id) => { setSelectedProject(id); setSelectedTicket(null); setPage('projects') }

  const handleNewCreated = (ticket) => {
    setShowNew(false)
    refresh()
    setSelectedTicket(ticket.id)
    setPage('tickets')
  }

  if (checking) {
    return <div className="flex items-center justify-center h-screen text-gray-400">Loading…</div>
  }
  if (unreachable) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gray-50 px-4">
        <div className="card p-8 max-w-sm text-center">
          <div className="text-4xl mb-2 text-slate-400"><Bi name="wifi-off" size={40} /></div>
          <div className="font-semibold text-gray-900">Can't reach the server</div>
          <p className="text-sm text-gray-500 mt-1">You're still signed in. Check your connection, then try again.</p>
          <button className="btn-primary mt-5 mx-auto" onClick={retry}>Retry</button>
        </div>
      </div>
    )
  }
  if (!user) return <Login />
  if (user.must_change_password) return <ChangePassword forced />

  const NAV = [
    { id: 'dashboard', label: 'Dashboard', icon: 'grid-1x2-fill' },
    { id: 'tickets', label: 'Tickets', icon: 'ticket-perforated' },
    ...(isStaff(user) ? [{ id: 'mytasks', label: 'My tasks', icon: 'check2-square' }, { id: 'projects', label: 'Projects', icon: 'kanban' }, { id: 'archive', label: 'Archive', icon: 'archive' }, { id: 'people', label: 'People', icon: 'people' }] : []),
  ]

  return (
    <div className="flex flex-col h-screen">
    {viewing && (
      <div className="bg-amber-400 text-amber-950 text-sm px-4 py-1.5 flex items-center gap-3 flex-shrink-0" role="status">
        <span><Bi name="eye-fill" /> Viewing as <strong>{user.name}</strong> ({user.role}) — view only, nothing can be added or changed.</span>
        <button onClick={stopViewAs} className="ml-auto bg-amber-950 text-white rounded px-2.5 py-0.5 text-xs hover:bg-black">Back to my account</button>
      </div>
    )}
    <div className="flex flex-1 min-h-0 bg-gray-50 overflow-hidden">
      {/* Sidebar */}
      <nav className="w-56 bg-slate-900 flex flex-col flex-shrink-0">
        <div className="px-5 py-5 border-b border-slate-800">
          <div className="flex items-center gap-2">
            <Bi name="ticket-perforated-fill" size={26} className="text-amber-400" />
            <div>
              <div className="text-white font-bold text-base leading-tight">HelpDesk</div>
              <div className="text-slate-400 text-xs">Ticketing System</div>
            </div>
          </div>
        </div>

        <div className="flex-1 px-3 py-4 space-y-1 overflow-y-auto min-h-0">
          {NAV.map(n => (
            <button
              key={n.id}
              onClick={() => { setPage(n.id); if (n.id !== 'tickets') setSelectedTicket(null); if (n.id === 'projects') setSelectedProject(null) }}
              className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium transition-all ${
                page === n.id
                  ? 'bg-blue-600 text-white'
                  : 'text-slate-400 hover:text-white hover:bg-slate-800'
              }`}
            >
              <Bi name={n.icon} size={17} />
              {n.label}
            </button>
          ))}

          {staff && projects && (() => {
            const live = projects.filter(p => !p.archived)
            const groups = [['Starred', live.filter(p => p.is_favorite), 'star-fill'], ['My projects', live.filter(p => p.my_role), null]]
            return groups.filter(([, list]) => list.length).map(([title, list, mark]) => (
              <div key={title} className="pt-4" data-testid={`sidebar-${title}`}>
                <div className="px-3 pb-1 text-[11px] font-semibold uppercase tracking-wide text-slate-500">{title}</div>
                {list.map(p => (
                  <button key={p.id} onClick={() => openProject(p.id)} title={p.name} aria-label={`${title}: ${p.name}`}
                    className={`w-full flex items-center gap-2.5 px-3 py-1.5 rounded-lg text-sm transition-all ${page === 'projects' && selectedProject === p.id ? 'bg-slate-700 text-white' : 'text-slate-400 hover:text-white hover:bg-slate-800'}`}>
                    <span className="w-2.5 h-2.5 rounded-sm flex-shrink-0" style={{ background: p.color }} />
                    <span className="truncate flex-1 text-left">{p.name}</span>
                    {mark && <Bi name={mark} size={11} className="text-amber-400" />}
                  </button>
                ))}
              </div>
            ))
          })()}
        </div>

        <div className="px-3 py-4 border-t border-slate-800">
          <button
            onClick={() => setShowNew(true)}
            disabled={!!viewing}
            className="w-full btn bg-blue-600 text-white hover:bg-blue-500 justify-center"
          >
            <Bi name="plus-lg" /> New Ticket
          </button>
        </div>

        {canViewAs && <ViewAsPicker onPick={startViewAs} />}
        <div className="px-5 py-3 border-t border-slate-800">
          <div className="flex items-center gap-2">
            <Avatar name={user.name} color={user.color} />
            <div className="min-w-0">
              <div className="text-white text-xs font-medium truncate">{user.name}</div>
              <div className="text-slate-500 text-xs truncate">{user.email}</div>
            </div>
            <button onClick={() => setShowPassword(true)} disabled={!!viewing} className="ml-auto text-slate-500 hover:text-white text-xs" title="Change password" aria-label="Change password"><Bi name="key" size={15} /></button>
            <button onClick={logout} className="text-slate-500 hover:text-white text-xs" title="Sign out" aria-label="Sign out"><Bi name="box-arrow-right" size={15} /></button>
          </div>
        </div>
      </nav>

      {/* Main */}
      <main className="flex-1 overflow-hidden">
        {page === 'dashboard' && <Dashboard onSelect={(id) => { setSelectedTicket(id); setPage('tickets') }} />}
        {page === 'tickets' && (
          <TicketsWorkspace
            selectedId={selectedTicket}
            onSelect={setSelectedTicket}
            onNew={() => setShowNew(true)}
            refreshKey={refreshKey}
          />
        )}
        {page === 'mytasks' && isStaff(user) && <MyTasks onProjectsChanged={loadProjects} />}
        {page === 'projects' && isStaff(user) && <Projects openId={selectedProject} onOpen={setSelectedProject} projects={projects} load={loadProjects} />}
        {page === 'archive' && isStaff(user) && <Archive onRestored={() => { refresh(); loadProjects() }} />}
        {page === 'people' && isStaff(user) && <PeopleSettings />}
      </main>

      {showPassword && <ChangePassword onClose={() => setShowPassword(false)} />}
      {showNew && <NewTicket onClose={() => setShowNew(false)} onCreated={handleNewCreated} />}
    </div>
    </div>
  )
}

// Owner only: pick a person to see the app through their eyes (read-only)
function ViewAsPicker({ onPick }) {
  const { user } = useAuth()
  const [people, setPeople] = useState([])
  useEffect(() => { api.users.list().then(setPeople).catch(() => {}) }, [])
  return (
    <div className="px-5 py-2 border-t border-slate-800">
      <label className="block text-[10px] uppercase tracking-wide text-slate-500 mb-1" htmlFor="view-as"><Bi name="eye" /> View as (read-only)</label>
      <select id="view-as" aria-label="View as" className="w-full text-xs bg-slate-800 text-slate-200 rounded px-2 py-1" value="" onChange={e => e.target.value && onPick(e.target.value)}>
        <option value="">Choose a person…</option>
        {people.filter(p => p.id !== user.id).map(p => <option key={p.id} value={p.id}>{p.name} · {p.role}</option>)}
      </select>
    </div>
  )
}

// Keyed by who is signed in: signing out and back in as someone else starts from a clean Dashboard,
// instead of inheriting the previous person's page, open ticket and dialogs.
function Root() {
  const { user } = useAuth()
  return <Shell key={user?.id ?? 'anonymous'} />
}

export default function App() {
  return (
    <AuthProvider>
      <Root />
    </AuthProvider>
  )
}
