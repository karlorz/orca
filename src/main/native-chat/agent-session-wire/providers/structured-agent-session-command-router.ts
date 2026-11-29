import type { StructuredAgentSessionAtRestCommands } from '../options/structured-agent-session-at-rest-commands'
import type { StructuredAgentRegistry } from './structured-agent-registry'

export function routeAtRestCommands(
  agents: StructuredAgentRegistry
): StructuredAgentSessionAtRestCommands {
  return {
    read: (record) => agents.registration(record.provider)?.adapter.atRestCommands?.read(record),
    snapshot: (record) =>
      agents.registration(record.provider)?.adapter.atRestCommands?.snapshot?.(record) ?? {
        commandsPending: false
      },
    settled: async (record, budgetMs, independent) => {
      const source = agents.registration(record.provider)?.adapter.atRestCommands
      return source?.settled ? source.settled(record, budgetMs, independent) : source?.read(record)
    },
    onChange: (listener) => {
      const stops = agents
        .registrations()
        .flatMap(({ adapter }) =>
          adapter.atRestCommands ? [adapter.atRestCommands.onChange(listener)] : []
        )
      return () => stops.forEach((stop) => stop())
    }
  }
}
