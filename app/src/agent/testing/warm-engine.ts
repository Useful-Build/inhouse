// A MockAgent starts loading its chat engine in the background from its constructor. A test file that makes one and
// never awaits that load can finish first: the load then reaches for its next module after Vitest has torn the file's
// environment down, and the run fails with "Cannot load ... after the environment was torn down" though every test
// passed. Await this once at the top of such a file, after the mock is imported: the engine's modules are then loaded,
// so every later instance's load is served from the module cache before the file can end, and every scenario's data
// (the scenes' chunk and the Library's files included) is there.
export const warmMockEngine = async (): Promise<void> => {
  await Promise.all([import('../mock-chat'), import('../traces'), import('../mock-data').then(m => Promise.all([m.scenesReady, m.libraryReady]))])
}
