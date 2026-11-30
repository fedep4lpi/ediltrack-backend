import { argon2, randomBytes, timingSafeEqual } from 'node:crypto'

export interface Argon2PasswordParams {
  memory: number
  passes: number
  parallelism: number
  tagLength: number
}

const DEFAULT_ARGON2_PARAMS: Argon2PasswordParams = {
  memory: 19456,
  passes: 2,
  parallelism: 1,
  tagLength: 32
}

const SALT_BYTES = 16
const ARGON2_VERSION = 19
const DUMMY_PHC_HASH =
  '$argon2id$v=19$m=19456,t=2,p=1$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'

function encodeBase64NoPad (buf: Buffer): string {
  return buf.toString('base64').replace(/=+$/, '')
}

function deriveArgon2id (
  password: string,
  nonce: Buffer,
  params: Argon2PasswordParams
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    argon2(
      'argon2id',
      {
        message: password,
        nonce,
        memory: params.memory,
        passes: params.passes,
        parallelism: params.parallelism,
        tagLength: params.tagLength
      },
      (err, derivedKey) => {
        if (err) {
          reject(err)
          return
        }
        resolve(derivedKey)
      }
    )
  })
}

/**
 * Hashes a plaintext password using native Node Argon2id and returns a PHC string.
 */
export async function hashPassword (
  password: string,
  params: Partial<Argon2PasswordParams> = {}
): Promise<string> {
  const resolved: Argon2PasswordParams = {
    memory: params.memory ?? DEFAULT_ARGON2_PARAMS.memory,
    passes: params.passes ?? DEFAULT_ARGON2_PARAMS.passes,
    parallelism: params.parallelism ?? DEFAULT_ARGON2_PARAMS.parallelism,
    tagLength: params.tagLength ?? DEFAULT_ARGON2_PARAMS.tagLength
  }

  const salt = randomBytes(SALT_BYTES)
  const hash = await deriveArgon2id(password, salt, resolved)

  return `$argon2id$v=${ARGON2_VERSION}$m=${resolved.memory},t=${resolved.passes},p=${resolved.parallelism}$${encodeBase64NoPad(salt)}$${encodeBase64NoPad(hash)}`
}

interface ParsedPhcHash {
  params: Argon2PasswordParams
  salt: Buffer
  hash: Buffer
}

function parsePhcHash (storedHash: string): ParsedPhcHash | null {
  const parts = storedHash.split('$')
  if (parts.length !== 6 || parts[0] !== '' || parts[1] !== 'argon2id') {
    return null
  }

  if (parts[2] !== `v=${ARGON2_VERSION}`) {
    return null
  }

  const paramMatch = /^m=(\d+),t=(\d+),p=(\d+)$/.exec(parts[3])
  if (!paramMatch) {
    return null
  }

  const memory = Number(paramMatch[1])
  const passes = Number(paramMatch[2])
  const parallelism = Number(paramMatch[3])

  if (
    !Number.isInteger(memory) || memory <= 0 ||
    !Number.isInteger(passes) || passes <= 0 ||
    !Number.isInteger(parallelism) || parallelism <= 0
  ) {
    return null
  }

  const saltB64 = parts[4]
  const hashB64 = parts[5]
  if (!saltB64 || !hashB64) {
    return null
  }

  const salt = Buffer.from(saltB64, 'base64')
  const hash = Buffer.from(hashB64, 'base64')
  if (salt.length < 8 || hash.length < 4) {
    return null
  }

  return {
    params: {
      memory,
      passes,
      parallelism,
      tagLength: hash.length
    },
    salt,
    hash
  }
}

/**
 * Verifies a plaintext password against a stored Argon2id PHC hash in constant time.
 */
export async function verifyPassword (
  password: string,
  storedHash: string
): Promise<boolean> {
  const parsed = parsePhcHash(storedHash)
  if (!parsed) {
    return false
  }

  try {
    const derived = await deriveArgon2id(password, parsed.salt, parsed.params)
    if (derived.length !== parsed.hash.length) {
      return false
    }
    return timingSafeEqual(derived, parsed.hash)
  } catch {
    return false
  }
}

/**
 * Performs an Argon2id computation against a dummy hash to mitigate user-enumeration timing leaks.
 */
export async function verifyDummyPassword (password: string): Promise<void> {
  await verifyPassword(password, DUMMY_PHC_HASH)
}
