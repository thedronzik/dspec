/**
 * Бюджет по собранному сообщению (спека 022, FR-002).
 *
 * Меряются байты UTF-8: собранное сообщение каждого этапа (plan, build,
 * verify, fix) против раздела `stages` в `bench/prompt-baseline.json`, сумма
 * каталога `prompts/` против `promptsTotal`, и свежесть пер-файловых
 * бюджетов того же baseline (расхождение с фактом больше 10 % — устарел).
 */

import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { buildFixMessage, buildStageMessage } from '../../lib/index.js'

const enc = new TextEncoder()

/** Корень репозитория: от него читаются prompts/ и bench/. */
const ROOT = fileURLToPath(new URL('../../', import.meta.url))

/** Фикстура сообщений: каталог 001-demo, тема 'Демо'. */
const FIXTURE = { specDir: 'context/spec/001-demo', topic: 'Демо', specsDir: 'context/spec' }

/** Длина строки в байтах UTF-8: единица бюджетов (не символы). */
const bytes = (text) => enc.encode(text).length

/**
 * Набор тестов: пределы этапов, сумма каталога и свежесть бюджетов.
 * @param {{ test: (label: string, fn: () => unknown) => Promise<void>, tmp: string }} ctx
 */
export async function run({ test }) {
  /** Разбор `bench/prompt-baseline.json`: пределы этапов и пер-файловые бюджеты. */
  const readBaseline = async () => JSON.parse(await readFile(path.join(ROOT, 'bench', 'prompt-baseline.json'), 'utf8'))

  /** Собранное сообщение этапа на фикстуре, в байтах UTF-8. */
  const stageBytes = async (stage, extra = {}) => {
    const message = stage === 'fix'
      ? await buildFixMessage({ specDir: FIXTURE.specDir, specsDir: FIXTURE.specsDir, crId: 'CR-001', note: FIXTURE.topic, ...extra })
      : await buildStageMessage({ ...FIXTURE, stage, ...extra })
    return bytes(message)
  }

  /** Сумма файлов `prompts/` в байтах UTF-8. */
  const promptsTotal = async () => {
    const dir = path.join(ROOT, 'prompts')
    let total = 0
    for (const name of await readdir(dir)) total += bytes(await readFile(path.join(dir, name), 'utf8'))
    return total
  }

  /** Запись реестра модулей с выключенным условием: файла нет на диске. */
  const offEntry = (name) => ({
    name,
    file: `${name}-нет-такого-файла.md`,
    position: 'tail',
    enabled: () => false,
  })

  await test('AC-005: собранное сообщение каждого этапа в пределах `stages`', async () => {
    const { stages } = await readBaseline()
    assert.ok(stages !== undefined, 'в baseline нет раздела stages')
    const over = []
    for (const stage of ['plan', 'build', 'verify', 'fix', 'opinion']) {
      const now = await stageBytes(stage)
      const limit = stages[stage]
      // Падение называет этап и число байт.
      if (limit === undefined) over.push(`этап ${stage}: нет предела в stages`)
      else if (now > limit) over.push(`этап ${stage}: ${now} байт > ${limit}`)
    }
    assert.deepEqual(over, [], `бюджет собранных сообщений превышен: ${over.join('; ')}`)
  })

  await test('AC-005: plan с request.md — в пределах stages.planRequest', async () => {
    const { stages } = await readBaseline()
    const message = await buildStageMessage({
      ...FIXTURE,
      stage: 'plan',
      topic: 'Задача Planfix 191213',
      requestFile: 'context/spec/001-demo/request.md',
    })
    const now = bytes(message)
    const limit = stages.planRequest ?? stages.plan
    assert.ok(now <= limit, `plan с request.md: ${now} байт > ${limit}`)
    // Модуль действительно подключён, а не просто уложился в бюджет.
    assert.match(message, /## Текст пользователя к задаче/)
  })

  await test('AC-004: выключенный модуль не меняет бюджет собранных сообщений', async () => {
    const { stages } = await readBaseline()
    const { MODULE_REGISTRY } = await import('../../lib/stage-message.js')
    const registry = [...MODULE_REGISTRY, offEntry('fixture-off')]
    for (const stage of ['plan', 'build', 'verify']) {
      const base = await stageBytes(stage)
      const withOff = await stageBytes(stage, { moduleRegistry: registry })
      assert.equal(withOff, base, `${stage}: выключенный модуль изменил байты`)
      assert.ok(base <= stages[stage], `${stage}: ${base} байт > ${stages[stage]}`)
    }
  })

  await test('AC-006: сумма каталога prompts/ не больше предела, отдельной строкой', async () => {
    const { promptsTotal: limit = 40000 } = await readBaseline()
    const total = await promptsTotal()
    // Сумма — отдельная проверка: по ней видно и число, и предел.
    assert.ok(total > 0)
    assert.ok(total <= limit, `сумма prompts/ ${total} байт > ${limit}`)
  })

  await test('AC-007: пер-файловые бюджеты baseline не устарели (расхождение ≤10 %)', async () => {
    const { budget } = await readBaseline()
    assert.ok(budget !== undefined, 'в baseline нет пер-файловых бюджетов')
    const stale = []
    for (const [file, expected] of Object.entries(budget)) {
      const now = bytes(await readFile(path.join(ROOT, file), 'utf8'))
      // Минимальная середина: расхождение в обе стороны считается одинаково.
      const diff = Math.abs(now - expected) / ((now + expected) / 2)
      if (diff > 0.1) stale.push(`${file}: бюджет ${expected}, факт ${now} (${Math.round(diff * 100)} %)`)
    }
    assert.deepEqual(stale, [], `устаревшие пер-файловые бюджеты: ${stale.join('; ')}`)
  })
}
