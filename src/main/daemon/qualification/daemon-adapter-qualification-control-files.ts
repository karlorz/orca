import { constants } from 'node:fs'
import { mkdir, open, rename } from 'node:fs/promises'
import type { FileHandle } from 'node:fs/promises'
import type { ControlPlan } from './daemon-adapter-qualification-control-plan'
import type { ControlBudget } from './daemon-adapter-qualification-control-budget'
import { preflightControlAccount, preflightControlArtifacts } from './daemon-adapter-qualification-control-artifacts'
import { controlIoError, protectedControlPath } from './daemon-adapter-qualification-control-io'
import { controlJournalLine, controlReceiptBytes, type ControlDetail, type ControlReceipt, type ControlState } from './daemon-adapter-qualification-control-report'

export type ControlEvidence = {
  append(state: ControlState, detail?: ControlDetail): Promise<void>
  checkpoint(receipt: ControlReceipt): Promise<void>
  finalize(receipt: ControlReceipt): Promise<void>
}

export async function preflightControlFiles(plan: ControlPlan, budget: ControlBudget): Promise<void> {
  if (process.platform !== 'linux' || process.getuid?.() !== 0 || process.geteuid?.() !== 0) {
    controlIoError()
  }
  await preflightControlAccount(plan, budget)
  await preflightControlArtifacts(plan, budget)
  await protectedControlPath('/var/lib/orca-qualification-156/evidence', true, budget)
}

async function writeAll(file: FileHandle, bytes: Buffer, budget: ControlBudget): Promise<void> {
  let offset = 0
  while (offset < bytes.length) {
    budget.check()
    const result = await budget.within(file.write(bytes, offset, bytes.length - offset, null))
    if (result.bytesWritten <= 0) {
      controlIoError()
    }
    offset += result.bytesWritten
  }
  await budget.within(file.sync())
}

async function syncDirectory(path: string, budget: ControlBudget): Promise<void> {
  const dir = await budget.within(open(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW))
  try {
    await budget.within(dir.sync())
  } finally {
    await dir.close()
  }
}

export async function reserveControlEvidence(plan: ControlPlan, budget: ControlBudget): Promise<ControlEvidence> {
  const parent = '/var/lib/orca-qualification-156/evidence'
  await protectedControlPath(parent, true, budget)
  budget.check()
  await budget.within(mkdir(plan.evidenceDirectory, { mode: 0o700 }))
  await protectedControlPath(plan.evidenceDirectory, true, budget)
  await syncDirectory(parent, budget)
  const flags = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW | constants.O_NONBLOCK
  let total = 0
  let finalized = false
  let checkpoint = 0
  const charge = (bytes: Buffer) => {
    total += bytes.byteLength
    if (total > 1_048_576) {
      controlIoError()
    }
  }
  const journal = `${plan.evidenceDirectory}/journal.jsonl`
  const initial = await budget.within(open(journal, flags, 0o600))
  try {
    await budget.within(initial.sync())
  } finally {
    await initial.close()
  }
  await syncDirectory(plan.evidenceDirectory, budget)
  return {
    async append(state, detail) {
      if (finalized) {
        controlIoError()
      }
      await protectedControlPath(plan.evidenceDirectory, true, budget)
      const bytes = controlJournalLine(state, detail)
      charge(bytes)
      budget.check()
      const file = await budget.within(open(journal, constants.O_WRONLY | constants.O_APPEND | constants.O_NOFOLLOW | constants.O_NONBLOCK))
      try {
        const stat = await budget.within(file.stat())
        if (!stat.isFile() || stat.uid !== 0 || (stat.mode & 0o077) || stat.size + bytes.byteLength > 1_048_576) {
          controlIoError()
        }
        await writeAll(file, bytes, budget)
      } finally {
        await file.close()
      }
    },
    async checkpoint(receipt) {
      if (finalized || ++checkpoint > 8) {
        controlIoError()
      }
      const bytes = controlReceiptBytes(plan, receipt)
      charge(bytes)
      await protectedControlPath(plan.evidenceDirectory, true, budget)
      budget.check()
      const file = await budget.within(open(`${plan.evidenceDirectory}/observation-${checkpoint}.json`, flags, 0o600))
      try {
        await writeAll(file, bytes, budget)
      } finally {
        await file.close()
      }
      await syncDirectory(plan.evidenceDirectory, budget)
    },
    async finalize(receipt) {
      if (finalized) {
        controlIoError()
      }
      await protectedControlPath(plan.evidenceDirectory, true, budget)
      const bytes = controlReceiptBytes(plan, receipt)
      charge(bytes)
      budget.check()
      const path = `${plan.evidenceDirectory}/receipt.pending`
      const file = await budget.within(open(path, flags, 0o600))
      try {
        await writeAll(file, bytes, budget)
      } finally {
        await file.close()
      }
      budget.check()
      await budget.within(rename(path, `${plan.evidenceDirectory}/receipt.json`))
      await syncDirectory(plan.evidenceDirectory, budget)
      finalized = true
    }
  }
}
