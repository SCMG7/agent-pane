import { expect, test } from 'claude-code/testing'

import { judgePrompt, parseDone, parsePlan } from '../hooks/plan'

test('a summary reply is read through fences and prose, tidied and capped', () => {
  const p = parsePlan('Sure! ```json\n{"summary": "Banner and icons.", "tasks": ["Add the banner.", "  Fix   the icons "]}\n```')
  expect(p?.summary).toBe('Banner and icons')
  expect(p?.items.map(i => i.text).join('|')).toBe('Add the banner|Fix the icons')
  expect(p?.items.every(i => !i.done)).toBe(true)
  expect(parsePlan('no json here')).toBe(null)
  expect(parsePlan('{"summary": "", "tasks": []}')).toBe(null)
  // No task list: the summary is the one task.
  expect(parsePlan('{"summary": "Explain the build"}')?.items.map(i => i.text).join('|')).toBe('Explain the build')
  // Never more than the section shows.
  const many = parsePlan(JSON.stringify({ summary: 's', tasks: Array.from({ length: 12 }, (_, i) => `task ${i}`) }))
  expect(many?.items.length).toBe(8)
})

test('a judge reply yields the finished task numbers within range, each once', () => {
  expect(parseDone('{"done": [2, 2, "1", 9, 0]}', 3)?.join(',')).toBe('2,1')
  expect(parseDone('{"done": []}', 3)?.length).toBe(0)
  expect(parseDone('{"finished": [1]}', 3)).toBe(null)
  expect(parseDone('nope', 3)).toBe(null)
})

test('the judge prompt carries the tasks, the latest progress and the answer', () => {
  const items = [
    { text: 'Add the banner', done: true },
    { text: 'Fix the icons', done: false },
  ]
  const text = judgePrompt(items, ['Read: hooks/theme.ts', 'Edit: hooks/theme.ts'], 'Icons fixed')
  expect(text).toContain('1. Add the banner (done)')
  expect(text).toContain('2. Fix the icons')
  expect(text).toContain('- Edit: hooks/theme.ts')
  expect(text).toContain('Icons fixed')
  expect(judgePrompt(items, [], null)).toContain('still working')
  // Only the latest progress that fits goes in.
  const long = judgePrompt(items, Array.from({ length: 400 }, (_, i) => `step ${i} ${'x'.repeat(40)}`), null)
  expect(long).toContain('step 399')
  expect(long).not.toContain('step 0 ')
})
