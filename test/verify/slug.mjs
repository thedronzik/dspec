/**
 * Слаг, номера спек, разбор аргументов и ссылки на задачи.
 * транслит, слаги, нумерация, аргументы команд и ссылки на задачи ЦРМ.
 */

import assert from 'node:assert/strict'

import { nextIndex, slugify, transliterate } from '../../lib/slug.js'
import { parseSourceLink } from '../../lib/links.js'
import { parseSpecInput } from '../../lib/topic.js'
import { matchSpec } from '../../lib/state.js'
import { parseArgs } from '../../lib/index.js'
import { buildStep, nextStep } from '../../lib/router.js'

/**
 * Набор тестов: транслит, слаги, нумерация, аргументы команд и ссылки на задачи ЦРМ.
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
    assert.deepEqual(parseArgs('opinion'), { command: 'opinion', rest: '' })
    assert.deepEqual(parseArgs('switch 003'), { command: 'switch', rest: '003' })
    // Хвост `new` не склеивается: многострочное ТЗ сохраняет структуру.
    const multiline = parseArgs('new https://crm.com/task/1\nПервая строка\nВторая строка')
    assert.equal(multiline.command, 'new')
    assert.equal(multiline.rest, 'https://crm.com/task/1\nПервая строка\nВторая строка')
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

  await test('ссылка на задачу ЦРМ разбирается: провайдер по домену, ID из URL', () => {
    const url = parseSourceLink('https://crm.com/task/1234')
    assert.deepEqual(url, {
      provider: 'crm.com',
      id: '1234',
      url: 'https://crm.com/task/1234',
      matched: 'https://crm.com/task/1234',
    })
    // Многострочный ввод: url — только ссылка, а не весь текст. Иначе она
    // попадала в source состояния и в шапку спеки.
    const withText = parseSourceLink('https://crm.com/task/191213\nРасшифровка ТЗ')
    assert.equal(withText?.url, 'https://crm.com/task/191213')
    assert.equal(withText?.matched, 'https://crm.com/task/191213')

    // Типовые форматы разных ЦРМ: путь, ключ/номер, query-параметр.
    assert.equal(parseSourceLink('https://jira.acme.com/browse/ABC-123')?.provider, 'jira.acme.com')
    assert.equal(parseSourceLink('https://jira.acme.com/browse/ABC-123')?.id, 'ABC-123')
    assert.equal(parseSourceLink('https://linear.app/acme/issue/ENG-42/fix-login')?.id, 'ENG-42')
    const bitrix = parseSourceLink('https://bitrix.example.com/company/personal/user/1/tasks/task/view/777/')
    assert.equal(bitrix?.provider, 'bitrix.example.com')
    assert.equal(bitrix?.id, '777')
    assert.equal(parseSourceLink('https://crm.com/tickets/987')?.id, '987')
    assert.equal(parseSourceLink('https://crm.com/task/list?taskId=512')?.id, '512')
    assert.equal(parseSourceLink('https://crm.com/task/list?cardId=77')?.id, '77')
    assert.equal(parseSourceLink('https://tracker.example.com/records/77')?.id, '77')
    assert.equal(parseSourceLink('https://crm.com/1234')?.id, '1234')

    // Любая http(s)-ссылка принимается, даже если ID не распознан.
    const unknown = parseSourceLink('https://tracker.example.com/c/AbCdEf12')
    assert.equal(unknown?.provider, 'tracker.example.com')
    assert.equal(unknown?.id, '')
    assert.equal(unknown?.url, 'https://tracker.example.com/c/AbCdEf12')

    // Короткие слаги без URL не принимаются: формат ссылки у ЦРМ разный.
    assert.equal(parseSourceLink('crm:42'), null)
    assert.equal(parseSourceLink('task-9'), null)
    assert.equal(parseSourceLink('прочитай TZ.md'), null)
    assert.equal(parseSourceLink(''), null)
    assert.equal(parseSourceLink('https://github.com/o/r/issues/5')?.id, '5')
  })

  await test('parseSpecInput: длинный запрос не становится темой спеки', () => {
    const request = [
      'Расшифровка текста постановки задачи клиента от меня:',
      '1. виджет - это желтый значок-подарка в правом нижнем углу',
      '2. при клике или 3-5 сек он раскрывается в фирменный виджет',
    ].join('\n')
    const parsed = parseSpecInput(`https://crm.com/task/191213\n${request}`)
    // Первая строка после ссылки — преамбула, следующая длиннее названия:
    // тема — задача, а не кусок ТЗ; полный текст остаётся в request.
    assert.equal(parsed.title, 'Задача crm.com 191213')
    assert.equal(parsed.source, 'https://crm.com/task/191213')
    assert.equal(parsed.request, request)
    assert.ok(!parsed.title.includes('виджет'))
  })

  await test('parseSpecInput: короткая тема остаётся темой, ссылка — метаданные', () => {
    const parsed = parseSpecInput('https://crm.com/task/191213 Экспорт отчёта в XLSX')
    assert.equal(parsed.title, 'Экспорт отчёта в XLSX')
    assert.equal(parsed.request, '')
    assert.equal(parsed.link?.id, '191213')

    const plain = parseSpecInput('Экспорт отчёта в XLSX')
    assert.equal(plain.title, 'Экспорт отчёта в XLSX')
    assert.equal(plain.request, '')
    assert.equal(plain.link, null)

    // Ссылка без распознанного ID тоже становится источником задачи.
    const unknown = parseSpecInput('https://tracker.example.com/c/AbCdEf12')
    assert.equal(unknown.title, 'Задача tracker.example.com')
    assert.equal(unknown.source, 'https://tracker.example.com/c/AbCdEf12')
    assert.equal(unknown.link?.id, '')
  })

  await test('parseSpecInput: длинная тема обрезается, полный текст — в request', () => {
    const long = `Экспорт отчёта о продажах ${'в формате XLSX '.repeat(12)}`
    const parsed = parseSpecInput(long)
    assert.ok(parsed.title.length <= 81, `тема ${parsed.title.length} символов`)
    assert.equal(parsed.request, long.trim())
    assert.equal(parseSpecInput('').title, '')
  })

  await test('рабочие команды не потерялись при сужении интерфейса', () => {
    for (const name of ['new', 'build', 'accept', 'switch', 'settings']) {
      assert.equal(parseArgs(name).command, name)
    }
    assert.equal(parseArgs('добавь лимит 10 000').command, 'topic')
  })
}
