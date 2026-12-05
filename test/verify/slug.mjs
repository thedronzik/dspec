/**
 * Слаг, номера спек, разбор аргументов и ссылки на задачи.
 * транслит, слаги, нумерация, аргументы команд и ссылки Planfix.
 */

import assert from 'node:assert/strict'

import { nextIndex, slugify, transliterate } from '../../lib/slug.js'
import { parseTaskLink, taskLinkSlug } from '../../lib/links.js'
import { matchSpec } from '../../lib/state.js'
import { parseArgs } from '../../lib/index.js'
import { buildStep, nextStep } from '../../lib/router.js'

/**
 * Набор тестов: транслит, слаги, нумерация, аргументы команд и ссылки Planfix.
 * @param {{ test: (label: string, fn: () => unknown) => Promise<void>, tmp: string }} ctx
 */
export async function run({ test }) {
  await test('transliterate кириллицы', () => {
    assert.equal(transliterate('Экспорт отчёта'), 'eksport otcheta')
    assert.equal(transliterate('Ёжик'), 'ezhik')
  })

  await test('slugify: русская тема даёт латинский слаг', () => {
    assert.equal(slugify('Экспорт отчёта в XLSX'), 'eksport-otcheta-v-xlsx')
  })

  await test('slugify: пустая тема даёт fallback', () => {
    assert.equal(slugify('!!!', 'spec-003'), 'spec-003')
  })

  await test('nextIndex: ширина по существующим', () => {
    assert.equal(nextIndex([]), '001')
    assert.equal(nextIndex(['001', '002']), '003')
    assert.equal(nextIndex(['189793']), '189794')
    assert.equal(nextIndex(['001', '189793']), '189794')
  })

  await test('parseArgs: свободный текст → topic, явные команды', () => {
    assert.deepEqual(parseArgs(''), { command: 'status', rest: '' })
    assert.deepEqual(parseArgs('экспорт отчёта'), { command: 'topic', rest: 'экспорт отчёта' })
    assert.deepEqual(parseArgs('new экспорт отчёта'), { command: 'new', rest: 'экспорт отчёта' })
    // Бывшие команды — обычный текст: отдельных обработчиков у них нет.
    assert.deepEqual(parseArgs('approve'), { command: 'topic', rest: 'approve' })
    assert.deepEqual(parseArgs('tech'), { command: 'topic', rest: 'tech' })
    assert.deepEqual(parseArgs('accept'), { command: 'accept', rest: '' })
    assert.deepEqual(parseArgs('build'), { command: 'build', rest: '' })
    assert.deepEqual(parseArgs('switch 003'), { command: 'switch', rest: '003' })
  })


  await test('matchSpec: номер, слаг, фрагмент', async () => {
    const specs = [
      { id: '001', slug: 'alpha', dir: '001-alpha' },
      { id: '002', slug: 'beta', dir: '002-beta' },
    ]
    assert.equal(matchSpec(specs, '002')?.dir, '002-beta')
    assert.equal(matchSpec(specs, 'alpha')?.dir, '001-alpha')
    assert.equal(matchSpec(specs, 'bet')?.dir, '002-beta')
    assert.equal(matchSpec(specs, 'нет'), undefined)
  })

  await test('nextStep: шаг и текст для каждой стадии', () => {
    const expected = {
      draft: 'spec',
      ready: 'gate1',
      working: 'implement',
      review: 'gate2',
      done: 'done',
    }
    for (const [stage, step] of Object.entries(expected)) {
      const next = nextStep(stage)
      assert.equal(next.step, step, `стадия ${stage}`)
      assert.equal(typeof next.text, 'string')
      assert.ok(next.text.length > 0, `стадия ${stage}: пустой текст шага`)
    }
    // Старых стадий в таблице шагов нет: неизвестное значение даёт шаг spec —
    // как и `draft`, в который normalizeStage и переводит неизвестное.
    assert.deepEqual(Object.keys(expected).sort(), ['done', 'draft', 'ready', 'review', 'working'])
    assert.equal(nextStep('нет-такой').step, 'spec')
    // Старые имена не проходят мимо новой модели: sliced → ready, completed → done.
    assert.equal(nextStep('sliced').step, 'gate1')
    assert.equal(nextStep('completed').step, 'done')
  })

  await test('quick: служебное слово и маршрут draft → approve', () => {
    assert.deepEqual(parseArgs('quick поправь имя файла'), { command: 'quick', rest: 'поправь имя файла' })
    assert.equal(buildStep('draft').action, 'blocked')
    assert.equal(buildStep('draft', true).action, 'approve')
    assert.equal(buildStep('ready', true).action, 'approve')
    assert.equal(buildStep('working', true).action, 'implement')
  })

  await test('ссылка на задачу Planfix разбирается', () => {
    const url = parseTaskLink('https://acme.planfix.ru/task/1234')
    assert.deepEqual(url, { provider: 'planfix', id: '1234', url: 'https://acme.planfix.ru/task/1234' })
    assert.equal(taskLinkSlug(url), 'planfix-1234')

    assert.equal(parseTaskLink('acme.planfix.ru/task/77')?.id, '77')
    assert.equal(parseTaskLink('https://acme.planfix.ru/task/list?taskId=512')?.id, '512')
    assert.equal(parseTaskLink('planfix:42')?.id, '42')
    assert.equal(parseTaskLink('pf-9')?.id, '9')
    assert.equal(parseTaskLink('planfix:42')?.url, '')

    assert.equal(parseTaskLink('прочитай TZ.md'), null)
    assert.equal(parseTaskLink(''), null)
    assert.equal(parseTaskLink('https://github.com/o/r/issues/5'), null)
    assert.equal(taskLinkSlug(null), '')
  })

  await test('рабочие команды не потерялись при сужении интерфейса', () => {
    for (const name of ['new', 'build', 'accept', 'switch', 'settings']) {
      assert.equal(parseArgs(name).command, name)
    }
    assert.equal(parseArgs('добавь лимит 10 000').command, 'topic')
  })
}
