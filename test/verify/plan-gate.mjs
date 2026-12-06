/**
 * Спека 023, FR-002, AC-003 и AC-004: гейт Г1 не одобряет объём без плана.
 *
 * `/dspec build` на спеке без слайсов не пишет `approvedAt` и не переводит
 * стадию в `working`: он называет недостающий `tasks.md` и оставляет спеку в
 * `draft`. Одобрение объёма, которого нельзя реализовать, не записывается.
 * Полный план (`writePlan`) одобряется как раньше — Г1 на месте, а не выключен.
 */

import assert from 'node:assert/strict'
import { readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'

import { deriveStage, readSpecState } from '../../lib/state.js'
import { commandHost, workspaceWithSpec, writePlan } from './accept-stale.mjs'
import { GOOD_SPEC } from './checks.mjs'

/** Указатель сессии: `build` ищет активную спеку в общем `.dspec/state.json`. */
async function pointSession(dir, spec = '001-demo') {
  await writeFile(path.join(dir, '.dspec', 'state.json'), JSON.stringify({ spec, session: { id: 's1', name: 'S' } }))
}

/** Состояние спеки на диске, без кеша модуля: ровно то, что прочтёт следующий прогон. */
async function stateOnDisk(specDir) {
  return JSON.parse(await readFile(path.join(specDir, 'state.json'), 'utf8'))
}

/**
 * Набор тестов: отказ build без плана и одобрение на полном плане.
 * @param {{ test: (label: string, fn: () => unknown) => Promise<void> }} ctx
 */
export async function run({ test }) {
  await test('AC-003/FR-002: build без tasks.md остаётся draft и не одобряет объём', async () => {
    const { dir, specDir } = await workspaceWithSpec('dspec-023-noplan-')
    try {
      // Только спека и одно состояние: плана нет ни файлом, ни слайсом.
      await writeFile(path.join(specDir, 'functional-spec.md'), GOOD_SPEC)
      await writeFile(path.join(specDir, 'state.json'), JSON.stringify({ createdAt: '2026-12-06T09:00:00.000Z' }))
      assert.equal(await deriveStage(specDir, {}), 'draft', 'спека без плана не в draft')
      await pointSession(dir)
      const host = commandHost()
      const blocked = await host.run(dir, 'build')
      // Ответ — отказ, и он называет именно план: без него нечего реализовывать.
      assert.equal(blocked.kind, 'error', String(blocked.text))
      assert.match(blocked.text, /tasks\.md/, blocked.text)
      // Работ не доставлено: объём не одобрен, реализовывать нечего.
      assert.equal(host.delivered.length, 0, 'работы начались без плана')
      // На диске спеки нет ни даты одобрения, ни отпечатка объёма — ни ключом,
      // ни полем: `readSpecState` читает тот же файл, но с нормализацией стадии.
      const disk = await stateOnDisk(specDir)
      const saved = await readSpecState(specDir)
      for (const state of [disk, saved]) {
        assert.equal('approvedAt' in state, false, `approvedAt записан: ${JSON.stringify(state)}`)
        assert.equal('approvalHash' in state, false, `approvalHash записан: ${JSON.stringify(state)}`)
      }
      assert.equal(disk.createdAt, '2026-12-06T09:00:00.000Z', 'состояние спеки переписано отказом')
      // И стадия после отказа — всё ещё draft.
      assert.equal(await deriveStage(specDir, await readSpecState(specDir)), 'draft', `стадия: ${JSON.stringify(disk)}`)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  await test('AC-004: build на полном плане одобряет объём и уходит в working', async () => {
    const { dir, specDir } = await workspaceWithSpec('dspec-023-plan-')
    try {
      await writePlan(specDir)
      assert.equal(await deriveStage(specDir, {}), 'ready', 'полный план не готов к Г1')
      await pointSession(dir)
      const host = commandHost()
      const approved = await host.run(dir, 'build')
      assert.equal(approved.kind, 'success', String(approved.text))
      // Одобрение записано в состояние спеки: дата и отпечаток — строки.
      const state = await readSpecState(specDir)
      assert.equal(typeof state.approvedAt, 'string', `approvedAt: ${JSON.stringify(state)}`)
      assert.equal(typeof state.approvalHash, 'string', `approvalHash: ${JSON.stringify(state)}`)
      assert.ok(state.approvedAt.length > 0, 'approvedAt пустой')
      assert.ok(state.approvalHash.length > 0, 'approvalHash пустой')
      assert.equal(await deriveStage(specDir, state), 'working', `стадия: ${JSON.stringify(state)}`)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  await test('FR-002: техрешение без tasks.md — тоже отказ, а не одобрение', async () => {
    const { dir, specDir } = await workspaceWithSpec('dspec-023-notasks-')
    try {
      // План наполовину: техрешение есть, слайсов нет — объём не реализуем.
      await writeFile(path.join(specDir, 'functional-spec.md'), GOOD_SPEC)
      await writeFile(path.join(specDir, 'technical-considerations.md'), '# Техрешение\n')
      await writeFile(path.join(specDir, 'state.json'), JSON.stringify({ createdAt: '2026-12-06T09:00:00.000Z' }))
      await pointSession(dir)
      const host = commandHost()
      const blocked = await host.run(dir, 'build')
      assert.equal(blocked.kind, 'error', String(blocked.text))
      assert.match(blocked.text, /tasks\.md/, blocked.text)
      // Техрешения не хватило, чтобы начать работы.
      assert.equal(host.delivered.length, 0, 'работы начались без tasks.md')
      const disk = await stateOnDisk(specDir)
      assert.equal('approvedAt' in disk, false, `approvedAt записан: ${JSON.stringify(disk)}`)
      assert.equal('approvalHash' in disk, false, `approvalHash записан: ${JSON.stringify(disk)}`)
      assert.equal(await deriveStage(specDir, await readSpecState(specDir)), 'draft', `стадия: ${JSON.stringify(disk)}`)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
}
