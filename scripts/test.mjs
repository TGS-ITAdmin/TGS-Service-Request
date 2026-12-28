// Runs every tests/*.test.js with Node's built-in runner. Lists files explicitly so it behaves the same on
// Windows, macOS, Linux and every Node version >= 18 (shell globs and directory arguments do not).
import { readdirSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const dir = join(dirname(fileURLToPath(import.meta.url)), '..', 'tests')
const files = readdirSync(dir).filter(f => f.endsWith('.test.js')).sort().map(f => join(dir, f))
const r = spawnSync(process.execPath, ['--test', ...files], { stdio: 'inherit' })
process.exit(r.status ?? 1)
