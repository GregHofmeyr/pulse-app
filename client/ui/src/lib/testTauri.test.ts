import { describe, expect, it } from 'vitest'
import { strictApi } from './testTauri'

describe('strictApi', () => {
  it('passes mocked functions through and names an unmocked one', () => {
    const api = strictApi({ uiLog: () => 'ok' })
    expect(api.uiLog()).toBe('ok')
    expect(() => (api as Record<string, unknown>).micSampleSaved).toThrow('lib/tauri mock: api.micSampleSaved is not mocked')
  })

  it('is not mistaken for a promise', async () => {
    const api = strictApi({})
    expect(await Promise.resolve(api)).toBe(api)
  })
})
