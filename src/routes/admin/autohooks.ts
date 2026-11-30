import { type FastifyPluginAsync } from 'fastify'

const adminAutohooks: FastifyPluginAsync = async (fastify): Promise<void> => {
  fastify.addHook('preHandler', fastify.requireAdmin)
}

export default adminAutohooks
