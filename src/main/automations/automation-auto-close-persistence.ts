import type { AutomationRunTerminalAutoClose } from '../../shared/automations/history/automation-run'
import { terminalTimerKey } from './automation-run-terminal-auto-close'

const PERSIST_ATTEMPTS = 3

export class AutomationAutoClosePersistence {
  private chain: Promise<boolean> = Promise.resolve(true)

  constructor(
    private readonly persist: () => Promise<void>,
    private readonly failed: Set<string>,
    private readonly readTerminal: (paneKey: string) => AutomationRunTerminalAutoClose | undefined
  ) {}

  async terminal(paneKey: string): Promise<boolean> {
    const key = terminalTimerKey(paneKey)
    const lifecycle = this.readTerminal(paneKey)
    this.failed.add(key)
    const saved = await this.enqueue()
    if (!saved) {
      this.failed.add(key)
    } else if (this.readTerminal(paneKey) === lifecycle) {
      this.failed.delete(key)
    }
    return saved
  }

  chat(sessionId: string): Promise<boolean> {
    return this.enqueue(sessionId)
  }

  private enqueue(sessionId?: string): Promise<boolean> {
    this.chain = this.chain.then(
      () => this.flush(sessionId),
      () => this.flush(sessionId)
    )
    return this.chain
  }

  private async flush(sessionId?: string): Promise<boolean> {
    for (let attempt = 0; attempt < PERSIST_ATTEMPTS; attempt += 1) {
      try {
        await this.persist()
        if (sessionId) {
          this.failed.delete(sessionId)
        }
        return true
      } catch (error) {
        console.warn('[automations] could not persist run chat auto-close:', error)
      }
    }
    if (sessionId) {
      this.failed.add(sessionId)
    }
    return false
  }
}
