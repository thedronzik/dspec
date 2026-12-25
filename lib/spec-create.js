/**
 * Создание каталога спеки: слаг, шаблон functional-spec.md и request.md.
 *
 * Вынесено из `state.js`, чтобы тот не выходил за предел 400 строк и чтобы
 * `createSpec` можно было менять вместе с разбором запроса, не трогая чтение
 * состояния. `state.js` реэкспортирует функцию: прежние импорты работают.
 */

import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'

import { nextIndex, slugify } from './slug.js'
import { listSpecs } from './specs.js'

/** Записать `request.md` — сырой запрос рядом со спекой. */
async function writeRequestFile(specDir, { title = '', request = '', source = '', date = '' } = {}) {
  const text = String(request ?? '').trim()
  if (text === '') return ''
  const file = path.join(specDir, 'request.md')
  await writeFile(file, [
    '# Текст пользователя к задаче',
    '',
    `- **Тема:** ${String(title ?? '').trim()}`,
    `- **Задача:** ${String(source ?? '').trim() === '' ? '—' : String(source).trim()}`,
    `- **Дата:** ${String(date ?? '').trim()}`,
    '',
    '---',
    '',
    text,
    '',
  ].join('\n'), 'utf8')
  return file
}

/**
 * Добавить текст к уже существующей спеке: `/dspec new <ссылка>` по той же
 * задаче не должен молча терять комментарий пользователя. Пишем отдельным
 * блоком с датой, чтобы сохранить историю и не перезаписать первый запрос.
 *
 * @returns {Promise<string>} путь request.md; пусто, если текста нет.
 */
export async function appendRequestFile(specDir, { title = '', request = '', source = '', date = '' } = {}) {
  const text = String(request ?? '').trim()
  if (text === '') return ''
  const file = path.join(specDir, 'request.md')
  const existing = await readFile(file, 'utf8').catch(() => '')
  if (existing.trim() === '') return writeRequestFile(specDir, { title, request, source, date })
  // Тот же текст повторно не дописываем: иначе request.md растёт от каждого
  // повторного `/dspec new` и модуль plan получает дубли маркеров. Сравнение
  // по границам строк, а не подстрокой: короткое «да» не должно совпасть
  // с «задача».
  if (existing.includes(`\n${text}\n`)) return ''
  const block = [
    '',
    '---',
    '',
    `## Дополнение от ${String(date ?? '').trim()}`,
    '',
    text,
    '',
  ].join('\n')
  await writeFile(file, `${existing.trimEnd()}\n${block}`, 'utf8')
  return file
}

/**
 * Создать каталог спеки и записать скелет functional-spec.md из шаблона.
 *
 * `topic` — уже короткая тема (её готовит `parseSpecInput`), а не сырой запрос:
 * многострочное ТЗ в заголовке и в `Topic` было главным источником дублей.
 * Если передан `options.request`, полный текст запроса сохраняется рядом в
 * `request.md` — модель разбирает его на FR/AC, а не копирует в шапку.
 *
 * @param {string} [slugOverride] — готовый слаг (ссылка на задачу трекера), минуя slugify.
 * @param {{ request?: string, source?: string, dirName?: string, task?: object }} [options]
 * @returns {Promise<{ id: string, dir: string, specDir: string, created: boolean, requestFile: string }>}
 */
export async function createSpec(workspace, specsDir, topic, template, slugOverride = '', options = {}) {
  const root = path.resolve(workspace, specsDir)
  await mkdir(root, { recursive: true })
  const specs = await listSpecs(root)
  const id = nextIndex(specs.map((spec) => spec.id))
  const slug = slugOverride === '' ? slugify(topic, `spec-${id}`) : slugOverride
  let dir = options.dirName === undefined || options.dirName === '' ? `${id}-${slug}` : String(options.dirName)
  // Имя каталога задачи задаёт ЦРМ, а не номер dspec: при совпадении имён
  // добавляем суффикс, существующий каталог не перезаписываем.
  if (options.dirName !== undefined && options.dirName !== '') {
    const taken = new Set((await readdir(root, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name.toLowerCase()))
    const base = dir
    for (let suffix = 2; taken.has(dir.toLowerCase()); suffix += 1) dir = `${base}-${suffix}`
  }
  const specDir = path.join(root, dir)
  await mkdir(specDir, { recursive: true })
  const now = new Date().toISOString().slice(0, 10)
  const source = String(options.source ?? '').trim()
  // Строка-источник появляется только у спеки из трекера: пустой bullet в
  // каждой спеке был бы шумом.
  const sourceLine = source === '' ? '' : `- **Source:** ${source}`
  const body = template
    .replaceAll('{{ID}}', id)
    .replaceAll('{{SLUG}}', slug)
    .replaceAll('{{TOPIC}}', topic)
    .replaceAll('{{DATE}}', now)
    .replaceAll('{{SOURCE_LINE}}', sourceLine)
  await writeFile(path.join(specDir, 'functional-spec.md'), body, 'utf8')
  if (options.dirName !== undefined && options.dirName !== '') {
    // Внутренний номер и слаг хранятся в state.json: из имени каталога задачи
    // нельзя понять, какой это номер dspec.
    const initial = {
      id,
      slug,
      ...(source === '' ? {} : { source }),
      ...(options.task === undefined ? {} : { task: options.task }),
    }
    await writeFile(path.join(specDir, 'state.json'), `${JSON.stringify(initial, null, 2)}\n`, 'utf8')
  }
  // Сырой запрос — отдельный источник: в нём могут быть примеры
  // `[NEEDS CLARIFICATION]` и свои {{заготовки}}, поэтому проверки спеки его не
  // читают; модель разбирает его при планировании.
  const requestFile = await writeRequestFile(specDir, {
    title: topic,
    request: options.request,
    source,
    date: now,
  })
  return { id, dir, specDir, created: true, requestFile }
}
