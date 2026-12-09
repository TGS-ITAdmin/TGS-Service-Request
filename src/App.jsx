import { useState, useEffect, useCallback } from 'react'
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

function Shell() {
  const { user, checking, unreachable, retry, logout } = useAuth()
  const [page, setPage] = useState('dashboard')
  const [selectedTicket, setSelectedTicket] = useState(null)
  const [selectedProject, setSelectedProject] = useState(null)
  const [showNew, setShowNew] = useState(false)
  const [refreshKey, setRefreshKey] = useState(0)
  const [showPassword, setShowPassword] = useState(false)

  const refresh = () => setRefreshKey(k => k + 1)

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
          <div className="text-4xl mb-2">📡</div>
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
    { id: 'dashboard', label: 'Dashboard', icon: '▦' },
    { id: 'tickets', label: 'Tickets', icon: '🎫' },
    ...(isStaff(user) ? [{ id: 'mytasks', label: 'My tasks', icon: '✅' }, { id: 'projects', label: 'Projects', icon: '📋' }, { id: 'archive', label: 'Archive', icon: '🗄️' }, { id: 'people', label: 'People', icon: '👥' }] : []),
  ]

  return (
    <div className="flex h-screen bg-gray-50 overflow-hidden">
      {/* Sidebar */}
      <nav className="w-56 bg-slate-900 flex flex-col flex-shrink-0">
        <div className="px-5 py-5 border-b border-slate-800">
          <div className="flex items-center gap-2">
            <span className="text-2xl">🎫</span>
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
              <span>{n.icon}</span>
              {n.label}
            </button>
          ))}

          {staff && projects && (() => {
            const live = projects.filter(p => !p.archived)
            const groups = [['Starred', live.filter(p => p.is_favorite), '★'], ['My projects', live.filter(p => p.my_role), null]]
            return groups.filter(([, list]) => list.length).map(([title, list, mark]) => (
              <div key={title} className="pt-4" data-testid={`sidebar-${title}`}>
                <div className="px-3 pb-1 text-[11px] font-semibold uppercase tracking-wide text-slate-500">{title}</div>
                {list.map(p => (
                  <button key={p.id} onClick={() => openProject(p.id)} title={p.name} aria-label={`${title}: ${p.name}`}
                    className={`w-full flex items-center gap-2.5 px-3 py-1.5 rounded-lg text-sm transition-all ${page === 'projects' && selectedProject === p.id ? 'bg-slate-700 text-white' : 'text-slate-400 hover:text-white hover:bg-slate-800'}`}>
                    <span className="w-2.5 h-2.5 rounded-sm flex-shrink-0" style={{ background: p.color }} />
                    <span className="truncate flex-1 text-left">{p.name}</span>
                    {mark && <span className="text-amber-400 text-xs">{mark}</span>}
                  </button>
                ))}
              </div>
            ))
          })()}
        </div>

        <div className="px-3 py-4 border-t border-slate-800">
          <button
            onClick={() => setShowNew(true)}
            className="w-full btn bg-blue-600 text-white hover:bg-blue-500 justify-center"
          >
            ＋ New Ticket
          </button>
        </div>

        <div className="px-5 py-3 border-t border-slate-800">
          <div className="flex items-center gap-2">
            <Avatar name={user.name} color={user.color} />
            <div className="min-w-0">
              <div className="text-white text-xs font-medium truncate">{user.name}</div>
              <div className="text-slate-500 text-xs truncate">{user.email}</div>
            </div>
            <button onClick={() => setShowPassword(true)} className="ml-auto text-slate-500 hover:text-white text-xs" title="Change password">🔑</button>
            <button onClick={logout} className="text-slate-500 hover:text-white text-xs" title="Sign out">⎋</button>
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
