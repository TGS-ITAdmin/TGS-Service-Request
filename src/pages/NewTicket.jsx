import { useState } from 'react'
import { api } from '../api.js'
import { Modal } from '../components/Modal.jsx'
import { Bi } from '../components/Icons.jsx'
import { useAuth, isStaff } from '../AuthContext.jsx'
import { PRIORITY_META } from '../lib/meta.js'
import { CLIENTS, SITES, CONCERNS, URGENCY_NOTE, DETAILS_NOTE, validateServiceRequest } from '../../shared/ticketForm.js'

export default function NewTicket({ onClose, onCreated }) {
  const { user } = useAuth()
  const staff = isStaff(user)
  const [first0, ...rest0] = (staff ? '' : user.name || '').split(' ')
  const [form, setForm] = useState({
    title: '', description: '', priority: '',
    client: '', site: '', category: '',
    firstName: first0 || '', lastName: rest0.join(' '),
    reqEmail: staff ? '' : user.email,
  })
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [files, setFiles] = useState([])
  // Add to the list (never replace it): the same picker can be used again and again, and pasted screenshots join it
  const addFiles = (list) => {
    const picked = Array.from(list || [])
    const big = picked.filter(f => f.size > 10 * 1024 * 1024)
    if (big.length) alert(`${big.map(f => f.name).join(', ')} exceed${big.length === 1 ? 's' : ''} the 10 MB limit and will be skipped.`)
    setFiles(cur => {
      const next = [...cur]
      for (const f of picked) if (f.size <= 10 * 1024 * 1024 && !next.some(g => g.name === f.name && g.size === f.size && g.lastModified === f.lastModified)) next.push(f)
      return next
    })
  }

  const set = (k, v) => setForm(f => ({ ...f, [k]: v }))

  const handleSubmit = async (e) => {
    e.preventDefault()
    setError('')
    if (!form.title.trim()) { setError('Request Title is required.'); return }
    if (!form.priority) { setError('Urgency is required.'); return }
    if (!form.firstName.trim() || !form.lastName.trim()) { setError('First Name and Last Name are required.'); return }
    if (!form.reqEmail.trim()) { setError('Email address is required.'); return }
    const formError = validateServiceRequest(form)
    if (formError) { setError(formError + '.'); return }
    setLoading(true)
    try {
      const { firstName, lastName, ...rest } = form
      const ticket = await api.tickets.create({
        ...rest,
        reqName: `${firstName.trim()} ${lastName.trim()}`,
      })
      const failed = []
      for (const f of files) {
        try { await api.tickets.uploadAttachment(ticket.id, f) }
        catch (e) { failed.push(`${f.name} (${e.message})`) }
      }
      if (failed.length) alert(`Ticket created, but ${failed.length} of ${files.length} file${files.length > 1 ? 's' : ''} could not be attached:\n${failed.join('\n')}\nOpen the ticket and add them as a comment.`)
      onCreated(ticket)
    } catch (e) {
      setError(e.message)
    } finally {
      setLoading(false)
    }
  }

  return (
    <Modal title="Service request" onClose={onClose} size="lg">
      <form onSubmit={handleSubmit} onPaste={e => { const fs = e.clipboardData?.files; if (fs?.length) { e.preventDefault(); addFiles(fs) } }} className="space-y-4">
        {error && <div className="bg-red-50 text-red-700 border border-red-200 rounded-lg px-4 py-2 text-sm">{error}</div>}

        <div>
          <label className="label">Request Title *</label>
          <input className="input" value={form.title} onChange={e => set('title', e.target.value)} placeholder="Enter your answer" />
        </div>

        <div>
          <label className="label">Urgency *</label>
          <p className="text-xs text-gray-500 mb-1">{URGENCY_NOTE}</p>
          <select className="input" value={form.priority} onChange={e => set('priority', e.target.value)}>
            <option value="">Choose one</option>
            {['low', 'medium', 'high', 'urgent'].map(p => <option key={p} value={p}>{PRIORITY_META[p].desc}</option>)}
          </select>
        </div>

        <div className="grid grid-cols-2 gap-4">
          <div>
            <label className="label">First Name *</label>
            <input className="input" value={form.firstName} onChange={e => set('firstName', e.target.value)} placeholder="Enter your name" />
          </div>
          <div>
            <label className="label">Last Name *</label>
            <input className="input" value={form.lastName} onChange={e => set('lastName', e.target.value)} placeholder="Enter your answer" />
          </div>
        </div>

        <div>
          <label className="label">Email address (Responses will be sent to this email address) *</label>
          <input className="input" type="email" value={form.reqEmail} onChange={e => set('reqEmail', e.target.value)} placeholder="Enter your email address" />
        </div>

        <div className="grid grid-cols-2 gap-4">
          <div>
            <label className="label">Client *</label>
            <select className="input" value={form.client} onChange={e => set('client', e.target.value)}>
              <option value="">Choose one</option>
              {CLIENTS.map(c => <option key={c} value={c}>{c}</option>)}
            </select>
          </div>
          <div>
            <label className="label">Site *</label>
            <select className="input" value={form.site} onChange={e => set('site', e.target.value)}>
              <option value="">Choose one</option>
              {SITES.map(c => <option key={c} value={c}>{c}</option>)}
            </select>
          </div>
        </div>

        <div>
          <label className="label">Concern *</label>
          <select className="input" value={form.category} onChange={e => set('category', e.target.value)}>
            <option value="">Choose one</option>
            {CONCERNS.map(c => <option key={c.name} value={c.name}>{c.name}</option>)}
          </select>
          <p className="text-xs text-gray-400 mt-1">Your request is routed to the right team automatically based on the concern.</p>
        </div>

        <div>
          <label className="label">Details of Request *</label>
          <p className="text-xs text-gray-500 mb-1">{DETAILS_NOTE}</p>
          <textarea className="input resize-none h-28" value={form.description} onChange={e => set('description', e.target.value)} placeholder="Enter your answer" />
        </div>

        <div>
          <label className="label">Screenshots or Files to support request</label>
          <input type="file" multiple data-testid="new-ticket-files"
            className="block w-full text-sm text-gray-600 file:mr-3 file:rounded-md file:border-0 file:bg-gray-100 file:px-3 file:py-1.5 file:text-sm file:font-medium hover:file:bg-gray-200"
            onChange={e => { addFiles(e.target.files); e.target.value = '' }} />
          <p className="text-xs text-gray-400 mt-1">You can pick files more than once, or paste screenshots (Ctrl+V). Up to 10 MB each.</p>
          {files.length > 0 && (
            <ul className="mt-2 space-y-1" data-testid="new-ticket-file-list">
              {files.map((f, i) => (
                <li key={`${f.name}-${f.size}-${f.lastModified}-${i}`} className="flex items-center gap-2 text-sm bg-gray-50 border border-gray-200 rounded-md px-2.5 py-1">
                  <Bi name="paperclip" className="text-gray-400" />
                  <span className="truncate flex-1">{f.name}</span>
                  <span className="text-xs text-gray-400">{f.size < 1024 * 1024 ? `${Math.max(1, Math.round(f.size / 1024))} KB` : `${(f.size / 1048576).toFixed(1)} MB`}</span>
                  <button type="button" aria-label={`Remove ${f.name}`} className="text-gray-400 hover:text-red-500" onClick={() => setFiles(cur => cur.filter((_, j) => j !== i))}><Bi name="x-lg" size={12} /></button>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="flex justify-end gap-3 pt-2">
          <button type="button" className="btn-secondary" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn-primary" disabled={loading}>
            {loading ? 'Creating…' : 'Submit'}
          </button>
        </div>
      </form>
    </Modal>
  )
}
