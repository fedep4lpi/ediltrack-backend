import { type FastifyPluginAsyncTypebox } from '@fastify/type-provider-typebox'

const adminRoutes: FastifyPluginAsyncTypebox = async (fastify): Promise<void> => {
  fastify.get('/', async (request) => {
    return {
      area: 'admin',
      user: request.user
    }
  })
}

export default adminRoutes
