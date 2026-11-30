import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it } from 'vitest'
import { readAssignmentInventorySnapshot } from '../assignment/assignment-inventory-snapshot.js'
import { openRelayDatabase } from './database.js'

it('upgrades saved SQLite admission and rehome state without losing rows on reopen', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'orca-relay-migration-'))
  try {
    const initial = await openRelayDatabase({ dataDir })
    try {
      await initial.query(
        `INSERT INTO relay_cell_admission (cell_id, admission_state, updated_at)
         VALUES (?, ?, ?)`,
        ['saved-cell', 'general', 123]
      )
    } finally {
      await initial.close()
    }

    // Restore the table shape from before these nullable columns were introduced.
    const legacy = new DatabaseSync(join(dataDir, 'orca-relay.sqlite'))
    try {
      legacy.exec('ALTER TABLE relay_cell_admission DROP COLUMN roll_isolated_at')
      legacy.exec('ALTER TABLE relay_region_rehome_attempts DROP COLUMN abort_reason')
    } finally {
      legacy.close()
    }

    for (let opening = 0; opening < 2; opening++) {
      const migrated = await openRelayDatabase({ dataDir })
      try {
        expect(
          await migrated.query(
            `SELECT cell_id, admission_state, updated_at, roll_isolated_at
             FROM relay_cell_admission`
          )
        ).toEqual([
          {
            cell_id: 'saved-cell',
            admission_state: 'general',
            updated_at: 123,
            roll_isolated_at: null
          }
        ])
        expect(await migrated.query('SELECT abort_reason FROM relay_region_rehome_attempts'))
          .toEqual([])
        expect((await readAssignmentInventorySnapshot(migrated, 1_000)).regionalRehomes.active)
          .toBe(0)
      } finally {
        await migrated.close()
      }
    }
  } finally {
    rmSync(dataDir, { recursive: true, force: true })
  }
})
