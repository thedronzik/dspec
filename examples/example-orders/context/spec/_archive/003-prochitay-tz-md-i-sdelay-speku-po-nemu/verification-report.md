# Verification Report: Экспорт списка заказов в JSON

- **Spec:** `003-prochitay-tz-md-i-sdelay-speku-po-nemu`
- **Date:** 2026-11-16
- **Status:** In Progress

---

## 1. Acceptance criteria

| FR | AC | Проверка | Доказательство | Статус |
|----|----|----------|----------------|--------|
| FR-001 | AC-001 | ручной сценарий: кнопка «Экспорт JSON» видна в панели заказов | `glob **/*.html` пуст; в репозитории нет UI/HTML/панели — проверять нечего | NOT TESTED (GAP-NO-UI) |
| FR-001 | AC-002 | node + мок браузерной ветки `exportOrders()` | `exportFilename()` → `orders.json`; мок: `downloaded: true`, `a.download: orders.json`, `a.download===orders.json: true` | PASS |
| FR-002 | AC-001 | node: `exportOrders(listOrders({status:'paid'}))` | `FR002-AC001 paid-only: true` (2 заказа, оба `paid`) | PASS |
| FR-002 | AC-002 | node: порядок файла vs `listOrders({sort:'total'})` | `FR002-AC002 total-order: 3,1,2,4` (совпадает с экраном) | PASS |
| FR-002 | AC-003 | node: `exportOrders(listOrders())` без фильтра | `FR002-AC003 all-count: 4` (все 4 заказа) | PASS |
| FR-003 | AC-001 | node: `JSON.parse(exportOrders().json)` — тип | `FR003-AC001 is-array: true` | PASS |
| FR-003 | AC-002 | node: сверка набора ключей каждого объекта | `FR003-AC002 five-fields: true` (`customer,date,id,status,total`) | PASS |
| FR-004 | AC-001 | node: наличие кириллицы без искажений | `FR004-AC001 cyrillic: true` (Иванов/Петров/Сидоров в выводе, без `\u`-escape) | PASS |
| FR-004 | AC-002 | node: переносы строк и отступы | `FR004-AC002 newline: true` (`JSON.stringify(list, null, 2)`) | PASS |
| FR-005 | AC-001 | grep прав/ролей + проверка UI | `grep admin\|role\|permission\|auth` → `No matches found`; но UI/кнопки и системы прав в репозитории нет — видимость кнопки непроверяема | NOT TESTED (GAP-NO-UI) |
| FR-005 | AC-002 | node: сверка `orders` до/после экспорта | `FR005-AC002 no-mutation: true` | PASS |
| FR-006 | AC-001 | node: `exportOrders([])` | `FR006-AC001 empty: true | filename: orders.json` | PASS |
| FR-007 | AC-001 | node: 150 заказов → лимит 100 | `FR007-AC001 limit100: true | big-unmutated: true` (100 записей id 1..100 в порядке, вход не мутирован) | PASS |
| FR-007 | AC-002 | node: ≤100 заказов → все | `FR007-AC002 le100-default: true | exact100: true` | PASS |

_`PASS` без непустого доказательства запрещён. Для `FAIL` — наблюдаемое расхождение._

Команда прогона: `& 'C:\nvm4w\nodejs\node.exe' --input-type=module -e "import('./src/orders.js').then(...)"` — фактический вывод приведён построчно в столбце «Доказательство». Браузерная ветка проверена моком `document`/`URL`/`Blob`.

---

## 2. Сверка tech ↔ functional (reconcile)

| FR | AC | Раздел техспеки | Задачи | Доказательство | Статус |
|----|----|-----------------|--------|----------------|--------|
| FR-001 | AC-001, AC-002 | §2.1, §2.3, §2.4 | T-001, T-002 | `exportFilename` (src/orders.js:34-37) → `orders.json`; AC-002 PASS, AC-001 NOT TESTED | GAP-PROOF (AC-001) |
| FR-002 | AC-001…AC-003 | §2.1, §2.4 | T-003, T-004 | `paid-only / total-order / all-count: true` | PASS |
| FR-003 | AC-001, AC-002 | §2.1, §2.2, §2.3 | T-005, T-006 | `is-array / five-fields: true` | PASS |
| FR-004 | AC-001, AC-002 | §2.3, §2.4 | T-007, T-008 | `cyrillic / newline: true` | PASS |
| FR-005 | AC-001, AC-002 | §1, §2.1 | T-009, T-010 | `no-mutation: true`; `grep` прав пуст; AC-001 NOT TESTED | GAP-PROOF (AC-001) |
| FR-006 | AC-001 | §2.3, §2.4 | T-011, T-012 | `empty: true` + `filename: orders.json` | PASS |
| FR-007 | AC-001, AC-002 | §2.3, §2.4 | T-013, T-014 | `limit100 / le100-default / exact100: true` | PASS |

**GAP:**

- `FR-001 AC-001` — кнопка «Экспорт JSON» как видимый элемент панели не реализована: в репозитории нет UI (HTML/панели/сервера), только `src/orders.js` — **GAP-PROOF** (критерий не проверяем без UI). Что сделать: добавить минимальную HTML-страницу с панелью и кнопкой, вызывающей `exportOrders()`; либо на этапе accept явно зафиксировать AC-001 как N/A для этого репозитория. Критерий не переписан.
- `FR-005 AC-001` — «кнопка доступна без прав администратора» зависит от того же UI (нет видимой кнопки) и от системы прав, которой в репозитории тоже нет. Логическая часть (нет gate по правам) подтверждена (`grep admin|role|permission|auth` → `No matches found`); UI-часть унаследована от GAP выше — **GAP-PROOF**.

**SCOPE-CREEP:**

- Не обнаружено: все компоненты техспеки (§2.1: кнопка, функция экспорта, функция списка, данные) сопоставлены с FR-001…FR-007; ни одного решения вне требований нет. В техспеке нет лишних технологий/зависимостей (клиентский подход, без сервера).

---

## 3. Слепое ревью

- **Вердикт:** FAIL (3 major, 4 minor). Функциональная часть экспорта корректна; не выполнены FR-001 AC-001 и FR-005 AC-001 (нет UI-слоя), и `tasks.md` преждевременно отмечает T-001/T-002 закрытыми.

- **Проблемы:**

| Файл:строка | Severity | Проблема | Как проверить |
|---|---|---|---|
| `src/orders.js` (нет UI-файла) | major | FR-001 AC-001: кнопки/панели нет, браузерная ветка `:63-74` никем не вызывается | `glob **/*.html` → пусто |
| `tasks.md:14-15` | major | T-001 «Добавить кнопку» и T-002 «проверить, что кнопка видна» отмечены `[x]`, хотя кнопки нет | сопоставить с отсутствием UI |
| `src/orders.js` | major | FR-005 AC-001: кнопки и системы прав нет; логическая часть (нет gate) подтверждена, UI-часть — нет | `grep admin\|role\|permission\|auth` → нет совпадений |
| `tasks.md` + `verification-report.md` | minor | Проверки не воспроизводимы: тест-раннера/тестовых файлов нет, скрипты прогона временные и удалены | `glob **/*test*` → пусто |
| `src/orders.js:34-37` | minor | `exportFilename(date)` + `void date` — мёртвый параметр ради совместимости | прочитать функцию |
| `src/orders.js:54` | minor | `exportOrders()` по умолчанию экспортирует сырой `orders` (порядок вставки), а не `listOrders()`; совпадение с сортировкой по дате сейчас случайно | `exportOrders()` ids `[1,2,3,4]` |
| `verification-report.md` | minor | FR-004 AC-001 проверен как строка в памяти, а не «файл, открытый в редакторе» | фактического файла на диске нет |

Заглушек/TODO/FIXME/«должно работать» в коде нет (`grep` пуст).

---

## 4. Прогон автопилота

- Стадии: spec → tech → tasks → implement → verify (текущая).
- Слайсы: 7/7 (все закрыты в `tasks.md`).
- Бюджет: 14 делегирований (T-001…T-014, все на `deepseek-flash`; coder `off`, reviewer `low`) + 1 ревьюер.
- Остановки: 1 — GAP `FR-001 AC-001`/`FR-005 AC-001` (нет UI-слоя), зафиксирован как GAP-PROOF, не скрыт.

---

## Change Log

- 2026-11-16 — отчёт верификации создан.
