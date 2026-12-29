import 'express-async-errors'
import express from 'express'
import cors from 'cors'
import { fileURLToPath } from 'url'
import { dirname, join } from 'path'
import authRouter from './routes/auth.js'
import ticketsRouter from './routes/tickets.js'
import usersRouter from './routes/users.js'
import departmentsRouter from './routes/departments.js'
import projectsRouter from './routes/projects.js'
import archiveRouter from './routes/archive.js'
import tasksRouter from './routes/tasks.js'
import { sentEmails, sendMail, notificationEmail, mailStatus } from './email.js'
import { requireAuth, requireManageAccounts } from './auth.js'
import { initDb } from './db.js'
import { describeAll } from '../shared/index.js'

const __dirname = dirname(fileURLToPath(import.meta.url))
const app = express()
const PORT = process.env.PORT || 3001

const allowedOrigins = (process.env.CORS_ORIGIN || '').split(',').map(s => s.trim()).filter(Boolean)
app.use(cors(allowedOrigins.length ? { origin: allowedOrigins } : {}))
app.use(express.json())

app.get('/api/health', (req, res) => res.json({ ok: true }))

app.use('/api/auth', authRouter)
app.use('/api/tickets', ticketsRouter)
app.use('/api/users', usersRouter)
app.use('/api/departments', departmentsRouter)
app.use('/api/projects', projectsRouter)
app.use('/api/tasks', tasksRouter)
app.use('/api/archive', archiveRouter)

// Sent-email log (testing aid — Ethereal preview links)
// Machine-readable description of every lifecycle (ticket status, account, session) and the role policy.
app.get('/api/machines', requireAuth, (req, res) => res.json(describeAll()))

app.get('/api/emails', requireAuth, requireManageAccounts, (req, res) => res.json(sentEmails))
// Which mail service is in use (never the secrets) and a button-friendly test message to yourself
app.get('/api/emails/status', requireAuth, requireManageAccounts, (req, res) => res.json(mailStatus()))
app.post('/api/emails/test', requireAuth, requireManageAccounts, async (req, res) => {
  const r = await sendMail({ to: req.user.email, subject: 'HelpDesk test email', html: notificationEmail('Test email', 'If you can read this, HelpDesk can send email.', 0, 'Email test') })
  res.json({ ...r, to: req.user.email, error: r.error || null })
})

// Serve the built React SPA (npm run build → dist/)
const distDir = join(__dirname, '../dist')
app.use(express.static(distDir))
app.get('*', (req, res) => res.sendFile(join(distDir, 'index.html')))

// Any error thrown in an async route lands here instead of crashing the server
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err)
  const status = err.status || err.statusCode || 500
  if (status === 413) return res.status(413).json({ error: 'File is too large (10 MB maximum)' })
  if (status < 500) return res.status(status).json({ error: err.message || 'Bad request' })
  console.error('Unhandled route error:', err)
  res.status(500).json({ error: 'Internal server error' })
})

async function start() {
  try {
    await initDb()
  } catch (err) {
    console.error('❌ Failed to initialize database:', err.message)
    process.exit(1)
  }
  app.listen(PORT, () => console.log(`🎫 HelpDesk running on http://localhost:${PORT}`))
}

start()
