import { type FastifyPluginAsync } from 'fastify'

const operaioAutohooks: FastifyPluginAsync = async (fastify): Promise<void> => {
  fastify.addHook('preHandler', fastify.requireOperaio)
}

export default operaioAutohooks
