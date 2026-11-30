import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { AvailableCommandSchema, type AvailableCommand } from '../generated/acp-protocol.generated'
import { AcpRpcError } from '../transport/acp-errors'

const commandsReplySchema = lazyZodSchema(() =>
  z.looseObject({ commands: z.array(AvailableCommandSchema) })
)

const METHOD_NOT_FOUND = -32601

/** Grok's session-free catalog for a folder: built-ins, user and plugin skills, and workflows. */
export async function readGrokCommandCatalog(
  connection: { requestSessionFreeExtension(method: string, params: unknown): Promise<unknown> },
  cwd: string
): Promise<AvailableCommand[]> {
  const params = { cwd }
  let reply: unknown
  try {
    reply = await connection.requestSessionFreeExtension('x.ai/commands/list', params)
  } catch (error) {
    // Some releases only register the underscore spelling of an extension.
    if (!(error instanceof AcpRpcError) || error.code !== METHOD_NOT_FOUND) {
      throw error
    }
    reply = await connection.requestSessionFreeExtension('_x.ai/commands/list', params)
  }
  const parsed = commandsReplySchema.safeParse(reply)
  if (!parsed.success) {
    throw new Error('grok did not list its commands')
  }
  return parsed.data.commands
}
