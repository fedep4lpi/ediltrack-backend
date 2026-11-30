import fp from 'fastify-plugin'
import cookie from '@fastify/cookie'

/**
 * Registers cookie parsing and serialization support via @fastify/cookie.
 *
 * @see https://github.com/fastify/fastify-cookie
 */
export default fp(
  async (fastify) => {
    await fastify.register(cookie)
  },
  { name: 'cookie' }
)
