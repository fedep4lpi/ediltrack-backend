import { spawnSync } from 'node:child_process'
import * as path from 'node:path'

const tscBin = path.resolve('node_modules/typescript/bin/tsc')

function runStep (args, env = process.env) {
  const res = spawnSync(process.execPath, args, { stdio: 'inherit', env })
  if (res.error) {
    console.error(res.error)
    process.exit(1)
  }
  if (res.status !== 0) {
    process.exit(res.status ?? 1)
  }
}

runStep([tscBin, '--noEmit'])
runStep([tscBin, '-p', 'test/tsconfig.json'])
runStep(
  ['--test', '--experimental-test-coverage', 'test/**/*.test.ts'],
  { ...process.env, FASTIFY_AUTOLOAD_TYPESCRIPT: '1' }
)
