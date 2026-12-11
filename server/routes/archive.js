import { Router } from 'express'
import pool from '../db.js'
import { requireAuth, requireStaff } from '../auth.js'
import { canDeleteTicket } from '../../shared/roles.js'
import { accessibleProjectIdsForTask } from '../projectAccess.js'

const r = Router()
r.use(requireAuth, requireStaff)

// GET /api/archive — deleted tickets and tasks the caller may restore.
// Tickets: the Owner, and Admins who can see the ticket. Tasks: anyone who could work in one of the task's projects.
r.get('/', async (req, res) => {
  const { rows: tk } = await pool.query(
    `SELECT t.id, t.num, t.title, t.status, t.priority, t.dept, t.assignee, t.collaborators, t.category, t.client, t.site, t.req_name, t.deleted_at, u.name AS deleted_by_name
       FROM tickets t LEFT JOIN users u ON u.id = t.deleted_by
      WHERE t.deleted_at IS NOT NULL ORDER BY t.deleted_at DESC LIMIT 500`)
  const { rows: ts } = await pool.query(
    `SELECT t.id, t.title, t.completed, t.priority, t.due_date, t.deleted_at, u.name AS deleted_by_name
       FROM tasks t LEFT JOIN users u ON u.id = t.deleted_by
      WHERE t.deleted_at IS NOT NULL ORDER BY t.deleted_at DESC LIMIT 500`)
  const tickets = tk.filter(t => canDeleteTicket(req.user, t))
  const tasks = []
  for (const t of ts) if ((await accessibleProjectIdsForTask(req.user, t.id)).length) tasks.push(t)
  res.json({ tickets, tasks })
})

export default r
