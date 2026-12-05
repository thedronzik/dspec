/**
 * Настройки и починка: таблица, мастер, repair и PROJECT.md.
 * settingsTable, wizardKeyOptions, applyAnswer, repair* и свежесть PROJECT.md.
 */

import assert from 'node:assert/strict'
import { utimesSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { artifactsHash, parseSettingsArg, settingsText } from '../../lib/index.js'
import { projectFile, projectState } from '../../lib/project.js'
import { repairChoice, repairPrompt, repairQuestions, repairText } from '../../lib/repair.js'
import { applyAnswer, settingsTable, wizardKeyOptions, wizardValueOptions } from '../../lib/settings.js'

async function projectCase(prefix, body) {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix))
  try {
    await mkdir(path.join(dir, 'context', 'spec'), { recursive: true })
    await body(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

/**
 * Набор тестов: settingsTable, wizardKeyOptions, applyAnswer, repair* и свежесть PROJECT.md.
 * @param {{ test: (label: string, fn: () => unknown) => Promise<void>, tmp: string }} ctx
 */
export async function run({ test, tmp }) {
  await test('settingsTable: 9 строк с вариантами и смыслом', () => {
    const table = settingsTable({
      evidence: 'required',
      review: 'advisory',
      reviewMinSlices: 5,
      slicesPerRun: 0,
      regressionSlice: false,
      batching: 'slice',
      projectMaxLines: 60,
      projectMaxBytes: 6144,
      orchestrator: { reasoningEffort: 'high' },
    })
    const rows = table.split('\n').filter((line) => line.startsWith('| ') && !line.includes('---'))
    assert.equal(rows.length, 10, 'заголовок и 9 настроек')
    assert.ok(table.split('\n').length <= 30)
  })

  await test('мастер настроек: варианты ключа и значения, применение', () => {
    const config = { review: 'advisory', projectMaxLines: 60 }
    const keys = wizardKeyOptions(config)
    assert.equal(keys.length, 10, '9 ключей и «ничего не менять»')
    assert.ok(keys.some((option) => option.label === 'ничего не менять'))
    assert.ok(keys.find((option) => option.label === 'review').description.includes('advisory'))

    const values = wizardValueOptions(config, 'review')
    assert.ok(values.some((option) => option.label === 'advisory (текущее)'))
    assert.ok(values.some((option) => option.label === 'blocking'))

    const applied = applyAnswer(config, 'review', 'blocking')
    assert.equal(applied.key, 'review')
    assert.equal(applied.before, 'advisory')
    assert.equal(applied.after, 'blocking')
    assert.equal(applied.patch.review, 'blocking')
    assert.ok(applyAnswer(config, 'review', 'bad').error !== undefined)
  })

  await test('M4: parseSettingsArg', () => {  assert.equal(parseSettingsArg('').mode, 'show')
    assert.equal(parseSettingsArg('review=blocking').patch.review, 'blocking')
    assert.equal(parseSettingsArg('slicesPerRun=1').patch.slicesPerRun, 1)
    assert.equal(parseSettingsArg('batching=all').patch.batching, 'all')
    assert.equal(parseSettingsArg('reviewMinSlices=3').patch.reviewMinSlices, 3)
    assert.ok(parseSettingsArg('batching=parallel').error !== undefined)
    assert.ok(parseSettingsArg('reviewMinSlices=-1').error !== undefined)
    assert.ok(parseSettingsArg('autopilot.maxStages=7').error !== undefined, 'автопилот удалён — ключ должен отвергаться')
    assert.equal(parseSettingsArg('regressionSlice=true').patch.regressionSlice, true)
    assert.ok(parseSettingsArg('review=bad').error !== undefined)
    assert.ok(parseSettingsArg('unknown=1').error !== undefined)
    assert.ok(parseSettingsArg('slicesPerRun=-1').error !== undefined)
  })

  await test('M4: settingsText печатает таблицу настроек', () => {
    const text = settingsText({
      evidence: 'required',
      review: 'advisory',
      reviewMinSlices: 5,
      slicesPerRun: 0,
      regressionSlice: false,
      batching: 'slice',
      projectMaxLines: 60,
      projectMaxBytes: 6144,
      orchestrator: { reasoningEffort: 'high' },
    })
    assert.match(text, /Настройка \| Сейчас \| Варианты \| Что меняет/)
    assert.match(text, /\| review \| advisory \| off · advisory · blocking \|/)
    assert.match(text, /\| batching \| slice \|/)
    assert.ok(text.split('\n').length <= 30, 'таблица должна быть короткой')
  })

  await test('repairChoice: исправить / показать / отмена', () => {
    const answer = (label) => ({ answers: [{ id: 'repair', selected: [label] }] })
    assert.equal(repairChoice(answer('исправить сейчас')), 'fix')
    assert.equal(repairChoice(answer('показать, что править')), 'show')
    assert.equal(repairChoice(answer('отмена')), undefined)
    assert.equal(repairChoice(undefined), undefined)
  })

  await test('repair: вопросы и текст починки', () => {
    const questions = repairQuestions()
    assert.equal(questions[0].id, 'repair')
    assert.deepEqual(questions[0].options.map((option) => option.label), [
      'исправить сейчас',
      'показать, что править',
      'отмена',
    ])
    const text = repairText({ problems: ['AC-001: нет формы'], specDir: 'context/spec/001-demo', command: '/dspec build' })
    assert.match(text, /AC-001: нет формы/)
    assert.match(text, /\/dspec build/)
    const prompt = repairPrompt({ specDir: 'context/spec/001-demo', problems: ['x'], files: 'verification-report.md' })
    assert.match(prompt, /verification-report\.md/)
    assert.match(prompt, /DSPEC_DONE: repair/)
  })

  await test('projectState: устаревание и отставание от манифеста', async () => {
    await projectCase('dspec-stale-', async (dir) => {
      const file = projectFile(dir)
      await writeFile(file, '# Проект\n- **Стек:** Node\n- **Проверка:** `x`\n- **Структура:** `src`\n- **Конвенции:** —\n- **Не делать:** —\n')
      const old = new Date(Date.now() - 40 * 86_400_000)
      utimesSync(file, old, old)
      assert.equal(projectState(dir, 'context/spec', {}).level, 'stale')

      const fresh = new Date()
      utimesSync(file, fresh, fresh)
      await writeFile(path.join(dir, 'package.json'), '{"name":"x"}')
      const future = new Date(Date.now() + 5 * 60_000)
      utimesSync(path.join(dir, 'package.json'), future, future)
      assert.equal(projectState(dir, 'context/spec', {}).level, 'behind')
    })
  })

  await test('PROJECT.md вне отпечатка объёма: artifactsHash не меняется', async () => {
    await projectCase('dspec-hash-', async (dir) => {
      const specDir = path.join(dir, 'context', 'spec', '001-demo')
      await mkdir(specDir, { recursive: true })
      await writeFile(path.join(specDir, 'functional-spec.md'), '# Спека\n### FR-001 — x\n- [ ] AC-001 — When a, then b.\n')
      await writeFile(path.join(specDir, 'technical-considerations.md'), '# Tech\n')
      await writeFile(path.join(specDir, 'tasks.md'), '- [ ] **Slice 1: x [FR-001]**\n  - [ ] T-001 — y [Agent: coder]\n')
      const before = await artifactsHash(specDir)
      await writeFile(path.join(dir, 'context', 'spec', 'PROJECT.md'), '# Проект\n- **Стек:** Node\n')
      const after = await artifactsHash(specDir)
      assert.equal(before, after)
    })
  })
}