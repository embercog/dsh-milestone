import { describe, it, expect } from 'vitest'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')

function bundle(): string {
  execFileSync('node', ['build-client.mjs'], { cwd: root, stdio: 'pipe' })
  return readFileSync(resolve(root, 'dist/client.js'), 'utf8')
}

describe('client bundle', () => {
  const source = bundle()

  it('registers through the host ModuleLoader', () => {
    expect(source).toContain('__ModuleLoader__.load')
    expect(source).toContain('id:"dsh-milestone"')
  })

  it('hits all three milestone routes', () => {
    expect(source).toContain('/api/milestone/overview')
    expect(source).toContain('/api/milestone/day')
    expect(source).toContain('/api/milestone/regenerate')
  })

  it('marks the plugin root and uses iife output', () => {
    expect(source).toContain('data-dsh-plugin')
    expect(source.startsWith('"use strict";(()=>{')).toBe(true)
  })

  it('registers the dictionary with the host locale service', () => {
    expect(source).toContain('dsh-milestone: dictionaries')
    expect(source).toContain('LocaleContext')
  })
})
