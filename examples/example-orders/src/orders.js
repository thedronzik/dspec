// Пример «магазин»: список заказов и пара функций, которые уже умеет отчёт.
// Нужен, чтобы /dspec new анализировал реальный код, а не пустую папку.

const orders = [
  { id: 1, customer: 'Иванов', date: '2026-11-01', total: 1200, status: 'paid' },
  { id: 2, customer: 'Петров', date: '2026-11-02', total: 800, status: 'pending' },
  { id: 3, customer: 'Сидоров', date: '2026-11-03', total: 5400, status: 'paid' },
  { id: 4, customer: 'Иванов', date: '2026-11-04', total: 300, status: 'cancelled' },
]

/** Список заказов с фильтром по статусу и сортировкой по дате. */
export function listOrders({ status, sort = 'date' } = {}) {
  let result = [...orders]
  if (status) result = result.filter((order) => order.status === status)
  if (sort === 'date') result.sort((a, b) => (a.date < b.date ? -1 : 1))
  if (sort === 'total') result.sort((a, b) => b.total - a.total)
  return result
}

/** Сводка: число заказов и сумма по статусам. */
export function buildReport() {
  const byStatus = {}
  for (const order of orders) {
    byStatus[order.status] = (byStatus[order.status] ?? 0) + order.total
  }
  return { total: orders.length, byStatus }
}

/**
 * Локальная календарная дата `ГГГГ-ММ-ДД` (FR-001, AC-002).
 *
 * Используются локальные компоненты даты (getFullYear/getMonth/getDate),
 * а не UTC-срез ISO-строки: иначе около полуночи дата сдвигалась бы на сутки
 * относительно локального времени пользователя. Время и секунды не включаются.
 *
 * @param {Date} [date] дата экспорта; по умолчанию — текущий момент
 * @returns {string} например, `2026-11-16`
 */
function formatExportDate(date = new Date()) {
  const year = String(date.getFullYear()).padStart(4, '0')
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

/**
 * Имя файла экспорта — `orders-ГГГГ-ММ-ДД.json`, без времени и секунд
 * (FR-001, AC-002, AC-003).
 *
 * @param {Date} [date] дата экспорта; параметр нужен для детерминированной
 *   проверки, по умолчанию — текущий момент
 * @returns {string} например, `orders-2026-11-16.json`
 */
export function exportFilename(date = new Date()) {
  return `orders-${formatExportDate(date)}.json`
}

/**
 * Белый список полей заказа (FR-003, AC-007, AC-008): в файл попадают ровно
 * эти поля и в этом порядке; остальные поля входного объекта отбрасываются.
 */
const EXPORT_FIELDS = ['id', 'customer', 'date', 'total', 'status']

/**
 * Оставить от заказа только экспортируемые поля (белый список).
 * Возвращает новый объект — входной не мутируется.
 *
 * @param {object} order заказ из видимого списка
 * @returns {{id, customer, date, total, status}} объект ровно с пятью полями
 */
function toExportRecord(order) {
  const record = {}
  for (const field of EXPORT_FIELDS) record[field] = order[field]
  return record
}

/**
 * Экспорт видимого списка заказов в JSON.
 *
 * Контракт (FR-002): вызывающая сторона обязана передать явный видимый список —
 * результат `listOrders({ status, sort })` с её экранным фильтром и сортировкой.
 * Неявного экспорта сырого массива по умолчанию больше нет: экспорт не выбирает
 * данные сам, поэтому файл повторяет состав и порядок списка на экране
 * (AC-001, AC-002, AC-003). Пустой видимый список — валидный вход: результат
 * `[]` и имя файла с датой (AC-004).
 *
 * Выбор стратегии задокументирован комментарием:
 * это ES-модуль, который может исполняться и в браузере (где реальная
 * кнопка вызывает скачивание через Blob + ObjectURL + <a download>),
 * и в не-браузерном окружении (Node), где API браузера отсутствуют.
 * Поэтому функция сначала сериализует заказы в JSON, а скачивание
 * инициирует только при наличии браузерных API (typeof document !== 'undefined'
 * и URL.createObjectURL). В Node она возвращает объект { filename, json },
 * чтобы поведение можно было проверить фактическим выполнением.
 *
 * @param {Array<object>} visibleOrders явный видимый список заказов
 *   (уже отфильтрованный и отсортированный); обязателен.
 * @returns {{ filename: string, json: string }} в не-браузерном окружении;
 *          в браузере запускает скачивание и возвращает { filename, json, downloaded: true }.
 */
export function exportOrders(visibleOrders) {
  // Невалидный вход (не передан / не массив) — ошибка программиста, а не
  // пользовательский сценарий (§2.3 техспеки). Пустой массив — валидный вход.
  if (!Array.isArray(visibleOrders)) {
    throw new TypeError('exportOrders: ожидается видимый список заказов (Array)')
  }

  // FR-007 / AC-001, AC-002: в файл попадает не более 100 заказов —
  // берём первые 100 элементов в том же порядке, что на экране.
  // slice() не мутирует исходный список.
  // FR-003 AC-007 / AC-008: каждый заказ проецируется на белый список полей,
  // поэтому неэкспортируемые поля входных данных в файл не попадают.
  const toExport = visibleOrders.slice(0, 100).map(toExportRecord)
  const json = JSON.stringify(toExport, null, 2)
  const filename = exportFilename()

  // Браузерный паттерн скачивания: Blob + ObjectURL + <a download>.
  if (typeof document !== 'undefined' && typeof URL !== 'undefined' && URL.createObjectURL) {
    // FR-004: MIME с явной кодировкой — файл должен читаться как UTF-8
    // (кириллица без искажений, AC-001). Отступы и переносы строк даёт
    // JSON.stringify(toExport, null, 2) выше (AC-002).
    const blob = new Blob([json], { type: 'application/json;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = filename
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
    URL.revokeObjectURL(url)
    return { filename, json, downloaded: true }
  }

  // Не-браузерное окружение: возвращаем данные для проверки.
  return { filename, json }
}

export { orders }
