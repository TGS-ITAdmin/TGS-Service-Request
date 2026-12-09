import { useState, useEffect, useCallback } from 'react'
import { api } from '../api.js'
import { notifyError } from '../lib/errors.js'

const when = (iso) => new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' })

// Deleted tickets and tasks. Nothing is lost: Restore puts the item back where it was.
export default function Archive({ onRestored }) {
  const [data, setData] = useState(null)
  const [tab, setTab] = useState('tickets')
  const [busy, setBusy] = useState(null)

  const load = useCallback(() => api.archive.list().then(setData).catch(e => { notifyError(e); setData(d => d ?? { tickets: [], tasks: [] }) }), [])
  useEffect(() => { load() }, [load])

  const restore = async (kind, item) => {
    setBusy(item.id)
    try {
      await (kind === 'ticket' ? api.tickets.restore(item.id) : api.tasks.restore(item.id))
      await load(); onRestored?.()
    } catch (e) { notifyError(e) } finally { setBusy(null) }
  }

  if (!data) return <div className="p-8 text-gray-400">Loading…</div>
  const list = tab === 'tickets' ? data.tickets : data.tasks

  return (
    <div className="h-full overflow-y-auto p-8" data-testid="archive">
      <h1 className="text-2xl font-bold text-gray-900">Archive</h1>
      <p className="text-sm text-gray-500 mt-1">Deleted tickets and tasks are kept here. Restore one to put it back where it was.</p>

      <div className="flex gap-1 mt-5 border-b border-gray-200">
        {[['tickets', 'Tickets', data.tickets.length], ['tasks', 'Tasks', data.tasks.length]].map(([id, label, n]) => (
          <button key={id} onClick={() => setTab(id)}
            className={`px-4 py-2 text-sm font-medium -mb-px border-b-2 ${tab === id ? 'border-blue-600 text-blue-600' : 'border-transparent text-gray-500 hover:text-gray-800'}`}>
            {label} <span className="text-xs text-gray-400">{n}</span>
          </button>
        ))}
      </div>

      {list.length === 0 ? (
        <div className="text-center text-gray-400 py-16 text-sm">Nothing in the archive.</div>
      ) : (
        <div className="card mt-4 divide-y divide-gray-100">
          {list.map(item => (
            <div key={item.id} className="flex items-center gap-4 px-5 py-3" data-testid="archive-row">
              <div className="min-w-0 flex-1">
                <div className="font-medium text-gray-900 truncate">
                  {tab === 'tickets' && <span className="font-mono text-xs text-gray-400 mr-2">#{item.num}</span>}{item.title}
                </div>
                <div className="text-xs text-gray-500 mt-0.5">
                  Deleted {when(item.deleted_at)}{item.deleted_by_name ? ` by ${item.deleted_by_name}` : ''}
                  {tab === 'tickets' && item.req_name ? ` · Requestor: ${item.req_name}` : ''}
                  {tab === 'tasks' && item.completed ? ' · Completed' : ''}
                </div>
              </div>
              <button className="btn-secondary" disabled={busy === item.id} onClick={() => restore(tab === 'tickets' ? 'ticket' : 'task', item)}>
                {busy === item.id ? 'Restoring…' : 'Restore'}
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
