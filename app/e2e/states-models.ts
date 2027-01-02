// The states of Settings, Models, in the order STATES lists them.
import { expect } from '@playwright/test'
import type { UiState } from './states.js'
import { pointerAway } from './support/pointer.js'

export const MODELS_STATES: UiState[] = [
  {
    // Models: every model but Smart turned off (an off switch in both themes), and Smart's locked switch with its reason
    // in a tooltip, reached by keyboard and fully shown.
    name: 'act-settings-models', scenario: 'Normal', hash: '#/settings/team-modes', ready: 'Models', a11y: true,
    act: async page => {
      // On a phone team settings are read-only text (D4): the shot is the page as it opens.
      if (await page.getByRole('button', { name: 'Menu' }).isVisible()) return
      for (const name of ['Expert', 'Fast']) {
        const other = page.getByRole('switch', { name, exact: true })
        await other.click()
        await expect(other).not.toBeChecked()
      }
      await pointerAway(page)
      await page.getByRole('button', { name: /^Model and thinking for Smart/ }).focus()
      await page.keyboard.press('Shift+Tab')
      await expect(page.getByRole('switch', { name: 'Smart', exact: true })).toBeFocused()
      await expect(page.getByRole('tooltip').filter({ hasText: 'One model has to stay on' }).first()).toBeVisible()
    },
  },
  // Models as it opens: Smart is the default.
  { name: 'settings-models', scenario: 'Normal', hash: '#/settings/team-modes', ready: 'Models', a11y: true },
  {
    // Another default: the ring, the card's word and the line over the cards have moved to it.
    name: 'act-settings-models-default', scenario: 'Normal', hash: '#/settings/team-modes', ready: 'Models',
    act: async page => {
      // On a phone team settings are read-only text (D4).
      if (await page.getByRole('button', { name: 'Menu' }).isVisible()) return
      const expert = page.getByRole('button', { name: 'Make default: Expert', exact: true })
      await expert.click()
      await expect(expert).toHaveAttribute('aria-pressed', 'true')
      await page.evaluate(() => { if (document.activeElement instanceof HTMLElement) document.activeElement.blur() })
      await pointerAway(page)
    },
  },
  {
    // A mode's one menu: its model, then how hard it thinks as five bars.
    name: 'pop-settings-mode-menu', scenario: 'Normal', hash: '#/settings/team-modes', ready: 'Models', a11y: true,
    act: async page => {
      if (await page.getByRole('button', { name: 'Menu' }).isVisible()) return
      await page.getByRole('button', { name: /^Model and thinking for Smart/ }).click()
      await expect(page.getByRole('menu', { name: 'Model and thinking for Smart' })).toBeVisible()
      await pointerAway(page)
    },
  },
  {
    // The end of the image models, with "Make default" on the row the keyboard is in.
    name: 'act-settings-models-images', scenario: 'Normal', hash: '#/settings/team-modes', ready: 'Models', a11y: true,
    act: async page => {
      if (await page.getByRole('button', { name: 'Menu' }).isVisible()) return
      await page.locator('[data-settings-content]').evaluate(el => { el.scrollTop = el.scrollHeight })
      const button = page.getByRole('button', { name: 'Make default: Muse Image 2.0', exact: true })
      await page.getByRole('combobox', { name: /^Default image model/ }).focus()
      await page.keyboard.press('Tab')
      await expect(button).toBeFocused()
      await expect(button).toHaveCSS('opacity', '1')
    },
  },
  {
    // Turning the default model off: the question asks which one takes over, over the page with every model on.
    name: 'pop-settings-default-model', scenario: 'Normal', hash: '#/settings/team-modes', ready: 'Models', a11y: true,
    act: async page => {
      // On a phone team settings are read-only text (D4).
      if (await page.getByRole('button', { name: 'Menu' }).isVisible()) return
      await page.getByRole('switch', { name: 'Smart', exact: true }).click()
      await expect(page.getByRole('dialog', { name: 'Turn off Smart?' }).getByRole('radio', { name: 'Fast', exact: true })).toBeChecked()
      await pointerAway(page)
    },
  },
]
