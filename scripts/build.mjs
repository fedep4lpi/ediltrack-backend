import { spawnSync } from 'node:child_process'
import { rmSync } from 'node:fs'
import * as path from 'node:path'

rmSync('dist', {
  recursive: true,
  force: true,
  maxRetries: 3,
  retryDelay: 100
})

const tscBin = path.resolve('node_modules/typescript/bin/tsc')
const res = spawnSync(process.execPath, [tscBin], { stdio: 'inherit' })

if (res.error) {
  console.error(res.error)
  process.exit(1)
}

process.exit(res.status ?? 1)
