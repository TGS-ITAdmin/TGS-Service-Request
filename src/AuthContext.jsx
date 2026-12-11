import { createContext, useContext, useReducer, useEffect, useCallback, useRef, useState } from 'react'
import { api, authToken, viewAs, setUnauthorizedHandler } from './api.js'
import { sessionReducer, initialSession } from './lib/session.js'
import { ROLES, ROLE_RANK, STAFF_ROLES, ADMIN_ROLES, isStaffRole, isAdminRole, canManageRole, assignableRoles, IT_DEPT, PERMS, PERM_LABEL, isIT, canManageAccounts, hasPerm, canSetPerms, canDeleteTicket } from '../shared/roles.js'

// Roles are defined once in shared/roles.js (the server enforces the same rules). Re-exported for the pages.
export { ROLES, ROLE_RANK, STAFF_ROLES, ADMIN_ROLES, canManageRole, assignableRoles, IT_DEPT, PERMS, PERM_LABEL, isIT, canManageAccounts, hasPerm, canSetPerms, canDeleteTicket }

const AuthContext = createContext(null)

// Sign-in session: checking → anonymous | authenticated | unreachable. See shared/session.js for every legal move.
export function AuthProvider({ children }) {
  const [state, dispatch] = useReducer(sessionReducer, undefined, initialSession)
  const [viewInfo, setViewInfo] = useState({ viewing: null, can: false })
  const statusRef = useRef(state.status)
  statusRef.current = state.status

  const boot = useCallback(() => {
    if (!authToken.get()) { dispatch({ type: 'boot_no_session' }); return }
    api.auth.me()
      .then(({ user, view_as, can_view_as }) => { setViewInfo({ viewing: view_as, can: !!can_view_as }); dispatch({ type: 'boot_ok', user }) })
      .catch((e) => {
        if (viewAs.get() && e.status === 400) { viewAs.set(null); window.location.reload(); return }
        if (e.status === 401) { authToken.set(null); dispatch({ type: 'boot_rejected' }) }
        else dispatch({ type: 'boot_unreachable' })      // network blip / server restarting: keep the token, offer Retry
      })
  }, [])
  useEffect(() => { boot() }, [boot])

  // Learn whether this session may use "View as" (also right after signing in)
  useEffect(() => {
    if (state.status !== 'authenticated') return
    api.auth.me().then(({ view_as, can_view_as }) => setViewInfo({ viewing: view_as, can: !!can_view_as })).catch(() => {})
  }, [state.status, state.user?.id])

  // Any API call the server rejects with 401 (while we hold a token) ends the session cleanly.
  useEffect(() => {
    setUnauthorizedHandler(() => {
      if (statusRef.current === 'authenticated') { authToken.set(null); dispatch({ type: 'expired' }) }
    })
    return () => setUnauthorizedHandler(null)
  }, [])

  const setSession = useCallback((token, user) => {
    authToken.set(token)
    dispatch({ type: 'session_set', user })
  }, [])

  const login = useCallback(async (email, password) => {
    const { token, user } = await api.auth.login({ email, password })
    setSession(token, user)
  }, [setSession])

  const logout = useCallback(() => {
    authToken.set(null); viewAs.set(null)
    dispatch({ type: 'logout' })
  }, [])

  // Owner only: see the app as another person (read-only). A reload gives a clean start for the new point of view.
  const startViewAs = useCallback((id) => { viewAs.set(id); window.location.reload() }, [])
  const stopViewAs = useCallback(() => { viewAs.set(null); window.location.reload() }, [])

  const retry = useCallback(() => { dispatch({ type: 'retry' }); boot() }, [boot])

  return (
    <AuthContext.Provider value={{
      user: state.user, status: state.status, notice: state.notice,
      checking: state.status === 'checking', unreachable: state.status === 'unreachable',
      login, logout, setSession, retry, viewing: viewInfo.viewing, canViewAs: viewInfo.can, startViewAs, stopViewAs,
    }}>
      {children}
    </AuthContext.Provider>
  )
}

export function useAuth() {
  const ctx = useContext(AuthContext)
  if (!ctx) throw new Error('useAuth must be used within AuthProvider')
  return ctx
}

export const isStaff = (user) => !!user && isStaffRole(user.role)
export const canEditTicket = isStaff                       // every staff role can work any ticket
export const isAdmin = (user) => !!user && isAdminRole(user.role)   // Admin-level role (Owner or Admin); what they may manage is canManageAccounts / hasPerm
export const isOwner = (user) => !!user && user.role === 'owner'
