// End-to-end API check for the access rules against a REAL Postgres. Not part of `npm test` (which needs no database).
//   DATABASE_URL=postgres://user:pass@localhost:5432/scratch_db node scripts/api-access.mjs
// Use an empty scratch database: it starts the server on a spare port, seeds it, and exercises accounts, Admin access switches and project access.
import { spawn } from 'node:child_process'
import assert from 'node:assert/strict'

const PORT = process.env.TEST_PORT || '3912'
const BASE = `http://localhost:${PORT}/api`
const server = spawn(process.execPath, ['server/index.js'], { env: { ...process.env, PORT, NODE_ENV: 'test' }, stdio: ['ignore', 'pipe', 'inherit'] })
let pass = 0
const ok = (name) => { pass++; console.log('  ok  ', name) }

async function call(token, method, path, body) {
  const res = await fetch(BASE + path, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined })
  let json = null; try { json = await res.json() } catch { /* empty */ }
  return { status: res.status, body: json }
}
async function login(email, password) {
  const r = await call(null, 'POST', '/auth/login', { email, password })
  assert.equal(r.status, 200, `login ${email}: ${JSON.stringify(r.body)}`)
  const t = r.body.token
  if (r.body.user.must_change_password) {
    const np = 'Changed#12345'
    const c = await call(t, 'POST', '/auth/change-password', { current_password: password, new_password: np, currentPassword: password, newPassword: np })
    assert.equal(c.status, 200, JSON.stringify(c.body))
    return login(email, np)
  }
  return { token: t, user: r.body.user }
}

async function waitUp() { for (let i = 0; i < 60; i++) { try { if ((await fetch(BASE + '/health')).ok) return } catch { /* not yet */ } await new Promise(r => setTimeout(r, 250)) } throw new Error('server did not start') }

async function main() {
  await waitUp()
  const S = (r, n, msg) => assert.equal(r.status, n, `${msg}: got ${r.status} ${JSON.stringify(r.body)}`)
  const owner = await login('admin@company.com', 'Admin@123')
  let alice = await login('alice@company.com', 'Staff@123')     // manager (IT)
  const bob = await login('bob@company.com', 'Staff@123')         // manager (IT)
  const mkUser = async (tok, name, email, role, dept) => call(tok, 'POST', '/users', { name, email, role, dept, password: 'Temp#12345' })
  S(await mkUser(owner.token, 'Ivy IT', 'ivy@company.com', 'admin', 'dept-it'), 201, 'owner creates IT admin')
  S(await mkUser(owner.token, 'Hal HR', 'hal@company.com', 'admin', 'dept-hr'), 201, 'owner creates HR admin')
  S(await mkUser(owner.token, 'Rita Requestor', 'rita@company.com', 'requestor', null), 201, 'owner creates requestor')
  const ivy = await login('ivy@company.com', 'Temp#12345'), hal = await login('hal@company.com', 'Temp#12345')
  const users = (await call(owner.token, 'GET', '/users')).body
  const idOf = (e) => users.find(u => u.email === e).id
  ok('setup: owner, IT admin, HR admin, managers, requestor')

  // ---- accounts: only the Owner and Admins in IT Support
  S(await mkUser(hal.token, 'No Way', 'noway@company.com', 'manager', null), 403, 'non-IT admin cannot add accounts')
  S(await call(hal.token, 'PATCH', `/users/${alice.user.id}`, { dept: 'dept-hr' }), 403, 'non-IT admin cannot change accounts')
  S(await call(hal.token, 'POST', `/users/${alice.user.id}/reset-password`, {}), 403, 'non-IT admin cannot reset passwords')
  S(await call(hal.token, 'DELETE', `/users/${idOf('rita@company.com')}`), 403, 'non-IT admin cannot remove accounts')
  S(await mkUser(alice.token, 'No Way', 'noway@company.com', 'requestor', null), 403, 'manager cannot add accounts')
  ok('non-IT admins and managers cannot add or change accounts')
  S(await mkUser(ivy.token, 'Mia Manager', 'mia@company.com', 'manager', 'dept-it'), 201, 'IT admin adds a manager')
  S(await mkUser(ivy.token, 'Rex Requestor', 'rex@company.com', 'requestor', null), 201, 'IT admin adds a requestor')
  S(await mkUser(ivy.token, 'Ann Admin', 'ann@company.com', 'admin', null), 403, 'IT admin cannot create an Admin')
  S(await call(ivy.token, 'PATCH', `/users/${alice.user.id}`, { dept: 'dept-hr' }), 200, 'IT admin changes a manager')
  S(await call(ivy.token, 'PATCH', `/users/${hal.user.id}`, { role: 'manager' }), 403, 'IT admin cannot change an Admin role')
  S(await call(ivy.token, 'POST', `/users/${hal.user.id}/reset-password`, {}), 403, 'IT admin cannot reset an Admin')
  S(await call(ivy.token, 'POST', `/users/${alice.user.id}/reset-password`, { password: 'Reset#12345', requireChange: false }), 200, 'IT admin resets a manager')
  alice = await login('alice@company.com', 'Reset#12345')   // a reset signs the person out everywhere
  S(await call(ivy.token, 'DELETE', `/users/${idOf('rita@company.com')}`), 200, 'IT admin removes a requestor')
  ok('IT admin manages Managers and Requestors only')
  S(await mkUser(owner.token, 'Ann Admin', 'ann@company.com', 'admin', null), 201, 'owner creates an Admin')
  users.splice(0, users.length, ...(await call(owner.token, 'GET', '/users')).body)
  S(await call(owner.token, 'PATCH', `/users/${hal.user.id}`, { dept: 'dept-fin' }), 200, 'owner changes an Admin dept')
  S(await call(owner.token, 'PATCH', `/users/${hal.user.id}`, { dept: 'dept-hr' }), 200, 'owner restores it')
  ok('Owner manages everyone')

  // ---- Admin access switches: granted only by IT or the Owner
  S(await call(hal.token, 'GET', '/users/ratings'), 403, 'ratings off by default')
  S(await call(hal.token, 'POST', '/departments', { name: 'Legal' }), 403, 'departments off by default')
  S(await call(hal.token, 'PUT', '/departments/routing', { deptId: 'dept-hr', category: '_default', userId: null }), 403, 'routing off by default')
  assert.deepEqual((await call(hal.token, 'GET', '/auth/me')).body.user?.perms ?? (await call(hal.token, 'GET', '/auth/me')).body.perms, [])
  ok('a new Admin has no extra access')
  S(await call(ivy.token, 'GET', '/users/ratings'), 200, 'IT admin sees ratings')
  S(await call(ivy.token, 'POST', '/departments', { name: 'Legal' }), 201, 'IT admin manages departments')
  S(await call(hal.token, 'PATCH', `/users/${hal.user.id}`, { perms: ['ratings'] }), 403, 'an Admin cannot grant themselves access')
  S(await call(hal.token, 'PATCH', `/users/${idOf('ann@company.com')}`, { perms: ['ratings'] }), 403, 'a non-IT admin cannot grant access')
  S(await call(ivy.token, 'PATCH', `/users/${alice.user.id}`, { perms: ['ratings'] }), 403, 'switches apply to Admins only')
  S(await call(ivy.token, 'PATCH', `/users/${ivy.user.id}`, { perms: [] }), 403, 'nobody changes their own access')
  ok('only IT or the Owner can grant access, never to oneself')
  S(await call(ivy.token, 'PATCH', `/users/${hal.user.id}`, { perms: ['departments', 'bogus', 'departments'] }), 200, 'IT grants departments')
  S(await call(hal.token, 'POST', '/departments', { name: 'Procurement' }), 201, 'Hal can now manage departments')
  S(await call(hal.token, 'GET', '/users/ratings'), 403, 'ratings still off')
  S(await call(owner.token, 'PATCH', `/users/${hal.user.id}`, { perms: ['ratings'] }), 200, 'owner switches to ratings only')
  S(await call(hal.token, 'GET', '/users/ratings'), 200, 'Hal now sees ratings')
  S(await call(hal.token, 'POST', '/departments', { name: 'Marketing' }), 403, 'departments off again')
  const row = (await call(owner.token, 'GET', '/users')).body.find(u => u.id === hal.user.id)
  assert.deepEqual(row.perms, ['ratings']); ok('switches are saved, cleaned, and take effect immediately')
  S(await call(owner.token, 'PATCH', `/users/${hal.user.id}`, { role: 'manager' }), 200, 'owner demotes Hal')
  assert.deepEqual((await call(owner.token, 'GET', '/users')).body.find(u => u.id === hal.user.id).perms, []); ok('leaving the Admin role clears the switches')
  S(await call(owner.token, 'PATCH', `/users/${hal.user.id}`, { role: 'admin' }), 200, 'owner restores Hal as Admin')
  S(await call(ivy.token, 'DELETE', '/departments/dept-it'), 400, 'IT Support cannot be deleted')
  S(await call(owner.token, 'DELETE', '/departments/dept-it'), 400, 'not even by the Owner'); ok('IT Support is protected')
  S(await call(ivy.token, 'GET', '/emails'), 200, 'IT can read the email log')
  S(await call(hal.token, 'GET', '/emails'), 403, 'other admins cannot'); ok('email log limited to Owner and IT')

  // ---- ticket scope: non-IT Admins see only their department's tickets unless granted the switch
  const mk = async (category, title) => (await call(owner.token, 'POST', '/tickets', { title, description: 'x', priority: 'low', client: 'Internal', site: 'WFH', category })).body
  const tHr = await mk('HMO', 'Scope HR'), tFin = await mk('Hubstaff', 'Scope IT')
  const ids = async (u) => (await call(u.token, 'GET', '/tickets')).body.map(x => x.id)
  let seen = await ids(hal)
  assert.ok(seen.includes(tHr.id) && !seen.includes(tFin.id)); ok('Admin sees only own-department tickets')
  S(await call(hal.token, 'PATCH', `/tickets/${tFin.id}`, { status: 'in_progress' }), 403, 'cannot change another department ticket')
  S(await call(hal.token, 'POST', `/tickets/${tFin.id}/subtasks`, { title: 'x' }), 403, 'cannot add subtasks outside scope')
  assert.ok((await ids(ivy)).includes(tFin.id) && (await ids(owner)).includes(tFin.id)); ok('IT and Owner see every ticket')
  S(await call(owner.token, 'PATCH', `/tickets/${tFin.id}`, { assignee: hal.user.id }), 200, 'owner hands the Finance ticket to Hal')
  assert.ok((await ids(hal)).includes(tFin.id)); ok('a ticket assigned to the Admin becomes visible')
  S(await call(owner.token, 'PATCH', `/tickets/${tFin.id}`, { assignee: ivy.user.id }), 200, 'owner reassigns it away')
  assert.ok(!(await ids(hal)).includes(tFin.id))
  S(await call(ivy.token, 'PATCH', `/users/${hal.user.id}`, { perms: ['tickets'] }), 200, 'IT grants other departments')
  assert.ok((await ids(hal)).includes(tFin.id)); ok('the switch shows other departments tickets')
  S(await call(ivy.token, 'PATCH', `/users/${hal.user.id}`, { perms: [] }), 200, 'IT turns it off')

  // ---- delete + Archive: Owner / Admin in scope delete; the ticket moves to the Archive and can be restored
  S(await call(alice.token, 'DELETE', `/tickets/${tHr.id}`), 403, 'a Manager cannot delete tickets')
  S(await call(hal.token, 'DELETE', `/tickets/${tFin.id}`), 403, 'an Admin cannot delete a ticket outside their scope')
  S(await call(hal.token, 'DELETE', `/tickets/${tHr.id}`), 200, 'an Admin deletes a ticket in their department')
  S(await call(owner.token, 'GET', `/tickets/${tHr.id}`), 404, 'deleted ticket is gone')
  S(await call(owner.token, 'PATCH', `/tickets/${tHr.id}`, { status: 'in_progress' }), 404, 'cannot edit a deleted ticket')
  assert.ok(!(await ids(owner)).includes(tHr.id) && !(await ids(hal)).includes(tHr.id)); ok('deleted ticket leaves every list')
  assert.ok((await call(owner.token, 'GET', '/archive')).body.tickets.some(t => t.id === tHr.id)); ok('Owner sees it in the Archive')
  assert.ok((await call(hal.token, 'GET', '/archive')).body.tickets.some(t => t.id === tHr.id))
  assert.ok(!(await call(hal.token, 'GET', '/archive')).body.tickets.some(t => t.id === tFin.id)); ok('an Admin sees only in-scope tickets in the Archive')
  assert.equal((await call(alice.token, 'GET', '/archive')).body.tickets.length, 0); ok('a Manager sees no archived tickets')
  S(await call(alice.token, 'POST', `/tickets/${tHr.id}/restore`), 403, 'a Manager cannot restore')
  S(await call(hal.token, 'POST', `/tickets/${tFin.id}/restore`), 404, 'a ticket that is not archived cannot be restored')
  S(await call(hal.token, 'POST', `/tickets/${tHr.id}/restore`), 200, 'Admin restores it')
  S(await call(owner.token, 'GET', `/tickets/${tHr.id}`), 200, 'restored ticket is back')
  assert.ok((await ids(hal)).includes(tHr.id)); ok('restore puts the ticket back in the list')

  // ---- files on comments: the author attaches; internal-note files stay staff-only
  const up = (tok, tid, name, mid) => fetch(`${BASE}/tickets/${tid}/attachments`, { method: 'POST', headers: { Authorization: `Bearer ${tok}`, 'Content-Type': 'application/octet-stream', 'X-Filename': name, ...(mid ? { 'X-Message-Id': mid } : {}) }, body: Buffer.from('hello') }).then(async r => ({ status: r.status, body: await r.json().catch(() => null) }))
  const cm = (await call(owner.token, 'POST', `/tickets/${tHr.id}/messages`, { body: '', hasFiles: true })).body
  assert.ok(cm.id); ok('a comment with only files is allowed')
  S(await call(owner.token, 'POST', `/tickets/${tHr.id}/messages`, { body: ' ' }), 400, 'empty comment without files is refused')
  S(await up(ivy.token, tHr.id, 'a.txt', cm.id), 403, 'only the author can attach to a comment')
  S(await up(owner.token, tHr.id, 'a.txt', cm.id), 201, 'author attaches a file')
  const det = (await call(owner.token, 'GET', `/tickets/${tHr.id}`)).body
  assert.equal(det.attachments.find(a => a.filename === 'a.txt').message_id, cm.id); ok('the file is linked to its comment')
  const note = (await call(owner.token, 'POST', `/tickets/${tHr.id}/messages`, { body: 'internal', internal: true, hasFiles: true })).body
  const nf = (await up(owner.token, tHr.id, 'secret.txt', note.id)).body
  assert.ok((await call(owner.token, 'GET', `/tickets/${tHr.id}`)).body.attachments.some(a => a.filename === 'secret.txt'))
  assert.ok(!(await call(owner.token, 'GET', `/tickets/${tHr.id}`)).body.audit.some(a => a.to === 'secret.txt')); ok('internal-note file stays out of the activity log')
  const unrelated = await call(owner.token, 'GET', `/tickets/${tHr.id}/attachments/${nf.id}`)
  S(unrelated, 200, 'staff can download an internal-note file')
  S(await call(alice.token, 'GET', `/tickets/${tHr.id}/attachments/${nf.id}`), 200, 'any staff can download an internal-note file')
  S(await up(owner.token, tHr.id, 'a.txt', 'no-such-message'), 403, 'unknown comment id is refused')

  // ---- @mentions and comment emails
  const tNew = await mk('HMO', 'Mention test')
  const mailTo = async (to, re) => { for (let i = 0; i < 40; i++) { const log = (await call(owner.token, 'GET', '/emails')).body; const hit = log.filter(e => e.to === to && re.test(e.subject)); if (hit.length) return hit; await new Promise(r => setTimeout(r, 250)) } return [] }
  const sleep2 = (ms) => new Promise(r => setTimeout(r, ms))
  const names = (await call(owner.token, 'GET', `/tickets/${tNew.id}/mentionable`)).body.map(p => p.name)
  assert.ok(names.includes(hal.user.name) && names.includes(ivy.user.name) && !names.includes(owner.user.name)); ok('mentionable lists every other Admin/Manager, not yourself')
  S(await call(hal.token, 'GET', `/tickets/${tFin.id}/mentionable`), 403, 'cannot list mentionable staff on a ticket outside your scope')
  // mention -> collaborator: hal (HR) is out of scope on the Finance ticket until mentioned, and then sees only that ticket
  S(await call(hal.token, 'GET', `/tickets/${tFin.id}`), 403, 'hal cannot open the Finance ticket yet')
  const cm1 = (await call(owner.token, 'POST', `/tickets/${tFin.id}/messages`, { body: '@hal', mentions: [hal.user.id] })).body
  assert.deepEqual(cm1.mentions, [{ id: hal.user.id, name: hal.user.name }])
  const fin = await call(hal.token, 'GET', `/tickets/${tFin.id}`)
  S(fin, 200, 'mentioned Admin can open the ticket')
  assert.deepEqual(fin.body.collaborators.map(c => c.id), [hal.user.id])
  S(await call(hal.token, 'POST', `/tickets/${tFin.id}/messages`, { body: 'on it' }), 201, 'collaborator can comment')
  assert.ok((await call(hal.token, 'GET', '/tickets')).body.some(x => x.id === tFin.id)); ok('collaborator sees the ticket in the list')
  const otherFin = await mk('Payroll Dispute', 'Other finance')
  S(await call(hal.token, 'GET', `/tickets/${otherFin.id}`), 403, 'collaborator still cannot open other tickets of that department')
  S(await call(hal.token, 'DELETE', `/tickets/${tFin.id}`), 403, 'collaborator cannot delete the ticket')
  S(await call(hal.token, 'DELETE', `/tickets/${tFin.id}/collaborators/${ivy.user.id}`), 403, 'collaborator cannot remove others')
  S(await call(owner.token, 'DELETE', `/tickets/${tFin.id}/collaborators/${hal.user.id}`), 200, 'Owner removes the collaborator')
  S(await call(hal.token, 'GET', `/tickets/${tFin.id}`), 403, 'access ends once removed'); ok('mention makes a collaborator with access to that one ticket only')
  const mnote = (await call(hal.token, 'POST', `/tickets/${tNew.id}/messages`, { body: `@${ivy.user.name} please look`, internal: true, mentions: [ivy.user.id, 'not-a-user'] })).body
  assert.deepEqual(mnote.mentions, [{ id: ivy.user.id, name: ivy.user.name }])
  assert.ok((await mailTo(ivy.user.email, new RegExp(`${hal.user.name} mentioned you on ticket #${tNew.num}`))).length); ok('mentioned Admin is emailed (internal note)')
  await sleep2(1500)
  const log1 = (await call(owner.token, 'GET', '/emails')).body
  assert.ok(!log1.some(e => e.to === owner.user.email && e.subject.includes(`#${tNew.num}`) && !/^We received/.test(e.subject))); ok('the requestor is not emailed about an internal note')
  await call(hal.token, 'POST', `/tickets/${tNew.id}/messages`, { body: 'Working on it' })
  assert.ok((await mailTo(owner.user.email, new RegExp(`New reply on ticket #${tNew.num}`))).length); ok('requestor is emailed about a public staff comment')
  await call(ivy.token, 'POST', `/tickets/${tNew.id}/messages`, { body: 'Done on my side', internal: true })
  assert.ok((await mailTo(hal.user.email, new RegExp(`internal note from ${ivy.user.name} on ticket #${tNew.num}`))).length); ok('staff who commented earlier are emailed about later notes')

  // ---- Owner "View as": read-only, through another person's eyes
  const asReq = (tok, as, method, path, body) => fetch(`${BASE}${path}`, { method, headers: { Authorization: `Bearer ${tok}`, 'X-View-As': as, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined }).then(async r => ({ status: r.status, body: await r.json().catch(() => null) }))
  const vMe = await asReq(owner.token, hal.user.id, 'GET', '/auth/me')
  S(vMe, 200, 'Owner can view as another user'); assert.equal(vMe.body.user.id, hal.user.id); assert.equal(vMe.body.view_as.by.id, owner.user.id)
  const vSeen = (await asReq(owner.token, hal.user.id, 'GET', '/tickets')).body
  const vDirect = (await call(hal.token, 'GET', '/tickets')).body
  assert.deepEqual(vSeen.map(x => x.id).sort(), vDirect.map(x => x.id).sort()); ok('view-as shows exactly what that person sees')
  S(await asReq(owner.token, hal.user.id, 'POST', `/tickets/${tNew.id}/messages`, { body: 'nope' }), 403, 'view-as cannot comment')
  S(await asReq(owner.token, hal.user.id, 'PATCH', `/tickets/${tNew.id}`, { title: 'nope' }), 403, 'view-as cannot edit')
  S(await asReq(owner.token, hal.user.id, 'DELETE', `/tickets/${tNew.id}`), 403, 'view-as cannot delete')
  S(await asReq(owner.token, 'no-such-user', 'GET', '/tickets'), 400, 'unknown user')
  S(await asReq(hal.token, owner.user.id, 'GET', '/tickets'), 403, 'only the Owner can view as someone else')
  assert.equal((await call(owner.token, 'GET', '/auth/me')).body.can_view_as, true); ok('view-only, Owner only')

  // ---- handing a ticket to someone emails them; assigning to yourself or leaving it unchanged does not
  const asg = await mk('Payroll Dispute', 'Assign mail')
  S(await call(owner.token, 'PATCH', `/tickets/${asg.id}`, { assignee: ivy.user.id }), 200, 'owner assigns to Ivy')
  assert.equal((await mailTo(ivy.user.email, new RegExp(`assigned ticket #${asg.num} to you`))).length, 1)
  await call(owner.token, 'PATCH', `/tickets/${asg.id}`, { assignee: ivy.user.id })
  await call(owner.token, 'PATCH', `/tickets/${asg.id}`, { assignee: owner.user.id })
  await new Promise(r => setTimeout(r, 600))
  const sent = (await call(owner.token, 'GET', '/emails')).body.filter(e => new RegExp(`assigned ticket #${asg.num} to you`).test(e.subject))
  assert.equal(sent.length, 1); ok('manual assignment emails the new assignee once, never yourself')

  // ---- email notifications reach the Requestor, the assignee and the collaborators
  {
    const reqU = (await call(owner.token, 'GET', '/users')).body.find(u => u.role === 'requestor')
    const tk = (await call(owner.token, 'POST', '/tickets', { title: 'Notify all', description: 'd', priority: 'medium', reqName: reqU.name, reqEmail: reqU.email, client: 'Internal', site: 'Cebu', category: 'Payroll Dispute' })).body
    assert.ok((await mailTo(reqU.email, new RegExp(`We received your ticket #${tk.num}`))).length >= 1); ok('Requestor gets a confirmation on a new ticket')
    await call(owner.token, 'POST', `/tickets/${tk.id}/collaborators`, { user_id: ivy.user.id })
    assert.equal((await mailTo(ivy.user.email, new RegExp(`added you as a collaborator on ticket #${tk.num}`))).length, 1); ok('a collaborator added by hand is emailed')
    await call(owner.token, 'PATCH', `/tickets/${tk.id}`, { assignee: hal.user.id })
    assert.equal((await mailTo(hal.user.email, new RegExp(`assigned ticket #${tk.num} to you`))).length, 1)
    assert.ok((await mailTo(reqU.email, new RegExp(`Ticket #${tk.num} updated by`))).length >= 1)
    assert.ok((await mailTo(ivy.user.email, new RegExp(`Ticket #${tk.num} updated by`))).length >= 1); ok('new assignment: assignee, Requestor and collaborators are all told')
    await call(owner.token, 'PATCH', `/tickets/${tk.id}`, { priority: 'high' })
    await sleep2(800)
    const upd = (await call(owner.token, 'GET', '/emails')).body.filter(e => new RegExp(`Ticket #${tk.num} updated by`).test(e.subject))
    for (const who of [reqU.email, hal.user.email, ivy.user.email]) assert.ok(upd.filter(e => e.to === who).length >= (who === hal.user.email ? 1 : 2), `${who} told of the priority change`)
    assert.ok(!upd.some(e => e.to === owner.user.email)); ok('any change (priority, due date…) goes to all three, never to the person who made it')
    const cm = (await call(owner.token, 'POST', `/tickets/${tk.id}/messages`, { body: 'public note' })).body
    assert.ok((await mailTo(ivy.user.email, new RegExp(`New reply on ticket #${tk.num}`))).length >= 1); ok('collaborators get comment emails')
    await call(owner.token, 'PATCH', `/tickets/${tk.id}/messages/${cm.id}`, { body: 'public note, fixed' })
    for (const who of [reqU.email, hal.user.email, ivy.user.email]) assert.ok((await mailTo(who, new RegExp(`Comment updated on ticket #${tk.num}`))).length >= 1, `${who} told of edited comment`)
    ok('an edited comment is emailed to Requestor, assignee and collaborators')
    const im = (await call(owner.token, 'POST', `/tickets/${tk.id}/messages`, { body: 'secret', internal: true })).body
    await call(owner.token, 'PATCH', `/tickets/${tk.id}/messages/${im.id}`, { body: 'secret 2' })
    await sleep2(800)
    const toReq = (await call(owner.token, 'GET', '/emails')).body.filter(e => e.to === reqU.email && new RegExp(`Comment updated on ticket #${tk.num}`).test(e.subject))
    assert.equal(toReq.length, 1); ok('internal notes never reach the Requestor')
  }

  // ---- ticket links in emails: /?ticket=<number> resolves to the ticket for people who can see it
  {
    const bn = await call(owner.token, 'GET', `/tickets/by-num/${tFin.num}`)
    S(bn, 200, 'owner resolves a ticket number'); assert.equal(bn.body.id, tFin.id)
    S(await call(hal.token, 'GET', `/tickets/by-num/${tFin.num}`), 403, 'no access, no ticket')
    S(await call(owner.token, 'GET', '/tickets/by-num/999999'), 404, 'unknown number')
    const { notificationEmail, APP_URL } = await import('../server/email.js')
    assert.ok(notificationEmail('T', 'b', 1051, 'h').includes(`${APP_URL}/?ticket=1051`)); assert.ok(!notificationEmail('T', 'b', 0).includes('?ticket='))
    ok('ticket emails carry an Open ticket link')
  }

  // ---- several attachments at once: on a new ticket and on a comment, even with identical file names
  {
    const mt = await mk('Payroll Dispute', 'Many files')
    const rs = await Promise.all(['image.png', 'image.png', 'image.png', 'a.txt', 'b.txt'].map(n => up(owner.token, mt.id, n)))
    assert.ok(rs.every(r => r.status === 201)); assert.equal(new Set(rs.map(r => r.body.id)).size, 5)
    const cmt = (await call(owner.token, 'POST', `/tickets/${mt.id}/messages`, { body: 'with files', hasFiles: true })).body
    const rc = await Promise.all(['image.png', 'image.png', 'c.txt'].map(n => up(owner.token, mt.id, n, cmt.id)))
    assert.ok(rc.every(r => r.status === 201))
    const det = (await call(owner.token, 'GET', `/tickets/${mt.id}`)).body
    assert.equal(det.attachments.length, 8); assert.equal(det.attachments.filter(a => a.message_id === cmt.id).length, 3)
    ok('multiple attachments on a ticket and on a comment all arrive, even with the same file name')
  }

  // ---- add a collaborator by hand; edit and delete own comments
  const hand = await mk('Payroll Dispute', 'Manual collab')
  S(await call(hal.token, 'POST', `/tickets/${hand.id}/collaborators`, { user_id: hal.user.id }), 403, 'out-of-scope Admin cannot add collaborators')
  S(await call(owner.token, 'POST', `/tickets/${hand.id}/collaborators`, { user_id: hal.user.id }), 201, 'Owner adds a collaborator')
  S(await call(hal.token, 'GET', `/tickets/${hand.id}`), 200, 'added collaborator can open the ticket')
  S(await call(owner.token, 'POST', `/tickets/${hand.id}/collaborators`, { user_id: 'nobody' }), 400, 'must be a staff member')
  const own = (await call(hal.token, 'POST', `/tickets/${hand.id}/messages`, { body: 'typo here' })).body
  S(await call(owner.token, 'PATCH', `/tickets/${hand.id}/messages/${own.id}`, { body: 'hijack' }), 403, 'cannot edit someone else\'s comment')
  S(await call(owner.token, 'DELETE', `/tickets/${hand.id}/messages/${own.id}`), 403, 'cannot delete someone else\'s comment')
  const ed = await call(hal.token, 'PATCH', `/tickets/${hand.id}/messages/${own.id}`, { body: 'fixed text' })
  S(ed, 200, 'author edits own comment'); assert.equal(ed.body.body, 'fixed text'); assert.ok(ed.body.edited_at)
  S(await call(hal.token, 'PATCH', `/tickets/${hand.id}/messages/${own.id}`, { body: '  ' }), 400, 'empty edit refused')
  S(await call(hal.token, 'DELETE', `/tickets/${hand.id}/messages/${own.id}`), 200, 'author deletes own comment')
  assert.ok(!(await call(owner.token, 'GET', `/tickets/${hand.id}`)).body.messages.some(m => m.id === own.id)); ok('edit and delete own ticket comments')

  // ---- projects: an Admin has full access only where they created it or were added
  const halP = (await call(hal.token, 'POST', '/projects', { name: 'HR onboarding', privacy: 'members' })).body
  assert.equal(halP.my_role ?? (await call(hal.token, 'GET', `/projects/${halP.id}`)).body.my_role, 'owner')
  S(await call(hal.token, 'PATCH', `/projects/${halP.id}`, { description: 'mine' }), 200, 'creator manages it')
  S(await call(ivy.token, 'GET', `/projects/${halP.id}`), 404, 'another Admin cannot see a private project')
  assert.equal((await call(ivy.token, 'GET', '/projects')).body.some(x => x.id === halP.id), false)
  S(await call(owner.token, 'GET', `/projects/${halP.id}`), 200, 'Owner still sees every project')
  assert.equal((await call(owner.token, 'GET', '/projects')).body.some(x => x.id === halP.id), true); ok('Admin sees only own projects; Owner sees all')
  const aliceP = (await call(alice.token, 'POST', '/projects', { name: 'Alice private', privacy: 'members' })).body
  S(await call(hal.token, 'GET', `/projects/${aliceP.id}`), 404, 'Admin no longer sees everyone private project')
  S(await call(alice.token, 'POST', `/projects/${aliceP.id}/members`, { user_id: hal.user.id }), 201, 'manager adds the Admin')
  S(await call(hal.token, 'GET', `/projects/${aliceP.id}`), 200, 'added Admin can open it')
  S(await call(hal.token, 'PATCH', `/projects/${aliceP.id}`, { description: 'edited by admin' }), 200, 'added Admin has full access')
  S(await call(hal.token, 'POST', `/projects/${aliceP.id}/members`, { user_id: bob.user.id }), 201, 'added Admin can manage members')
  S(await call(bob.token, 'PATCH', `/projects/${aliceP.id}`, { description: 'x' }), 403, 'an added Manager still cannot manage')
  ok('added Admin gets full access; added Manager does not')
  const open = (await call(alice.token, 'POST', '/projects', { name: 'Open to staff', privacy: 'staff' })).body
  S(await call(ivy.token, 'GET', `/projects/${open.id}`), 200, 'staff-visible project can be opened')
  S(await call(ivy.token, 'PATCH', `/projects/${open.id}`, { description: 'x' }), 403, 'but an Admin not in it cannot manage it'); ok('staff-visible projects: view, not manage')
  console.log(`\n${pass} groups of checks passed`)
}

main().then(() => { server.kill(); process.exit(0) }).catch(e => { console.error('\nFAILED:', e.message); server.kill(); process.exit(1) })
