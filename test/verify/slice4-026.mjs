/**
 * Спека 026, Slice 4 (FR-004): задачи `[-]` считаются закрытыми (38/38, 10/10),
 * принятая спека остаётся done после перечитывания, advisory-риски не блокируют.
 */
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { progress } from '../../lib/progress.js'
import { progressLine } from '../../lib/progress-line.js'
import { deriveStage, writeSpecState } from '../../lib/state.js'
import { GOOD_SPEC } from './checks.mjs'

/** 10 слайсов, 38 задач: 27 `[x]` и 11 `[-]` — сценарий 187314-gift-certificate-accounting. */
function fixtureTasks() {
  const lines = []
  let tasks = 0
  for (let slice = 1; slice <= 10; slice += 1) {
    lines.push(`- [x] **Slice ${slice}: результат ${slice} [FR-001]**`)
    const count = [4, 4, 4, 4, 4, 4, 4, 4, 4, 2][slice - 1]
    for (let index = 0; index < count; index += 1) {
      tasks += 1
      const flag = tasks <= 27 ? 'x' : '-'
      lines.push(`  - [${flag}] T-${String(tasks).padStart(3, '0')} — задача и тест ${tasks} [Agent: reviewer]`)
    }
  }
  return lines.join('\n')
}

export async function run({ test }) {
  await test('FR-004: 27 [x] + 11 [-] = задачи 38/38, слайсы 10/10', () => {
    const counts = progress(fixtureTasks())
    assert.deepEqual(counts, {
      slicesDone: 10,
      slicesTotal: 10,
      tasksDone: 38,
      tasksTotal: 38,
      currentTask: null,
    })
  })

  await test('FR-004: принятая спека остаётся done, прогресс не падает до 25/38', async () => {
    const workspace = await mkdtemp(path.join(os.tmpdir(), 'dspec-026-slice4-'))
    try {
      const specDir = path.join(workspace, 'context', 'spec', '001-demo')
      await mkdir(specDir, { recursive: true })
      await writeFile(path.join(specDir, 'functional-spec.md'), GOOD_SPEC)
      await writeFile(path.join(specDir, 'technical-considerations.md'), '# tech\n')
      await writeFile(path.join(specDir, 'tasks.md'), fixtureTasks())
      await writeSpecState(specDir, { stage: 'done', acceptedAt: '2026-12-07T10:00:00.000Z' })
      const saved = JSON.parse(await readFile(path.join(specDir, 'state.json'), 'utf8'))
      assert.equal(await deriveStage(specDir, saved), 'done')
      assert.equal(await deriveStage(specDir, saved), 'done', 'повторное чтение не понизило стадию')
      const line = await progressLine({ workspace, specDir: 'context/spec/001-demo', specText: GOOD_SPEC })
      assert.match(line, /слайсы 10\/10/)
      assert.match(line, /задачи 38\/38/)
      assert.doesNotMatch(line, /25\/38/)
    } finally {
      await rm(workspace, { recursive: true, force: true })
    }
  })

  await test('FR-004: advisory-риски не блокируют — правило есть в промптах', async () => {
    for (const name of ['_kernel.md', 'build.md', 'verify.md']) {
      const text = await readFile(new URL(`../../prompts/${name}`, import.meta.url), 'utf8')
      assert.match(text, /advisory-риски/iu, `${name}: нет правила про advisory-риски`)
      assert.match(text, /не блокиру|не блокируют/iu, `${name}: нет запрета блокировать из-за advisory`)
    }
  })
}
