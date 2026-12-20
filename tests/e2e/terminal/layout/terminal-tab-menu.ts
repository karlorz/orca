import { expect } from '@stablyai/playwright-test'
import type { Locator, Page } from '@stablyai/playwright-test'
import { getActiveTabId } from '../../desktop/renderer-probes/store'

export const SORTABLE_TAB = '[data-testid="sortable-tab"]'

// Scope + to the active group: hidden worktrees keep extra strips mounted; the legacy titlebar has none.
async function activeTabBarRoot(page: Page, requireActiveStrip = false): Promise<Locator> {
  const identity = await page.evaluate(() => {
    const state = window.__store?.getState()
    const worktreeId = state?.activeWorktreeId ?? null
    const groupIds = worktreeId
      ? (state?.groupsByWorktree?.[worktreeId] ?? []).map((group) => group.id)
      : []
    return {
      worktreeId,
      groupId: worktreeId
        ? (state?.activeGroupIdByWorktree?.[worktreeId] ?? groupIds[0] ?? null)
        : null,
      groupIds,
      mountedStrips: Array.from(document.querySelectorAll('[data-tab-group-strip-id]')).map(
        (strip) => ({
          groupId: strip.getAttribute('data-tab-group-strip-id'),
          worktreeId: strip.getAttribute('data-worktree-id')
        })
      )
    }
  })
  if (identity.groupId && identity.worktreeId) {
    const strip = page.locator(
      `[data-tab-group-strip-id=${JSON.stringify(identity.groupId)}][data-worktree-id=${JSON.stringify(identity.worktreeId)}]`
    )
    if ((await strip.count()) > 0) {
      return strip
    }
  }
  if (requireActiveStrip) {
    throw new Error(`Active tab strip is not mounted: ${JSON.stringify(identity)}`)
  }
  return page.locator('body')
}

// Unforced so Playwright waits until + is visible, stable and topmost after agent/terminal re-renders.
export async function openNewTabMenu(page: Page, tabBar?: Locator): Promise<void> {
  const menu = page.getByRole('menu').first()
  await expect
    .poll(
      async () => {
        if (await menu.isVisible()) {
          return true
        }
        // Runtime setup can replace the active group; resolve its strip again on each attempt.
        const root = tabBar ?? (await activeTabBarRoot(page, true))
        try {
          await root.getByRole('button', { name: 'New tab' }).click({ timeout: 2_000 })
        } catch {
          return false
        }
        await menu.waitFor({ state: 'visible', timeout: 1_000 }).catch(() => {})
        return menu.isVisible()
      },
      { timeout: 30_000, intervals: [250, 500, 1_000] }
    )
    .toBe(true)
}

export async function createTerminalTabFromMenu(page: Page): Promise<string> {
  const tabBar = await activeTabBarRoot(page)
  const tabsBefore = await tabBar.locator(SORTABLE_TAB).count()
  const activeBefore = await getActiveTabId(page)

  await openNewTabMenu(page, tabBar)
  await page
    .getByRole('menu')
    .getByRole('button', { name: /New Terminal/i })
    .first()
    .click()

  await expect
    .poll(() => tabBar.locator(SORTABLE_TAB).count(), {
      timeout: 10_000,
      message: 'New Terminal did not render a new tab in the tab bar'
    })
    .toBe(tabsBefore + 1)

  await expect
    .poll(
      async () => {
        const current = await getActiveTabId(page)
        return Boolean(current && current !== activeBefore)
      },
      { timeout: 10_000, message: 'New Terminal did not become the active tab' }
    )
    .toBe(true)

  const tabId = await getActiveTabId(page)
  if (!tabId) {
    throw new Error('New Terminal tab id was unavailable after creation')
  }
  return tabId
}
