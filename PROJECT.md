# Проект

Короткая карта проекта для этапов dspec.

- **Стек:** JavaScript на ES-модулях, Node.js >=22; пакет @thedronzik/dspec 1.5.0, внешних зависимостей нет — `package.json`.
- **Проверка:** `npm test` = `node test/verify.mjs && node --test test/release.test.mjs && node examples/check.mjs`; все три шага дают код 0, падение — assert или ненулевой код.
- **Структура:** код плагина — `lib/index.js` (команды и промпты), `lib/router.js` (стадии), `lib/state.js` (состояние спек), `lib/checks.js` (проверки артефактов), `lib/project.js` (этот файл), `lib/release.js` (выпуск); тесты — `test/verify.mjs` и `test/release.test.mjs`; тексты этапов — `prompts/`, шаблоны — `templates/`, примеры — `examples/`, релиз — `scripts/release.mjs`.
- **Конвенции:** ESM (`type: module`), без внешних зависимостей; тесты на node:assert/strict и node:test; проверки возвращают `{ ok, problems }`, а не бросают исключения; комментарии и сообщения — по-русски.
- **Не делать:** не выпускать версию и не пушить ветку или тег до `/dspec accept`; тесты не должны требовать DSH или модель.
