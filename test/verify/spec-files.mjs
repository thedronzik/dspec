/**
 * Файлы спеки: создание каталога, артефакты приёмки.
 * createSpec, listSpecs, артефакты приёмки и Status при приёмке.
 */

import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { allTasksDone, createSpec, deriveStage, listSpecs, markSpecCompleted, stateForSpec } from '../../lib/state.js'
import { completedMismatchWarning, missingAcceptArtifacts, stageWithReport } from '../../lib/index.js'

/**
 * Набор тестов: createSpec, listSpecs, артефакты приёмки и Status при приёмке.
 * @param {{ test: (label: string, fn: () => unknown) => Promise<void>, tmp: string }} ctx
 */
export async function run({
  test, tmp }) {
    await test('createSpec: каталог, номер, шаблон', async () => {
      const workspace = path.join(tmp, 'ws1')
      await mkdir(workspace, { recursive: true })
      const template = '# {{ID}} {{SLUG}} {{TOPIC}} {{DATE}}'
      const first = await createSpec(workspace, 'context/spec', 'Экспорт отчёта в XLSX', template)
      assert.equal(first.dir, '001-eksport-otcheta-v-xlsx')
      const body = await readFile(path.join(first.specDir, 'functional-spec.md'), 'utf8')
      assert.match(body, /^# 001 eksport-otcheta-v-xlsx/)
      const second = await createSpec(workspace, 'context/spec', 'Вторая фича', template)
      assert.equal(second.dir, '002-vtoraya-ficha')
      const specs = await listSpecs(path.join(workspace, 'context/spec'))
      assert.equal(specs.length, 2)
    })

  await test('createSpec: в каталоге спеки только functional-spec.md', async () => {
      const workspace = path.join(tmp, 'ws-files')
      await mkdir(workspace, { recursive: true })
      const template = await readFile(new URL('../../templates/functional-spec.md', import.meta.url), 'utf8')
      const spec = await createSpec(workspace, 'context/spec', 'Инвентарь файлов', template)
      const files = await readdir(path.join(workspace, 'context/spec', spec.dir))
      assert.deepEqual(files, ['functional-spec.md'])
    })

  await test('deriveStage: draft → ready по готовности артефактов', async () => {
      const workspace = path.join(tmp, 'ws2')
      await mkdir(workspace, { recursive: true })
      const spec = await createSpec(workspace, 'context/spec', 'Тест стадий', '# {{TOPIC}}')
      assert.equal(await deriveStage(spec.specDir, {}), 'draft')
      // Техрешение без задач стадию не поднимает: исход — draft.
      await writeFile(path.join(spec.specDir, 'technical-considerations.md'), '# tech')
      assert.equal(await deriveStage(spec.specDir, {}), 'draft')
      // Непустого tasks.md мало (FR-003): нужны проходящие проверки спек и задач.
      const specText = [
        '# Functional Specification: Тест стадий',
        '',
        '- **Status:** Draft',
        '',
        '### FR-001 — Первое',
        '- [ ] AC-001 — When a, then b.',
      ].join('\n')
      const tasksText = [
        '- [ ] **Slice 1: работа и тест [FR-001]**',
        '  - [ ] T-001 — сделать [Agent: coder]',
        '  - [ ] T-002 — тест [Agent: reviewer]',
      ].join('\n')
      await writeFile(path.join(spec.specDir, 'functional-spec.md'), specText)
      await writeFile(path.join(spec.specDir, 'tasks.md'), tasksText)
      assert.equal(await deriveStage(spec.specDir, {}), 'ready')
      // Пустой и неполный tasks.md проверку не проходит — снова draft.
      await writeFile(path.join(spec.specDir, 'tasks.md'), '- [ ] **Slice 1: x [FR-001]**\n  - [ ] T-001 — y\n')
      assert.equal(await deriveStage(spec.specDir, {}), 'draft')
    })

  await test('deriveStage: одобрение (working) сильнее файлов', async () => {
      const workspace = path.join(tmp, 'ws3')
      await mkdir(workspace, { recursive: true })
      const spec = await createSpec(workspace, 'context/spec', 'Одобренная', '# {{TOPIC}}')
      await writeFile(path.join(spec.specDir, 'technical-considerations.md'), '# tech')
      await writeFile(path.join(spec.specDir, 'tasks.md'), '- [ ] **Slice 1: x [FR-001]**\n')
      assert.equal(await deriveStage(spec.specDir, { stage: 'working' }), 'working')
      // Старое approved читается как working.
      assert.equal(await deriveStage(spec.specDir, { stage: 'approved' }), 'working')
    })

  await test('markSpecCompleted: Status в спеке становится Completed', async () => {
      const workspace = path.join(tmp, 'ws-mark')
      await mkdir(workspace, { recursive: true })
      const spec = await createSpec(workspace, 'context/spec', 'Приёмка', '# {{TOPIC}}')
      const file = path.join(spec.specDir, 'functional-spec.md')
      await writeFile(file, '# Спека\n\n- **Status:** Draft\n\nAC-001 — When a, then b.')
      assert.equal(await markSpecCompleted(spec.specDir), true)
      assert.match(await readFile(file, 'utf8'), /- \*\*Status:\*\* Completed/)
    })

  await test('метаданные плагина: значок и локали объявлены и на месте', async () => {
      const manifest = JSON.parse(await readFile(new URL('../../package.json', import.meta.url), 'utf8'))
      assert.equal(manifest.exports['./icon'], './icon-ui.png')
      assert.equal(manifest.exports['./icon.png'], './icon.png')
      assert.equal(manifest.exports['./locale/*.json'], './locale/*.json')
      assert.ok(manifest.files.includes('icon.png'), 'icon.png не попадёт в пакет')
      assert.ok(manifest.files.includes('icon-ui.png'), 'icon-ui.png не попадёт в пакет')
      assert.ok(manifest.files.includes('assets'), 'assets не попадут в пакет')
      assert.ok(manifest.files.includes('locale'), 'locale не попадёт в пакет')
  
      const icon = await readFile(new URL('../../icon.png', import.meta.url))
      assert.equal(icon.subarray(1, 4).toString('latin1'), 'PNG', 'значок не PNG')
      assert.ok(icon.length <= 256 * 1024, `значок больше 256 КиБ: ${icon.length}`)
  
      for (const lang of ['en', 'ru']) {
        const locale = JSON.parse(await readFile(new URL(`../../locale/${lang}.json`, import.meta.url), 'utf8'))
        assert.equal(locale.meta.title, 'dspec', `${lang}: нет meta.title`)
        assert.ok(locale.meta.description.length > 40, `${lang}: описание слишком короткое`)
      }
    })

  await test('stateForSpec: только spec и createdAt', () => {
      const state = stateForSpec('004-demo')
      assert.deepEqual(Object.keys(state).sort(), ['createdAt', 'spec'])
      assert.equal(state.spec, '004-demo')
    })

  await test('приёмка: нет артефактов — блок и предупреждение', async () => {
      const dir = await mkdtemp(path.join(os.tmpdir(), 'dspec-accept-'))
      try {
        assert.deepEqual(missingAcceptArtifacts(dir), ['tasks.md', 'verification-report.md'])
        assert.match(completedMismatchWarning({ stage: 'completed' }, dir), /унаследован/)
        await writeFile(path.join(dir, 'tasks.md'), '- [x] x\n')
        await writeFile(path.join(dir, 'verification-report.md'), '# r\n')
        assert.deepEqual(missingAcceptArtifacts(dir), [])
        assert.equal(completedMismatchWarning({ stage: 'completed' }, dir), '')
      } finally {
        await rm(dir, { recursive: true, force: true })
      }
    })
}