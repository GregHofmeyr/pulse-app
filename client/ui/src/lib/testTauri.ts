// Tests only (#795): a `lib/tauri` api mock that throws a clear error when code reaches for a function the test didn't
// mock, instead of an `undefined is not a function` somewhere deep (which, inside an error boundary's fallback, used
// to spin the worker forever). Use it inside a `vi.mock('../lib/tauri', …)` factory:
//   vi.mock('../lib/tauri', async () => ({ api: (await import('../lib/testTauri')).strictApi({ uiLog }), errorText: String }))

// Looked up by Vitest, Svelte, promises and the like without meaning to call anything.
const PASS_THROUGH = new Set(['then', 'toJSON', 'constructor', 'asymmetricMatch', 'nodeType', '$$typeof'])

export function strictApi<T extends object>(fns: T): T {
  return new Proxy(fns, {
    get(target, key, receiver) {
      if (typeof key === 'symbol' || key in target || PASS_THROUGH.has(key)) return Reflect.get(target, key, receiver)
      throw new Error(`lib/tauri mock: api.${key} is not mocked (add it to this test's strictApi({...}))`)
    },
  })
}
