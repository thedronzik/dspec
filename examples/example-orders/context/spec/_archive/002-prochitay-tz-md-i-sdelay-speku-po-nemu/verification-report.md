# Verification Report: Экспорт списка заказов в JSON

- **Spec:** `002-prochitay-tz-md-i-sdelay-speku-po-nemu`
- **Date:** 2026-11-16
- **Status:** In Progress

---

## 1. Acceptance criteria

| FR | AC | Проверка | Доказательство | Статус |
|----|----|----------|----------------|--------|
| FR-001 | AC-001 | ручной сценарий: кнопка «Экспорт JSON» видна в панели заказов | В проекте нет UI (только `src/orders.js`, без HTML/панели) — проверять нечего | NOT TESTED |
| FR-001 | AC-002 | node-прогон браузерной ветки `exportOrders()` с моками document/URL/Blob | `downloaded: true`, `filename: orders-2026-11-16.json`, `name-has-date: true`, `download-calls: createObjectURL,click,revokeObjectURL` | PASS |
| FR-002 | AC-001 | node: `exportOrders(listOrders({status:'paid'}))` | `FR-002 AC-001 only-paid: true` (2 заказа, оба `paid`) | PASS |
| FR-002 | AC-002 | node: сравнить порядок файла со списком `listOrders({sort:'total'})` | `FR-002 AC-002 order-match: true (3,1,2,4)` | PASS |
| FR-002 | AC-003 | node: `exportOrders(listOrders())` без фильтра | `FR-002 AC-003 all: true` (4 заказа) | PASS |
| FR-003 | AC-001 | node: `JSON.parse(exportOrders().json)` — тип | `FR-003 AC-001 is-array: true` | PASS |
| FR-003 | AC-002 | node: сверка состава ключей каждого объекта | `FR-003 AC-002 exact-fields: true (customer,date,id,status,total)` | PASS |
| FR-004 | AC-001 | node: наличие кириллицы без искажений | `FR-004 AC-001 cyrillic-ok: true` (Иванов, Сидоров) | PASS |
| FR-004 | AC-002 | node: переносы строк и отступы | `FR-004 AC-002 newlines: true, indent: true/true` | PASS |
| FR-005 | AC-001 | node: отсутствие логики прав/ролей в `exportOrders` | `FR-005 AC-001 no-permission-gate: true` (нет admin/role/permission/auth) | PASS |
| FR-005 | AC-002 | node: сверка `orders` до/после экспорта | `FR-005 AC-002 no-mutation: true` | PASS |
| FR-006 | AC-001 | node: `exportOrders([])` | `FR-006 AC-001 empty-array: true | filename: orders-2026-11-16.json` | PASS |

_`PASS` без непустого доказательства запрещён. Для `FAIL` — наблюдаемое расхождение._

Команда прогона: `& 'C:\nvm4w\nodejs\node.exe' '...\verify-ac.mjs'` (временный скрипт, удалён после прогона). Полный фактический вывод приведён выше построчно.

---

## 2. Сверка tech ↔ functional (reconcile)

| FR | AC | Раздел техспеки | Задачи | Доказательство | Статус |
|----|----|-----------------|--------|----------------|--------|
| FR-001 | AC-001, AC-002 | §2.1, §2.3, §2.4 | T-001, T-002 | `exportFilename`/`exportOrders` (src/orders.js:35–77); AC-002 PASS, AC-001 NOT TESTED | GAP-PROOF (AC-001) |
| FR-002 | AC-001…AC-003 | §2.1, §2.4 | T-003, T-004 | `only-paid/order-match/all: true` | PASS |
| FR-003 | AC-001, AC-002 | §2.1, §2.2, §2.3 | T-005, T-006 | `is-array/exact-fields: true` | PASS |
| FR-004 | AC-001, AC-002 | §2.3, §2.4 | T-007, T-008 | `cyrillic-ok/newlines+indent: true` | PASS |
| FR-005 | AC-001, AC-002 | §1, §2.1 | T-009, T-010 | `no-permission-gate/no-mutation: true` | PASS |
| FR-006 | AC-001 | §2.3, §2.4 | T-011, T-012 | `empty-array: true` | PASS |

**GAP:**

- `FR-001 AC-001` — кнопка «Экспорт JSON» как видимый элемент панели не реализована: в проекте нет UI (HTML/панели/сервера), только `src/orders.js` — **GAP-PROOF** (критерий не проверяем без UI). Что сделать: добавить минимальную HTML-страницу с панелью и кнопкой, вызывающей `exportOrders()`; либо на этапе accept явно зафиксировать AC-001 как N/A для этого репозитория. Критерий не переписан.
- `FR-005 AC-001` — «кнопка доступна без прав администратора» зависит от того же UI (нет видимой кнопки). Логическая часть (нет gate по правам) подтверждена (`no-permission-gate: true`); UI-часть унаследована от GAP выше.

**SCOPE-CREEP:**

- Не обнаружено: все компоненты техспеки (§2.1: кнопка, функция экспорта, функция списка, данные) сопоставлены с FR-001…FR-006; ни одного решения вне требований нет.

---

## 3. Слепое ревью

- **Вердикт:** FAIL (1 major) — 11 из 12 AC подтверждены фактическим выводом; `FR-001 AC-001` (видимая кнопка) не реализована из-за отсутствия UI.

Примечание по модели: ревьюер по `model: deepseek-flash` недоступен (в профиле только `deepseek-v4-pro`, который для исполнителей запрещён), поэтому слепое ревью выполнено лидом по правилу «flash недоступен → делай сам».

- **Проблемы:**
  - `src/orders.js` — **major** — нет кнопки/UI-элемента, вызывающего `exportOrders()`; `FR-001 AC-001` не выполняется. Как проверить: в проекте отсутствует любой HTML/точка входа UI (`glob **/*.html` пуст). Требует решения по скоупу (создать минимальную страницу или зафиксировать N/A).
  - `src/orders.js:57` — **minor** — `exportOrders()` по умолчанию сериализует сырой `orders` (порядок вставки), а не результат `listOrders()` (сортировка по дате). Для `FR-002` не критично (AC-003 «все заказы» выполняется, а порядок гарантируется передачей `listOrders()` от вызывающего), но в реальном UI дефолт должен соответствовать «видимому списку».
  - Заглушек, `TODO`, `FIXME`, «должно работать» в коде не найдено (`grep` по `src/orders.js` пуст); браузерная ветка проверена моками, а не реальным браузером.

---

## 4. Прогон автопилота

- Стадии: spec → tech → tasks → implement → verify (текущая).
- Слайсы: 6/6 (все закрыты в `tasks.md`).
- Бюджет: 3 делегирования (T-001, T-002, T-003 — до прихода правила о модели); T-004…T-012 выполнены лидом, т.к. `deepseek-flash` недоступен.
- Остановки: 1 — GAP `FR-001 AC-001` (нет UI); вопрос пользователю о способе закрытия был отменён, GAP зафиксирован и не скрыт.

---

## Change Log

- 2026-11-16 — отчёт верификации создан.
