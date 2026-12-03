# Правила работы над dspec

## Релиз

1. Версия выпускается **только после** `/dspec accept`: у активной спеки в
   `context/spec/<id>/functional-spec.md` стоит `Status: Completed`.
   `scripts/release.mjs` проверяет это и без приёмки падает, не создавая тег.
2. Каждая версия — запись в `CHANGELOG.md` (`## <версия> — <дата>` + список).
   Аннотация git-тега содержит тот же текст.
3. Пуш ветки и тега — часть релиза, а не повседневной правки: до приёмки не пушить.

## Установка

После установки или обновления плагина в профиле — проверить целостность:

```powershell
pwsh -File D:\YandexDisk\deepseek-harness\default-workspace\scripts\check-profile.ps1 -Profile <name>
```

## Тесты

`node test/verify.mjs`, `node --test test/release.test.mjs`, `node examples/check.mjs`.
Node нет в PATH: `$env:ELECTRON_RUN_AS_NODE='1'; & $env:DSH_NODE_EXECUTABLE ...`.
