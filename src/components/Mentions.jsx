import { useState, useRef } from 'react'
import { Bi } from './Icons.jsx'

// Shows "@Name" for each mentioned person highlighted inside a comment
export function withMentions(body, mentions = []) {
  const names = mentions.map(m => m.name).filter(Boolean).sort((a, b) => b.length - a.length)
  if (!names.length) return body
  const esc = names.map(n => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')
  return body.split(new RegExp(`(@(?:${esc}))`, 'g')).map((part, i) =>
    names.some(n => part === `@${n}`) ? <span key={i} className="rounded bg-blue-100 text-blue-700 px-1 font-medium">{part}</span> : part)
}

// Typing "@" in a comment box opens a list of `people` ([{id,name,role}]). Picking one inserts "@Name".
// Use: const m = useMentionInput(people); <textarea ref={m.ref} value={m.text} onChange={m.onChange} onKeyDown={m.onKeyDown(onSubmit)} onBlur={m.onBlur} />
//      {m.list}  ...  m.ids() gives the people still named in the text; m.reset() clears the box.
export function useMentionInput(people) {
  const [text, setText] = useState('')
  const [picked, setPicked] = useState([])
  const [query, setQuery] = useState(null)
  const [idx, setIdx] = useState(0)
  const ref = useRef(null)
  const matches = query === null ? [] : people.filter(p => p.name.toLowerCase().includes(query.toLowerCase())).slice(0, 6)

  const onChange = (e) => {
    const v = e.target.value
    setText(v)
    const m = people.length && /(^|\s)@(\S{0,30})$/.exec(v.slice(0, e.target.selectionStart))
    setQuery(m ? m[2] : null); setIdx(0)
  }
  const pick = (p) => {
    const el = ref.current
    const caret = el?.selectionStart ?? text.length
    const before = text.slice(0, caret).replace(/@\S{0,30}$/, `@${p.name} `)
    setText(before + text.slice(caret)); setQuery(null)
    setPicked(cur => cur.some(x => x.id === p.id) ? cur : [...cur, { id: p.id, name: p.name }])
    requestAnimationFrame(() => { el?.focus(); el?.setSelectionRange(before.length, before.length) })
  }
  const onKeyDown = (submit) => (e) => {
    if (query !== null && matches.length) {
      if (e.key === 'ArrowDown') { e.preventDefault(); setIdx(i => (i + 1) % matches.length); return }
      if (e.key === 'ArrowUp') { e.preventDefault(); setIdx(i => (i + matches.length - 1) % matches.length); return }
      if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); pick(matches[idx]); return }
      if (e.key === 'Escape') { e.preventDefault(); setQuery(null); return }
    }
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) submit()
  }
  const list = query !== null && matches.length > 0 && (
    <ul className="absolute left-5 right-5 bottom-full mb-1 rounded-lg border border-gray-200 bg-white shadow-lg py-1 z-20" role="listbox" data-testid="mention-list">
      {matches.map((p, i) => (
        <li key={p.id} role="option" aria-selected={i === idx} onMouseDown={e => { e.preventDefault(); pick(p) }}
          className={`px-3 py-1.5 text-sm cursor-pointer flex items-center justify-between ${i === idx ? 'bg-blue-50 text-blue-700' : 'text-gray-800'}`}>
          <span>{p.name}</span><span className="text-xs text-gray-400 capitalize">{p.role}</span>
        </li>
      ))}
    </ul>
  )
  return {
    ref, text, setText, onChange, onKeyDown, list,
    onBlur: () => setTimeout(() => setQuery(null), 150),
    ids: () => picked.filter(p => text.includes(`@${p.name}`)).map(p => p.id),   // only people still named in the text
    reset: () => { setText(''); setPicked([]); setQuery(null) },
  }
}

// Wraps a comment bubble: the author gets Edit / Delete links under it, and Edit swaps the bubble for a small editor.
export function OwnComment({ mine, body, editedAt, onSave, onDelete, children }) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  if (editing) {
    const save = async () => { setBusy(true); try { await onSave(draft); setEditing(false) } finally { setBusy(false) } }
    return (
      <div className="mt-1">
        <textarea aria-label="Edit comment" autoFocus rows={3} value={draft} onChange={e => setDraft(e.target.value)} className="w-full text-sm border border-gray-300 rounded-lg px-3 py-2 focus:outline-none focus:ring-2 focus:ring-blue-500" />
        <div className="mt-1 flex gap-2">
          <button type="button" disabled={busy} onClick={save} className="text-xs bg-blue-600 text-white rounded px-2.5 py-1 hover:bg-blue-700 disabled:opacity-50">Save</button>
          <button type="button" onClick={() => setEditing(false)} className="text-xs text-gray-600 hover:text-gray-900 px-2 py-1">Cancel</button>
        </div>
      </div>
    )
  }
  return (
    <>
      {children}
      {(mine || editedAt) && (
        <div className="mt-0.5 flex items-center gap-2 text-[11px] text-gray-400">
          {editedAt && <span>edited</span>}
          {mine && <button type="button" className="hover:text-blue-600" onClick={() => { setDraft(body || ''); setEditing(true) }}>Edit</button>}
          {mine && <button type="button" className="hover:text-red-600" onClick={() => { if (confirm('Delete this comment? This cannot be undone.')) onDelete() }}>Delete</button>}
        </div>
      )}
    </>
  )
}

// Collaborator chips plus an "Add collaborator" picker (staff only), shown right below the Assignee
export function CollaboratorsField({ collaborators, staff, onAdd, onRemove, canRemove }) {
  const have = new Set(collaborators.map(c => c.id))
  const options = staff.filter(u => !have.has(u.id))
  return (
    <div className="space-y-1">
      {collaborators.length > 0 && (
        <div className="px-2 flex flex-wrap gap-1.5">
          {collaborators.map(c => (
            <span key={c.id} className="inline-flex items-center gap-1 text-xs bg-blue-50 text-blue-700 rounded-full pl-2 pr-1 py-0.5">
              {c.name}
              {canRemove(c) && <button type="button" aria-label={`Remove ${c.name}`} title="Remove collaborator" className="w-4 h-4 rounded-full hover:bg-blue-100 leading-none" onClick={() => onRemove(c)}><Bi name="x" size={12} /></button>}
            </span>
          ))}
        </div>
      )}
      <select aria-label="Add collaborator" className="w-full text-sm border border-transparent hover:border-gray-300 rounded px-2 py-1 bg-transparent text-gray-500" value="" onChange={e => e.target.value && onAdd(e.target.value)}>
        <option value="">Add collaborator…</option>
        {options.map(u => <option key={u.id} value={u.id}>{u.name}</option>)}
      </select>
    </div>
  )
}
