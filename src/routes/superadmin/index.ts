import { type FastifyPluginAsyncTypebox } from '@fastify/type-provider-typebox'

const superadminRoutes: FastifyPluginAsyncTypebox = async (fastify): Promise<void> => {
  fastify.get('/', async (request) => {
    return {
      area: 'superadmin',
      user: request.user
    }
  })
}

export default superadminRoutes
