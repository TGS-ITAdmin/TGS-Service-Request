import test from 'node:test'
import assert from 'node:assert/strict'
import { weekStart, rangeFor, inRange } from '../src/lib/week.js'

const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

test('weeks run Monday to Sunday', () => {
  assert.equal(ymd(weekStart('2026-12-15')), '2026-12-14')   // Tuesday -> Monday
  assert.equal(ymd(weekStart('2026-12-14')), '2026-12-14')   // Monday stays
  assert.equal(ymd(weekStart('2026-12-20')), '2026-12-14')   // Sunday belongs to the week that began Monday
  assert.equal(ymd(weekStart('2026-12-21')), '2026-12-21')
})

test('this week, last week and a picked week', () => {
  const now = new Date(2026, 11, 15, 9, 0)
  const tw = rangeFor('this', now), lw = rangeFor('last', now), pk = rangeFor('2026-12-02', now)
  assert.equal(ymd(tw.from), '2026-12-14'); assert.equal(ymd(tw.to), '2026-12-21')
  assert.equal(ymd(lw.from), '2026-12-07'); assert.equal(ymd(lw.to), '2026-12-14')
  assert.equal(ymd(pk.from), '2026-11-30')
  assert.equal(rangeFor('', now), null)
  assert.equal(rangeFor('garbage', now), null)
})

test('range edges: Monday 00:00 is in, next Monday 00:00 is out', () => {
  const r = rangeFor('this', new Date(2026, 11, 15))
  assert.equal(inRange(new Date(2026, 11, 14, 0, 0).toISOString(), r), true)
  assert.equal(inRange(new Date(2026, 11, 20, 23, 59).toISOString(), r), true)
  assert.equal(inRange(new Date(2026, 11, 21, 0, 0).toISOString(), r), false)
  assert.equal(inRange(new Date(2026, 11, 13, 23, 59).toISOString(), r), false)
  assert.equal(inRange('2020-01-01T00:00:00Z', null), true)
})
