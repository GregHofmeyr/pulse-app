// Test helpers for the server switcher (#629): the servers live in a list under the Servers button, not as tabs.
import { flushSync } from 'svelte'

/** Opens the server list if it's shut. */
export function openServerList(): HTMLElement {
  if (!document.querySelector('.server-list')) {
    document.querySelector<HTMLButtonElement>('.tab.servers')!.click()
    flushSync()
  }
  return document.querySelector<HTMLElement>('.server-list')!
}

/** The server list's row for `name`, opening the list first; `Home` is the Home tab. */
export function serverRow(name: string): HTMLButtonElement {
  if (name === 'Home') return [...document.querySelectorAll<HTMLButtonElement>('nav .tab')].find((b) => b.textContent?.includes('Home'))!
  return [...openServerList().querySelectorAll<HTMLButtonElement>('[data-server]')].find((b) => b.textContent?.includes(name))!
}

/** The servers' names as the list shows them, opening it first. */
export const serverNames = (): string[] =>
  [...openServerList().querySelectorAll<HTMLElement>('[data-server] .name')].map((n) => n.textContent!.trim())
