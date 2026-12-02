// Drift guard: the logic mirrored into process-issue must equal src/utils/transcriptFix.ts (minus its header line).
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8').replace(/\r\n/g, '\n')

describe('transcriptFix mirror', () => {
  it('process-issue mirror equals the src file', () => {
    const src = read('../../../src/utils/transcriptFix.ts')
    const fn = read('../process-issue/index.ts')
    const begin = '// --- BEGIN mirror of src/utils/transcriptFix.ts ---\n'
    const end = '\n// --- END mirror ---'
    const a = fn.indexOf(begin), b = fn.indexOf(end)
    expect(a).toBeGreaterThan(-1)
    expect(b).toBeGreaterThan(a)
    const block = fn.slice(a + begin.length, b)
    const body = src.slice(src.indexOf('\n') + 1)
    expect(block.trimEnd()).toBe(body.trimEnd())
  })
})
