/**
 * Контракт сборки lib и пакета: публичные экспорты, лимит строк, exports.
 * Эти проверки пережили разбиение lib на модули; здесь они и живут.
 */

import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')

function countLines(text) {
  const lines = text.split('\n')
  return lines.at(-1) === '' ? lines.length - 1 : lines.length
}

/**
 * Набор тестов: фиксированный список экспортов lib и контракт package.json.
 * @param {{ test: (label: string, fn: () => unknown) => Promise<void> }} ctx
 */
export async function run({ test }) {
  await test('lib/index.js: фиксированный список публичных экспортов', async () => {
    const module = await import('../../lib/index.js')
    assert.deepEqual(Object.keys(module).sort(), [
      'DEFAULTS',
      'MESSAGE_ASSETS',
      'STAGE_ASSETS',
      'STAGE_BLOCK',
      'apply',
      'approvalIsStale',
      'artifactsHash',
      'buildFixMessage',
      'buildStageMessage',
      'checkResponse',
      'completedMismatchWarning',
      'deliver',
      'draftReasonsFromFiles',
      'estimateRun',
      'inject',
      'invalidateStaleApproval',
      'missingAcceptArtifacts',
      'missingPlanArtifacts',
      'name',
      'nextCrId',
      'nextStepFor',
      'orderSpecs',
      'parseArgs',
      'parseSettingsArg',
      'pickBatching',
      'settingsText',
      'specTopic',
      'stageWithReport',
      'workspaceOf',
    ])
    // Имена, которые импортирует этот файл: пропажа любого ломает тесты выше,
    // но отдельная проверка называет виновника коротко.
    for (const required of ['name', 'inject', 'apply', 'settingsText', 'DEFAULTS']) {
      assert.ok(required in module, `lib/index.js экспортирует ${required}`)
    }
  })

  await test('lib: ни один файл не длиннее 400 строк', async () => {
    const libDir = path.join(root, 'lib')
    const names = []
    const walk = async (dir, prefix) => {
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        if (entry.isDirectory()) await walk(path.join(dir, entry.name), `${prefix}${entry.name}/`)
        else if (entry.name.endsWith('.js')) names.push(`${prefix}${entry.name}`)
      }
    }
    await walk(libDir, '')
    assert.ok(names.length >= 15, `ожидалось не меньше 15 модулей, найдено ${names.length}`)
    for (const name of names.sort()) {
      const count = countLines(await readFile(path.join(libDir, name), 'utf8'))
      assert.ok(count <= 400, `${name}: ${count} строк (лимит 400)`)
    }
    // Разбиение состоялось: точка входа — регистрация и реэкспорт, а не всё подряд.
    const indexCount = countLines(await readFile(path.join(libDir, 'index.js'), 'utf8'))
    assert.ok(indexCount <= 250, `index.js: ${indexCount} строк (цель 250)`)
  })

  await test('package.json: exports и client.js на месте после разбиения lib', async () => {
    const manifest = JSON.parse(await readFile(new URL('../../package.json', import.meta.url), 'utf8'))
    // Ключи exports прежние: рефакторинг lib не меняет контракт пакета.
    assert.deepEqual(manifest.exports, {
      '.': './lib/index.js',
      './client': './client.js',
      './cordis.patch.yml': './cordis.patch.yml',
      './locale/*.json': './locale/*.json',
      './icon': './icon-ui.png',
      './icon.png': './icon.png',
      './package.json': './package.json',
    })
    assert.equal(manifest.main, 'lib/index.js')

    const client = await readFile(new URL('../../client.js', import.meta.url), 'utf8')
    assert.ok(client.length > 10_000, 'client.js не пуст и не урезан')
    // AC-003: пин по sha256; обновлён осознанно в спеке 015 (пять стадий,
    // без слоя статуса: ни `status`, ни `scenario` в снимке клиента), в спеке 017
    // (переключатель «обсуждение» в попапе, AC-016; слайс 5 — тело POST с
    // `sessionId` и подсказка в панели вместо сообщения в чат, FR-005/FR-006) и в
    // спеке 018 (раздел настроек в попапе: переключатель, поле с шагом, «сброс»
    // и «как общее», FR-001/FR-002/FR-004 — значения берутся из поля `settings`),
    // и в спеке 024 (основная кнопка стадии draft — план: `PRIMARY_BY_STAGE.draft =
    // 'plan'`, действие «план» с `/dspec plan` и подписи `action.plan` в ru/en, FR-003),
    // и в спеке 025 (страницы попапа: `page`/`setPage`, общая шапка «назад ·
    // заголовок», шестерёнка в шапке вместо раздела настроек в списке действий,
    // страница настроек карточками с сегментами, полем «−/+» и подсказкой «ⓘ»
    // на `aria-describedby`, FR-001…FR-004) и в спеке 026 (FAIL-тон чипа,
    // снятие accept с основной кнопки, reportStatuses, FR-002) и в спеке 027
    // (настройки — плоские строки, заголовки групп с числом,
    // подсказка «ⓘ» в портале с tipPlacement, FR-001/FR-002), и в спеке 027
    // Slice 7 (единая ширина, серый фон и линия шапки, заголовки блоков кнопок,
    // кнопка detach, тултипы действий, регистр, FR-009…FR-014), и в Slice 9
    // (FR-020: все страницы попапа 320px, настройки — одна колонка на 100%
    // внутренней ширины попапа, без геометрии, AC-033/AC-034), и в Slice 10
    // (FR-021: попап по левому краю триггера с зажимом 12px; половина фона — материал меню DSH:
    // --dsw-menu-surface-fill + --dsw-menu-backdrop-filter, AC-035/AC-036), и в Slice 11
    // (FR-020: все страницы 320px, настройки на всю ширину попапа, AC-033/AC-034),
    // и в Slice 12 (FR-022: строка настройки grid `minmax(0,1fr) auto`, «ⓘ» сразу после
    // названия, значение справа, подвал на всю ширину, AC-037), и в задаче
    // из ЦРМ (ссылка на задачу в попапе, `source` в снимке).
    const digest = createHash('sha256').update(client).digest('hex')
    assert.equal(digest, 'babb75d1d40c21a9803d62437b10887b336f7aadf7cb0e80171c1e255dadb639', 'client.js изменён вне приёмки спеки')
    assert.ok(client.startsWith('/**'), 'client.js начинается с шапки комментария')
    assert.match(client, /__ModuleLoader__\.load\(\{/)
    assert.match(client, /convenience|dspec/, 'client.js содержит код панели dspec')
    // Панель не тянет хост-модули из lib: это отдельный бандл клиента.
    assert.ok(!/from '\.\/lib\/index\.js'/.test(client), 'client.js не импортирует lib/index.js')
  })

  await test('FR-001/AC-003: стадия — одна сущность, поля статуса в снимке нет', async () => {
    const stateSource = await readFile(new URL('../../lib/state.js', import.meta.url), 'utf8')
    const statusUi = await readFile(new URL('../../lib/status-ui.js', import.meta.url), 'utf8')
    const client = await readFile(new URL('../../client.js', import.meta.url), 'utf8')
    const panel = await readFile(new URL('../../lib/panel.js', import.meta.url), 'utf8')
    const contextSource = await readFile(new URL('../../lib/commands/context.js', import.meta.url), 'utf8')
    // Пять стадий и миграция старых значений живут в lib/state.js.
    assert.match(stateSource, /export const STAGES = \['draft', 'ready', 'working', 'review', 'done'\]/)
    assert.match(stateSource, /export function normalizeStage\(stage\)/)
    // Таблицы статуса, функции сценарного статуса и поля scenario нет нигде.
    for (const [name, text] of [['status-ui.js', statusUi], ['client.js', client], ['panel.js', panel]]) {
      assert.equal(/SCENARIO_STATUS/.test(text), false, `${name}: остался SCENARIO_STATUS`)
      assert.equal(/scenarioStatus/.test(text), false, `${name}: остался scenarioStatus`)
      assert.equal(/\bscenario\b/.test(text), false, `${name}: осталось поле scenario`)
    }
    // AC-003: документный `Status:` артефакта в снимок не попадает вовсе:
    // ни параметра statusPayload, ни вызова specStatusAt в панели, ни поля в клиенте.
    const payloadAt = statusUi.indexOf('export function statusPayload({')
    assert.ok(payloadAt > 0, 'нет statusPayload')
    const payloadSource = statusUi.slice(payloadAt, statusUi.indexOf('\n}', payloadAt))
    assert.equal(/\bstatus\b/.test(payloadSource.replace(/\/\*[\s\S]*?\*\//g, '')), false, 'statusPayload снова знает про status')
    assert.equal(/specStatusAt/.test(panel), false, 'панель снова читает документный Status')
    assert.equal(/\bstatus:/.test(client), false, 'клиент снова пробрасывает status')
    assert.equal(/'label\.status'/.test(client), false, 'в словаре остался ярлык Status')
    // Снимок панели и список спек отдают stage, а не второй словарь.
    assert.match(statusUi, /stage: normalizeStage\(stage\),/)
    assert.match(panel, /from '\.\/status-ui\.js'/)
    assert.match(panel, /done: stage === 'done',/)
    // Клиент показывает stage снимка и не пересчитывает стадию сам.
    assert.match(client, /stage: textOf\(item\.stage\),/)
    assert.match(client, /parts\.push\(payload\.stage\)/)
    assert.match(client, /stage: hasSpec \? data\.stage : '',/)
    // Стадия элемента списка — по state.json самой спеки, не по пустому state.
    // Спека 025 (FR-005): у списка и у снимка активной спеки один источник —
    // `stagesBySpec` (`deriveStage` по каталогу спеки), общий с /dspec.
    assert.match(panel, /const stages = await stagesBySpec\(root, specs\)/)
    assert.match(panel, /const stage = stages\.get\(spec\.dir\)/)
    assert.equal(/stageFor\(dir, \{\}\)/.test(panel), false, 'стадия списка считается не по своей спеке')
    assert.match(contextSource, /export async function stagesBySpec\(root, specs\)/)
    assert.match(contextSource, /deriveStage\(specDir, await readSpecState\(specDir\)\)/)
    assert.equal(/state\.spec === spec\.dir \? state : \{\}/.test(contextSource), false,
      'список /dspec снова берёт стадию из общего состояния')
  })
}
