import { rmSync } from 'node:fs'

rmSync('dist', {
  recursive: true,
  force: true,
  maxRetries: 3,
  retryDelay: 100
})
