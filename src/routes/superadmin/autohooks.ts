import { type FastifyPluginAsync } from 'fastify'

const superadminAutohooks: FastifyPluginAsync = async (fastify): Promise<void> => {
  fastify.addHook('preHandler', fastify.requireSuperadmin)
}

export default superadminAutohooks
