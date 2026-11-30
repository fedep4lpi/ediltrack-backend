import { type FastifyPluginAsyncTypebox } from '@fastify/type-provider-typebox'

const operaioRoutes: FastifyPluginAsyncTypebox = async (fastify): Promise<void> => {
  fastify.get('/', async (request) => {
    return {
      area: 'operaio',
      user: request.user
    }
  })
}

export default operaioRoutes
