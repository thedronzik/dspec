# Проект

Короткая карта проекта для этапов dspec.

- **Стек:** JavaScript на ES-модулях, Node.js >=22; пакет @thedronzik/dspec 1.9.4, внешних зависимостей нет — `package.json`.
- **Проверка:** `npm test` = `node test/verify.mjs && node --test test/release.test.mjs && node examples/check.mjs`; сейчас это `OK: 159 тестов`, 6/6 release и `OK: проверено кейсов — 1`; падение — assert или ненулевой код; объём промптов — `node bench/prompt-cost.mjs`.
- **Структура:** регистрация команд и баррель — `lib/index.js`; команды — `lib/commands/` (`context.js`, `status.js`, `spec.js`, `workflow.js`, `settings.js`, `project.js`, `repair.js`); сообщения этапов — `lib/stage-message.js`, `lib/approval.js`, `lib/deliver.js`; панель — `lib/panel.js`; разбор markdown — `lib/markdown.js`; проверки — `lib/checks.js`; стадии — `lib/router.js`; состояние — `lib/state.js`; PROJECT.md — `lib/project.js`; настройки — `lib/settings.js`; починка — `lib/repair.js`; цитата и панель — `lib/status-ui.js`; релиз — `lib/release.js`; слаг и ссылки — `lib/slug.js`, `lib/links.js`; тесты — `test/verify.mjs` + `test/verify/*.mjs` и `test/release.test.mjs`; тексты этапов — `prompts/`, шаблоны — `templates/`, примеры — `examples/`, релиз — `scripts/release.mjs`, замер промптов — `bench/prompt-cost.mjs`.
- **Конвенции:** ESM (`type: module`), без внешних зависимостей; тесты на node:assert/strict и node:test; проверки возвращают `{ ok, problems }`, а не бросают исключения; заготовки — только `{{…}}` с латинским именем заглавными, угловые скобки — обычный текст; модули `lib/` не длиннее 400 строк; комментарии и сообщения — по-русски.
- **Не делать:** не выпускать версию и не пушить ветку или тег до `/dspec accept`; тесты не должны требовать DSH или модель.
