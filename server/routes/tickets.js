import { Router } from 'express'
import express from 'express'
import { randomUUID } from 'crypto'
import pool, { nextTicketNum } from '../db.js'
import { requireAuth, requireStaff, STAFF_ROLES } from '../auth.js'
import { hasPerm, inTicketScope, canDeleteTicket } from '../../shared/roles.js'
import { validateServiceRequest, concernDept } from '../../shared/ticketForm.js'
import { notifyTicket, changeSummary } from '../notify.js'
import { sendMail, notificationEmail } from '../email.js'
import { dueDateFor, PRIORITIES } from '../sla.js'
import { ticketStatus, ticketActor, isDone, STATUS_IDS, INITIAL_STATUS } from '../../shared/ticketStatus.js'

const r = Router()
r.use(requireAuth)

const now = () => new Date().toISOString()
// Every new ticket gets these subtasks (mirrors the "acknowledge the requestor" step in the Asana workflow)
const DEFAULT_SUBTASKS = ['Send acknowledgement response to requestor']
const MAX_FILE_BYTES = 10 * 1024 * 1024
const isStaff = u => STAFF_ROLES.includes(u.role)

async function autoAssign(deptId, category) {
  if (!deptId) return null
  const { rows } = await pool.query('SELECT category, user_id FROM routing WHERE dept_id = $1', [deptId])
  const map = Object.fromEntries(rows.map(x => [x.category, x.user_id]))
  if (category && map[category] !== undefined) return map[category]
  return map._default ?? null
}

async function addAudit(ticketId, { actor, action, field, from, to }, db = pool) {
  await db.query(
    'INSERT INTO audit (id,ticket_id,actor,action,field,"from","to",ts) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
    [randomUUID(), ticketId, actor, action, field, from, to, now()]
  )
}

// Writes a ticket update and its audit rows in ONE transaction, so the activity log can never claim a change
// that did not happen (or miss one that did).
async function applyTicketChange(ticketId, updates, audits = []) {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const keys = Object.keys(updates)
    if (keys.length) {
      const setSql = keys.map((k, i) => `${k} = $${i + 1}`).join(', ')
      await client.query(`UPDATE tickets SET ${setSql} WHERE id = $${keys.length + 1}`, [...keys.map(k => updates[k]), ticketId])
    }
    for (const a of audits) await addAudit(ticketId, a, client)
    await client.query('COMMIT')
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {})
    throw e
  } finally { client.release() }
}

// Applies the machine's resolved_at effects (see the effect list in shared/ticketStatus.js)
function resolvedAtChange(effects, ticket) {
  if (effects.includes('stamp_resolved_at')) return { resolved_at: now() }
  if (effects.includes('stamp_resolved_at_if_missing')) return ticket.resolved_at ? {} : { resolved_at: now() }
  if (effects.includes('clear_resolved_at')) return { resolved_at: null }
  return {}
}

const invalidTransition = (error, from, to, allowed) => ({ error, code: 'invalid_transition', from, to: to ?? null, allowed })

// Staff see tickets within their scope (Admins outside IT: their department + tickets assigned to them); requestors their own.
function ticketVisible(user, t) {
  return isStaff(user) ? inTicketScope(user, t) : t.requestor_id === user.id
}

// Loads a ticket for a staff-only route and sends the 404/403 itself.
async function loadStaffTicket(req, res) {
  const { rows: [t] } = await pool.query('SELECT * FROM tickets WHERE id = $1 AND deleted_at IS NULL', [req.params.id])
  if (!t) { res.status(404).json({ error: 'Not found' }); return null }
  if (!ticketVisible(req.user, t)) { res.status(403).json({ error: 'Forbidden' }); return null }
  return t
}

// GET /api/tickets — staff see all; requestors see their own. Includes counts for list badges.
r.get('/', async (req, res) => {
  const staff = isStaff(req.user)
  const { rows } = await pool.query(
    `SELECT t.*,
       (SELECT COUNT(*)::int FROM subtasks s WHERE s.ticket_id = t.id) subtask_total,
       (SELECT COUNT(*)::int FROM subtasks s WHERE s.ticket_id = t.id AND s.done) subtask_done,
       (SELECT COUNT(*)::int FROM messages m WHERE m.ticket_id = t.id AND ($1::boolean OR NOT m.internal)) comment_count,
       (SELECT COUNT(*)::int FROM attachments a WHERE a.ticket_id = t.id) attachment_count
     FROM tickets t
     WHERE t.deleted_at IS NULL ${staff ? '' : 'AND t.requestor_id = $2'}
     ORDER BY t.created_at DESC`,
    staff ? [staff] : [staff, req.user.id]
  )
  const { rows: ratingRows } = await pool.query('SELECT ticket_id FROM ratings')
  const rated = new Set(ratingRows.map(x => x.ticket_id))
  res.json(rows.filter(t => ticketVisible(req.user, t)).map(t => staff
    ? { ...t, rated: rated.has(t.id) }
    : { ...t, subtask_total: 0, subtask_done: 0, rated: rated.has(t.id) }))
})

// GET /api/tickets/:id — full detail with messages + audit + rating
// GET /api/tickets/by-num/:num — the id of ticket #num, so a link in an email (…/?ticket=1051) can open it
r.get('/by-num/:num', async (req, res) => {
  const { rows: [t] } = await pool.query('SELECT * FROM tickets WHERE num = $1 AND deleted_at IS NULL', [Number(req.params.num) || 0])
  if (!t) return res.status(404).json({ error: 'Not found' })
  if (!ticketVisible(req.user, t)) return res.status(403).json({ error: 'Forbidden' })
  res.json({ id: t.id })
})

r.get('/:id', async (req, res) => {
  const { rows: [t] } = await pool.query('SELECT * FROM tickets WHERE id = $1 AND deleted_at IS NULL', [req.params.id])
  if (!t) return res.status(404).json({ error: 'Not found' })
  if (!ticketVisible(req.user, t)) return res.status(403).json({ error: 'Forbidden' })
  const msgQ = isStaff(req.user)
    ? 'SELECT * FROM messages WHERE ticket_id = $1 ORDER BY created_at'
    : 'SELECT * FROM messages WHERE ticket_id = $1 AND internal = false ORDER BY created_at'
  const { rows: messages } = await pool.query(msgQ, [t.id])
  const { rows: audit } = await pool.query('SELECT * FROM audit WHERE ticket_id = $1 ORDER BY ts', [t.id])
  const { rows: [rating] } = await pool.query('SELECT * FROM ratings WHERE ticket_id = $1', [t.id])
  // internal workflow steps are staff-only
  const { rows: subtasks } = isStaff(req.user)
    ? await pool.query('SELECT * FROM subtasks WHERE ticket_id = $1 ORDER BY created_at', [t.id])
    : { rows: [] }
  const { rows: attachments } = await pool.query(
    `SELECT id,ticket_id,filename,mime,size,uploaded_by,uploaded_by_name,created_at,message_id FROM attachments a WHERE ticket_id = $1
        ${isStaff(req.user) ? '' : 'AND (message_id IS NULL OR message_id NOT IN (SELECT id FROM messages WHERE internal))'} ORDER BY created_at`, [t.id])
  // ratings are visible to the requestor who left it, and to Owner / IT / Admins granted "Customer ratings"
  const showRating = hasPerm(req.user, 'ratings') || (rating && rating.requestor_id === req.user.id)
  const collaborators = isStaff(req.user) ? (await pool.query('SELECT id,name,role FROM users WHERE id = ANY($1::text[]) ORDER BY name', [t.collaborators || []])).rows : []
  res.json({ ticket: { ...t, collaborators: isStaff(req.user) ? t.collaborators : [] }, collaborators, messages, audit, subtasks, attachments, rating: showRating ? (rating || null) : (rating ? { exists: true } : null) })
})

// DELETE /api/tickets/:id — moves the ticket to the Archive (nothing is lost; it can be restored)
r.delete('/:id', async (req, res) => {
  const t = await loadStaffTicket(req, res); if (!t) return
  if (!canDeleteTicket(req.user, t)) return res.status(403).json({ error: 'Only the Owner or an Admin can delete tickets' })
  await pool.query('UPDATE tickets SET deleted_at = $1, deleted_by = $2 WHERE id = $3', [now(), req.user.id, t.id])
  res.json({ ok: true })
})

// POST /api/tickets/:id/restore — brings an archived ticket back
r.post('/:id/restore', async (req, res) => {
  if (!isStaff(req.user)) return res.status(403).json({ error: 'Forbidden' })
  const { rows: [t] } = await pool.query('SELECT * FROM tickets WHERE id = $1 AND deleted_at IS NOT NULL', [req.params.id])
  if (!t) return res.status(404).json({ error: 'Not found in the Archive' })
  if (!ticketVisible(req.user, t) || !canDeleteTicket(req.user, t)) return res.status(403).json({ error: 'Forbidden' })
  await pool.query('UPDATE tickets SET deleted_at = NULL, deleted_by = NULL, updated_at = $1 WHERE id = $2', [now(), t.id])
  res.json({ ok: true })
})

// POST /api/tickets — any authenticated user creates; requestor fields auto-filled
r.post('/', async (req, res) => {
  const { title, description, priority, category, reqName, reqEmail, client, site } = req.body || {}
  const formError = validateServiceRequest(req.body)
  if (formError) return res.status(400).json({ error: formError })
  const dept = concernDept(category)   // the Concern decides the department
  if (!PRIORITIES.includes(priority)) return res.status(400).json({ error: 'Urgency is required' })
  const requestorSelf = !isStaff(req.user)
  const rName = requestorSelf ? req.user.name : (reqName?.trim() || req.user.name)
  const rEmail = requestorSelf ? req.user.email : (reqEmail?.trim() || req.user.email)
  const assignee = await autoAssign(dept, category)
  const t = {
    id: randomUUID(), num: await nextTicketNum(), title: title.trim(),
    description: description || '', status: INITIAL_STATUS, priority: priority || 'medium',
    dept, category, client, site, assignee,
    requestor_id: requestorSelf ? req.user.id : null,
    req_name: rName, req_email: rEmail,
    due_date: dueDateFor(priority),   // always automatic, from the urgency
    created_at: now(), updated_at: now(), resolved_at: null,
  }
  await pool.query(
    `INSERT INTO tickets (id,num,title,description,status,priority,dept,category,assignee,requestor_id,req_name,req_email,due_date,created_at,updated_at,resolved_at,client,site)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)`,
    [t.id, t.num, t.title, t.description, t.status, t.priority, t.dept, t.category, t.assignee,
     t.requestor_id, t.req_name, t.req_email, t.due_date, t.created_at, t.updated_at, t.resolved_at, t.client, t.site]
  )
  await addAudit(t.id, { actor: req.user.name, action: 'created', field: null, from: null, to: `Ticket #${t.num} created` })
  for (const title of DEFAULT_SUBTASKS) {
    await pool.query('INSERT INTO subtasks (id,ticket_id,title,done,assignee,created_at) VALUES ($1,$2,$3,false,$4,$5)', [randomUUID(), t.id, title, assignee, now()])
  }
  if (assignee) {
    const { rows: [a] } = await pool.query('SELECT name,email FROM users WHERE id = $1', [assignee])
    await addAudit(t.id, { actor: 'System', action: 'auto-assigned', field: 'Assignee', from: 'Unassigned', to: `${a?.name || '?'} (auto-routed)` })
    if (a?.email) sendMail({ to: a.email, subject: `New ticket #${t.num} assigned to you: ${t.title}`, html: notificationEmail(t.title, t.description || '(no description)', t.num) })
  }
  // The Requestor gets a confirmation, and learns who is handling it
  if (t.req_email) {
    const who = assignee ? (await pool.query('SELECT name FROM users WHERE id = $1', [assignee])).rows[0]?.name : null
    sendMail({ to: t.req_email, subject: `We received your ticket #${t.num}: ${t.title}`, html: notificationEmail(t.title, t.description || '(no description)', t.num, who ? `Your request was received and assigned to ${who}.` : 'Your request was received. Someone will pick it up soon.') }).catch(() => {})
  }
  res.status(201).json(t)
})

// PATCH /api/tickets/:id — staff edit fields; a requestor may only reopen their own resolved ticket.
// Status changes go through the ticketStatus machine (shared/ticketStatus.js): it decides what is legal and which
// effects follow (resolved_at, emails). Everything is validated BEFORE anything is written.
r.patch('/:id', async (req, res) => {
  const { rows: [t] } = await pool.query('SELECT * FROM tickets WHERE id = $1 AND deleted_at IS NULL', [req.params.id])
  if (!t) return res.status(404).json({ error: 'Not found' })
  if (isStaff(req.user) && !ticketVisible(req.user, t)) return res.status(403).json({ error: 'Forbidden' })
  const patch = req.body || {}
  const actor = ticketActor(req.user, t)

  // ---- Requestor: reopen own resolved ticket, nothing else
  if (!isStaff(req.user)) {
    if (t.requestor_id !== req.user.id) return res.status(403).json({ error: 'Forbidden' })
    const move = ticketStatus.transition(t.status, patch.status, actor)
    if (!move.ok) return res.status(403).json(invalidTransition('You can only reopen a resolved ticket', t.status, patch.status, move.allowed))
    await applyTicketChange(t.id, { status: move.rule.to, ...resolvedAtChange(move.effects, t), updated_at: now() }, [
      { actor: req.user.name, action: 'changed', field: 'Status', from: 'Resolved', to: 'Open (reopened by requestor)' },
    ])
    if (move.effects.includes('notify_assignee_reopened')) {
      await notifyTicket(t, { subject: `Ticket #${t.num} was reopened by ${req.user.name}`, body: patch.reason || 'The requestor reopened this ticket.', actorId: req.user.id, requestor: false })
    }
    const { rows: [updated] } = await pool.query('SELECT * FROM tickets WHERE id = $1 AND deleted_at IS NULL', [t.id])
    return res.json(updated)
  }

  // ---- Staff: validate first
  let statusMove = null
  if (patch.status !== undefined) {
    const move = ticketStatus.transition(t.status, patch.status, actor)
    if (!move.ok && move.reason === 'unknown_state') return res.status(400).json({ error: 'Invalid status', code: 'invalid_status', allowed: STATUS_IDS })
    if (!move.ok && move.reason === 'not_allowed') return res.status(409).json(invalidTransition(`A ${t.status} ticket cannot be set to ${patch.status}`, t.status, patch.status, move.allowed))
    if (move.ok) statusMove = move            // same_state is a harmless no-op
  }
  if (patch.priority !== undefined && patch.priority !== t.priority) {
    if (!PRIORITIES.includes(patch.priority)) return res.status(400).json({ error: 'Invalid priority' })
    if (patch.due_date === undefined) patch.due_date = dueDateFor(patch.priority)   // new priority => new due date
  }

  const { rows: users } = await pool.query('SELECT id,name FROM users')
  const { rows: depts } = await pool.query('SELECT id,name FROM departments')
  const disp = (f, v) => {
    if (!v) return 'None'
    if (f === 'dept') return depts.find(d => d.id === v)?.name || v
    if (f === 'assignee') return users.find(u => u.id === v)?.name || v
    return String(v)
  }
  const LABELS = { status: 'Status', priority: 'Priority', dept: 'Department', assignee: 'Assignee', category: 'Category', due_date: 'Due Date', title: 'Subject' }
  const updates = {}
  const audits = []
  for (const f of Object.keys(LABELS)) {
    if (patch[f] !== undefined && patch[f] !== t[f]) {
      updates[f] = patch[f] || null
      audits.push({ actor: req.user.name, action: 'changed', field: LABELS[f], from: disp(f, t[f]), to: disp(f, patch[f]) })
    }
  }
  if (statusMove) Object.assign(updates, resolvedAtChange(statusMove.effects, t))

  if (Object.keys(updates).length) {
    updates.updated_at = now()
    await applyTicketChange(t.id, updates, audits)
    // Everyone following the ticket hears about changes: the Requestor, the assignee and the collaborators.
    const newAssignee = updates.assignee && updates.assignee !== t.assignee ? updates.assignee : null
    const after = { ...t, ...updates }
    const summary = changeSummary(audits)
    const resolved = !!statusMove?.effects.includes('notify_requestor_resolved')
    const sentTo = []
    if (newAssignee && newAssignee !== req.user.id) {
      const { rows: [a] } = await pool.query('SELECT email FROM users WHERE id = $1', [newAssignee])
      if (a?.email) { sendMail({ to: a.email, subject: `${req.user.name} assigned ticket #${t.num} to you: ${t.title}`, html: notificationEmail(t.title, t.description || '(no description)', t.num, `${req.user.name} assigned this ticket to you`) }).catch(() => {}); sentTo.push(a.email) }
    }
    if (resolved && t.req_email && t.requestor_id !== req.user.id) {
      sendMail({ to: t.req_email, subject: `Your ticket #${t.num} has been resolved`, html: notificationEmail(t.title, 'Your ticket was marked resolved. Log in to review it, reopen it if the issue persists, or rate the support.', t.num) }).catch(() => {})
      sentTo.push(t.req_email)
    }
    if (audits.length) {
      await notifyTicket(after, { subject: `Ticket #${t.num} updated by ${req.user.name}: ${t.title}`, body: summary, heading: `${req.user.name} made changes`, actorId: req.user.id, skip: sentTo })
    }
  }
  const { rows: [updated] } = await pool.query('SELECT * FROM tickets WHERE id = $1 AND deleted_at IS NULL', [t.id])
  res.json(updated)
})

const allStaff = async () => (await pool.query("SELECT id,name,email,role,dept,perms FROM users WHERE role IN ('owner','admin','manager')")).rows

// GET /api/tickets/:id/mentionable — every other Admin/Manager/Owner. Mentioning someone who cannot see the ticket makes them a collaborator.
r.get('/:id/mentionable', requireStaff, async (req, res) => {
  const t = await loadStaffTicket(req, res); if (!t) return
  res.json((await allStaff()).filter(u => u.id !== req.user.id).map(u => ({ id: u.id, name: u.name, role: u.role, dept: u.dept })))
})

// DELETE /api/tickets/:id/collaborators/:uid — the Owner or an Admin who owns the ticket's scope removes a collaborator; people can remove themselves
r.delete('/:id/collaborators/:uid', requireStaff, async (req, res) => {
  const t = await loadStaffTicket(req, res); if (!t) return
  if (req.params.uid !== req.user.id && !canDeleteTicket(req.user, t)) return res.status(403).json({ error: 'Only the Owner or an Admin of this ticket can remove collaborators' })
  await pool.query('UPDATE tickets SET collaborators = array_remove(collaborators, $1) WHERE id = $2', [req.params.uid, t.id])
  res.json({ ok: true })
})

// POST /api/tickets/:id/messages
r.post('/:id/messages', async (req, res) => {
  const { rows: [t] } = await pool.query('SELECT * FROM tickets WHERE id = $1 AND deleted_at IS NULL', [req.params.id])
  if (!t) return res.status(404).json({ error: 'Not found' })
  if (!ticketVisible(req.user, t)) return res.status(403).json({ error: 'Forbidden' })
  const { body, internal, hasFiles } = req.body || {}
  if (!body?.trim() && !hasFiles) return res.status(400).json({ error: 'Write a comment or attach a file' })   // files are uploaded right after, against this message
  const staff = isStaff(req.user)
  const everyone = await allStaff()
  // @mentions: staff only, and any other Admin/Manager/Owner. Someone who cannot see the ticket becomes a collaborator on it.
  const mentioned = !staff ? [] : [...new Set(Array.isArray(req.body.mentions) ? req.body.mentions : [])]
    .map(id => everyone.find(u => u.id === id && u.id !== req.user.id)).filter(Boolean)
  const mentions = mentioned.map(u => ({ id: u.id, name: u.name }))
  const newCollab = mentioned.filter(u => !inTicketScope(u, t)).map(u => u.id)
  if (newCollab.length) {
    await pool.query('UPDATE tickets SET collaborators = (SELECT ARRAY(SELECT DISTINCT unnest(collaborators || $1::text[]))) WHERE id = $2', [newCollab, t.id])
    t.collaborators = [...(t.collaborators || []), ...newCollab]
  }
  const people = everyone.filter(u => inTicketScope(u, t))
  const msg = {
    id: randomUUID(), ticket_id: t.id, sender_id: req.user.id, sender_name: req.user.name,
    sender_type: staff ? 'staff' : 'requestor', body: (body || '').trim(),
    internal: !!(staff && internal), created_at: now(), mentions,
  }
  await pool.query(
    'INSERT INTO messages (id,ticket_id,sender_id,sender_name,sender_type,body,internal,created_at,mentions) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)',
    [msg.id, msg.ticket_id, msg.sender_id, msg.sender_name, msg.sender_type, msg.body, msg.internal, msg.created_at, JSON.stringify(mentions)]
  )
  await pool.query('UPDATE tickets SET updated_at = $1 WHERE id = $2', [now(), t.id])

  // Who is emailed: the Requestor (staff comments only, never internal notes), anyone @mentioned, the assignee, and
  // staff who commented earlier on this ticket. A Requestor comment on an unassigned ticket goes to the department's Admins.
  const text = msg.body || 'Sent an attachment.'
  const subject = `New reply${staff ? '' : ` from ${req.user.name}`} on ticket #${t.num}: ${t.title}`
  if (staff && !msg.internal && t.req_email && t.requestor_id !== req.user.id) {
    sendMail({ to: t.req_email, subject: `New reply on ticket #${t.num}: ${t.title}`, html: notificationEmail(t.title, text, t.num) })
  }
  const { rows: prior } = await pool.query("SELECT DISTINCT sender_id FROM messages WHERE ticket_id = $1 AND sender_type = 'staff' AND id <> $2", [t.id, msg.id])
  const ids = new Set([...mentions.map(m => m.id), t.assignee, ...(t.collaborators || []), ...prior.map(p => p.sender_id)])
  if (!staff && !t.assignee) people.filter(u => u.role === 'admin' && u.dept && u.dept === t.dept).forEach(u => ids.add(u.id))
  ids.delete(req.user.id)
  for (const u of people.filter(u => ids.has(u.id) && u.email)) {
    const mentioned = mentions.some(m => m.id === u.id)
    sendMail(mentioned
      ? { to: u.email, subject: `${req.user.name} mentioned you on ticket #${t.num}: ${t.title}`, html: notificationEmail(t.title, text, t.num, `${req.user.name} mentioned you in ${msg.internal ? 'an internal note' : 'a comment'}`) }
      : { to: u.email, subject: msg.internal ? `New internal note from ${req.user.name} on ticket #${t.num}: ${t.title}` : subject, html: notificationEmail(t.title, text, t.num, msg.internal ? 'Internal note (not visible to the requestor)' : undefined) })
  }
  res.status(201).json(msg)
})

// POST /api/tickets/:id/collaborators — staff add a collaborator by hand (same effect as @mentioning them)
r.post('/:id/collaborators', requireStaff, async (req, res) => {
  const t = await loadStaffTicket(req, res); if (!t) return
  const u = (await allStaff()).find(x => x.id === req.body?.user_id)
  if (!u) return res.status(400).json({ error: 'Pick an Owner, Admin or Manager' })
  if (!(t.collaborators || []).includes(u.id)) {
    await pool.query('UPDATE tickets SET collaborators = array_append(collaborators, $1) WHERE id = $2', [u.id, t.id])
    await addAudit(t.id, { actor: req.user.name, action: 'changed', field: 'Collaborators', from: null, to: `added ${u.name}` })
    if (u.email && u.id !== req.user.id) sendMail({ to: u.email, subject: `${req.user.name} added you as a collaborator on ticket #${t.num}: ${t.title}`, html: notificationEmail(t.title, t.description || '(no description)', t.num, `${req.user.name} added you as a collaborator`) }).catch(() => {})
  }
  res.status(201).json({ ok: true })
})

// PATCH/DELETE /api/tickets/:id/messages/:mid — people correct or remove their own comments
async function ownMessage(req, res) {
  const { rows: [t] } = await pool.query('SELECT * FROM tickets WHERE id = $1 AND deleted_at IS NULL', [req.params.id])
  if (!t) { res.status(404).json({ error: 'Not found' }); return null }
  if (!ticketVisible(req.user, t)) { res.status(403).json({ error: 'Forbidden' }); return null }
  const { rows: [m] } = await pool.query('SELECT * FROM messages WHERE id = $1 AND ticket_id = $2', [req.params.mid, t.id])
  if (!m) { res.status(404).json({ error: 'Comment not found' }); return null }
  if (m.sender_id !== req.user.id) { res.status(403).json({ error: 'You can only change your own comments' }); return null }
  return { t, m }
}
r.patch('/:id/messages/:mid', async (req, res) => {
  const c = await ownMessage(req, res); if (!c) return
  const body = (req.body?.body || '').trim()
  const { rows: [files] } = await pool.query('SELECT COUNT(*)::int AS n FROM attachments WHERE message_id = $1', [c.m.id])
  if (!body && !files.n) return res.status(400).json({ error: 'A comment cannot be empty' })
  const mentions = (c.m.mentions || []).filter(x => body.includes(x.name))
  const { rows: [m] } = await pool.query('UPDATE messages SET body = $1, mentions = $2, edited_at = $3 WHERE id = $4 RETURNING *', [body, JSON.stringify(mentions), now(), c.m.id])
  // Followers are told about the correction (the Requestor only for public comments)
  notifyTicket(c.t, { subject: `Comment updated on ticket #${c.t.num}: ${c.t.title}`, body: body || 'Updated an attachment-only comment.', heading: `${req.user.name} edited a comment`, actorId: req.user.id, requestor: !c.m.internal && isStaff(req.user), extraIds: (c.m.mentions || []).map(x => x.id) }).catch(() => {})
  res.json(m)
})
r.delete('/:id/messages/:mid', async (req, res) => {
  const c = await ownMessage(req, res); if (!c) return
  await pool.query('DELETE FROM attachments WHERE message_id = $1', [c.m.id])
  await pool.query('DELETE FROM messages WHERE id = $1', [c.m.id])
  res.json({ ok: true })
})

// POST /api/tickets/:id/rating — requestor rates after resolution
r.post('/:id/rating', async (req, res) => {
  const { rows: [t] } = await pool.query('SELECT * FROM tickets WHERE id = $1 AND deleted_at IS NULL', [req.params.id])
  if (!t) return res.status(404).json({ error: 'Not found' })
  if (t.requestor_id !== req.user.id) return res.status(403).json({ error: 'Only the ticket creator can rate' })
  if (!isDone(t.status)) return res.status(400).json({ error: 'Ticket must be resolved before rating' })
  const stars = Number(req.body?.stars)
  if (!Number.isInteger(stars) || stars < 1 || stars > 5) return res.status(400).json({ error: 'Rating must be 1-5 stars' })
  const { rows: [existing] } = await pool.query('SELECT 1 FROM ratings WHERE ticket_id = $1', [t.id])
  if (existing) return res.status(409).json({ error: 'Already rated' })
  await pool.query(
    'INSERT INTO ratings (ticket_id,agent_id,requestor_id,stars,comment,created_at) VALUES ($1,$2,$3,$4,$5,$6)',
    [t.id, t.assignee, req.user.id, stars, (req.body?.comment || '').trim() || null, now()]
  )
  await addAudit(t.id, { actor: req.user.name, action: 'rated', field: 'Rating', from: null, to: `${stars}★` })
  res.status(201).json({ ok: true })
})

// ---------- Subtasks (staff only) ----------

// POST /api/tickets/:id/subtasks — { title, assignee? }
r.post('/:id/subtasks', requireStaff, async (req, res) => {
  const t = await loadStaffTicket(req, res); if (!t) return
  const title = (req.body?.title || '').trim()
  if (!title) return res.status(400).json({ error: 'Subtask title required' })
  const sub = { id: randomUUID(), ticket_id: t.id, title: title.slice(0, 300), done: false, assignee: req.body?.assignee || null, created_at: now(), done_at: null }
  await pool.query('INSERT INTO subtasks (id,ticket_id,title,done,assignee,created_at) VALUES ($1,$2,$3,false,$4,$5)', [sub.id, sub.ticket_id, sub.title, sub.assignee, sub.created_at])
  await pool.query('UPDATE tickets SET updated_at = $1 WHERE id = $2', [now(), t.id])
  await addAudit(t.id, { actor: req.user.name, action: 'subtask-added', field: 'Subtask', from: null, to: sub.title })
  mailSubtaskAssignee(t, sub.assignee, sub.title, req.user)
  res.status(201).json(sub)
})

// A subtask handed to someone emails them (not when you give it to yourself)
async function mailSubtaskAssignee(t, assigneeId, title, actor) {
  if (!assigneeId || assigneeId === actor.id) return
  const { rows: [a] } = await pool.query('SELECT email FROM users WHERE id = $1', [assigneeId])
  if (a?.email) sendMail({ to: a.email, subject: `${actor.name} assigned you a subtask on ticket #${t.num}: ${title}`, html: notificationEmail(t.title, title, t.num, `${actor.name} assigned you a subtask`) }).catch(() => {})
}

// PATCH /api/tickets/:id/subtasks/:sid — { title?, done?, assignee? }
r.patch('/:id/subtasks/:sid', requireStaff, async (req, res) => {
  const tOfSub = await loadStaffTicket(req, res); if (!tOfSub) return
  const { rows: [sub] } = await pool.query('SELECT * FROM subtasks WHERE id = $1 AND ticket_id = $2', [req.params.sid, req.params.id])
  if (!sub) return res.status(404).json({ error: 'Not found' })
  const b = req.body || {}
  const title = b.title !== undefined ? String(b.title).trim().slice(0, 300) : sub.title
  if (!title) return res.status(400).json({ error: 'Subtask title required' })
  const done = b.done !== undefined ? !!b.done : sub.done
  const assignee = b.assignee !== undefined ? (b.assignee || null) : sub.assignee
  await pool.query('UPDATE subtasks SET title=$1, done=$2, assignee=$3, done_at=$4 WHERE id=$5',
    [title, done, assignee, done ? (sub.done ? sub.done_at : now()) : null, sub.id])
  if (done !== sub.done) {
    await pool.query('UPDATE tickets SET updated_at = $1 WHERE id = $2', [now(), sub.ticket_id])
    await addAudit(sub.ticket_id, { actor: req.user.name, action: done ? 'subtask-done' : 'subtask-reopened', field: 'Subtask', from: null, to: title })
  }
  if (assignee !== sub.assignee) mailSubtaskAssignee(tOfSub, assignee, title, req.user)
  const { rows: [updated] } = await pool.query('SELECT * FROM subtasks WHERE id = $1', [sub.id])
  res.json(updated)
})

// DELETE /api/tickets/:id/subtasks/:sid — staff
r.delete('/:id/subtasks/:sid', requireStaff, async (req, res) => {
  if (!(await loadStaffTicket(req, res))) return
  const { rows: [sub] } = await pool.query('DELETE FROM subtasks WHERE id = $1 AND ticket_id = $2 RETURNING title', [req.params.sid, req.params.id])
  if (!sub) return res.status(404).json({ error: 'Not found' })
  await addAudit(req.params.id, { actor: req.user.name, action: 'subtask-removed', field: 'Subtask', from: sub.title, to: null })
  res.json({ ok: true })
})

// ---------- Attachments (stored in Postgres, 10 MB each) ----------

// A file attached to an internal note is staff-only, like the note
const isInternalFile = async (a) => !!a.message_id && !!(await pool.query('SELECT 1 FROM messages WHERE id = $1 AND internal', [a.message_id])).rows.length

// POST /api/tickets/:id/attachments — raw file body; name in X-Filename (URI-encoded), type in X-Mime
r.post('/:id/attachments', express.raw({ type: () => true, limit: MAX_FILE_BYTES }), async (req, res) => {
  const { rows: [t] } = await pool.query('SELECT * FROM tickets WHERE id = $1 AND deleted_at IS NULL', [req.params.id])
  if (!t) return res.status(404).json({ error: 'Not found' })
  if (!ticketVisible(req.user, t)) return res.status(403).json({ error: 'Forbidden' })
  const body = req.body
  if (!Buffer.isBuffer(body) || body.length === 0) return res.status(400).json({ error: 'No file received' })
  let filename = 'file'
  try { filename = decodeURIComponent(req.headers['x-filename'] || 'file') } catch { /* keep default */ }
  filename = filename.replace(/[\\/\r\n"]/g, '_').slice(0, 200) || 'file'
  const mime = String(req.headers['x-mime'] || 'application/octet-stream').slice(0, 100)
  // optional: attach to a comment. Only its author may, and only on this ticket.
  let msg = null
  const messageId = req.headers['x-message-id']
  if (messageId) {
    ;[msg] = (await pool.query('SELECT id, internal, sender_id FROM messages WHERE id = $1 AND ticket_id = $2', [String(messageId), t.id])).rows
    if (!msg || msg.sender_id !== req.user.id) return res.status(403).json({ error: 'You can only attach files to your own comment' })
  }
  const a = { id: randomUUID(), ticket_id: t.id, message_id: msg?.id ?? null, filename, mime, size: body.length, uploaded_by: req.user.id, uploaded_by_name: req.user.name, created_at: now() }
  await pool.query(
    'INSERT INTO attachments (id,ticket_id,filename,mime,size,data,uploaded_by,uploaded_by_name,created_at,message_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',
    [a.id, a.ticket_id, a.filename, a.mime, a.size, body, a.uploaded_by, a.uploaded_by_name, a.created_at, a.message_id]
  )
  await pool.query('UPDATE tickets SET updated_at = $1 WHERE id = $2', [now(), t.id])
  if (!msg?.internal) await addAudit(t.id, { actor: req.user.name, action: 'attached', field: 'Attachment', from: null, to: filename })   // an internal note's files stay out of the shared activity log
  res.status(201).json(a)
})

// GET /api/tickets/:id/attachments/:aid — download (always as attachment, never rendered by the browser)
r.get('/:id/attachments/:aid', async (req, res) => {
  const { rows: [t] } = await pool.query('SELECT * FROM tickets WHERE id = $1 AND deleted_at IS NULL', [req.params.id])
  if (!t) return res.status(404).json({ error: 'Not found' })
  if (!ticketVisible(req.user, t)) return res.status(403).json({ error: 'Forbidden' })
  const { rows: [a] } = await pool.query('SELECT * FROM attachments WHERE id = $1 AND ticket_id = $2', [req.params.aid, t.id])
  if (!a || (!isStaff(req.user) && await isInternalFile(a))) return res.status(404).json({ error: 'Not found' })
  res.set({
    'Content-Type': a.mime,
    'Content-Length': a.size,
    'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(a.filename)}`,
    'X-Content-Type-Options': 'nosniff',
  })
  res.send(a.data)
})

// DELETE /api/tickets/:id/attachments/:aid — staff, or whoever uploaded it
r.delete('/:id/attachments/:aid', async (req, res) => {
  const { rows: [t] } = await pool.query('SELECT * FROM tickets WHERE id = $1 AND deleted_at IS NULL', [req.params.id])
  if (!t) return res.status(404).json({ error: 'Not found' })
  if (!ticketVisible(req.user, t)) return res.status(403).json({ error: 'Forbidden' })
  const { rows: [a] } = await pool.query('SELECT id,filename,uploaded_by FROM attachments WHERE id = $1 AND ticket_id = $2', [req.params.aid, t.id])
  if (!a) return res.status(404).json({ error: 'Not found' })
  if (!isStaff(req.user) && a.uploaded_by !== req.user.id) return res.status(403).json({ error: 'You can only remove your own attachments' })
  await pool.query('DELETE FROM attachments WHERE id = $1', [a.id])
  await addAudit(t.id, { actor: req.user.name, action: 'attachment-removed', field: 'Attachment', from: a.filename, to: null })
  res.json({ ok: true })
})

export default r
