// Who gets an email when something happens on a ticket or task.
// Tickets: the Requestor, the assignee and every collaborator. Tasks: the assignee and every collaborator.
// The person who made the change is never emailed about it.
import pool from './db.js'
import { sendMail, notificationEmail, taskNotificationEmail } from './email.js'

const staffByIds = async (ids) => ids.length
  ? (await pool.query('SELECT id,name,email FROM users WHERE id = ANY($1::text[])', [ids])).rows : []

// → [{ to, kind: 'requestor' | 'assignee' | 'collaborator', id? }] with no duplicates and no actor
export async function ticketAudience(t, { actorId, requestor = true, assignee = t.assignee, extraIds = [] } = {}) {
  const out = new Map()
  const add = (to, kind, id) => { if (to && !out.has(to.toLowerCase())) out.set(to.toLowerCase(), { to, kind, id }) }
  const people = await staffByIds([assignee, ...(t.collaborators || []), ...extraIds].filter(Boolean))
  const byId = new Map(people.map(p => [p.id, p]))
  if (requestor && t.req_email && t.requestor_id !== actorId) add(t.req_email, 'requestor', t.requestor_id)
  if (assignee && assignee !== actorId) add(byId.get(assignee)?.email, 'assignee', assignee)
  for (const id of t.collaborators || []) if (id !== actorId) add(byId.get(id)?.email, 'collaborator', id)
  for (const id of extraIds) if (id !== actorId) add(byId.get(id)?.email, 'other', id)
  return [...out.values()]
}

// Send the same message to everyone in the audience; `only` limits it to some kinds, `skip` leaves some addresses out
export async function notifyTicket(t, { subject, body, heading, actorId, requestor = true, assignee, extraIds, only, skip = [] }) {
  const aud = await ticketAudience(t, { actorId, requestor, assignee, extraIds })
  const sent = []
  for (const a of aud) {
    if (only && !only.includes(a.kind)) continue
    if (skip.map(s => s.toLowerCase()).includes(a.to.toLowerCase())) continue
    sendMail({ to: a.to, subject, html: notificationEmail(t.title, body, t.num, heading) }).catch(() => {})
    sent.push(a.to)
  }
  return sent
}

export async function taskAudience(task, { actorId, extraIds = [] } = {}) {
  const ids = [...new Set([task.assignee, ...(task.collaborators || []), ...extraIds].filter(Boolean))].filter(id => id !== actorId)
  return (await staffByIds(ids)).filter(p => p.email)
}

export async function notifyTask(task, { subject, body, heading, projectName, actorId, extraIds, skipIds = [] }) {
  for (const p of await taskAudience(task, { actorId, extraIds })) {
    if (skipIds.includes(p.id)) continue
    sendMail({ to: p.email, subject, html: taskNotificationEmail(task.title, body, projectName, heading) }).catch(() => {})
  }
}

export const changeSummary = (audits) => audits.map(a => `${a.field}: ${a.from ?? 'None'} → ${a.to ?? 'None'}`).join('\n')
