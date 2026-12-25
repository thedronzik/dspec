/**
 * Транслитерация и слаг для имён спек.
 * Русская тема не должна давать пустой слаг: "Экспорт отчёта" → "eksport-otcheta".
 */

const TRANSLIT = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z',
  и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r',
  с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'sch',
  ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya',
}

/** Транслитерировать кириллицу в латиницу, сохранив остальное. */
export function transliterate(input) {
  return String(input)
    .toLowerCase()
    .split('')
    .map((char) => (char in TRANSLIT ? TRANSLIT[char] : char))
    .join('')
}

/**
 * Слаг из темы: латиница, цифры, дефисы; не длиннее 48 символов.
 * Если после чистки пусто — вернуть fallback (обычно `spec-<index>`).
 */
export function slugify(input, fallback = '') {
  const slug = transliterate(input)
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
    .replace(/-+$/g, '')
  return slug === '' ? fallback : slug
}

/**
 * Слаг задачи из названия на английском: только латиница, цифры и дефисы.
 * Транслитерации здесь нет: русское название не должно выдаваться за английское.
 */
export function taskSlug(input) {
  return String(input ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
    .replace(/-+$/g, '')
}

/** Номер следующей спеки: ширина по существующим (001 → 3, 189793 → 6). */
export function nextIndex(existingIds) {
  if (existingIds.length === 0) return '001'
  const width = Math.max(3, ...existingIds.map((id) => String(id).length))
  const max = existingIds.reduce((acc, id) => Math.max(acc, Number(id) || 0), 0)
  const next = max + 1
  if (next > 999999) throw new Error('следующий номер превышает 999999')
  return String(next).padStart(width, '0')
}
