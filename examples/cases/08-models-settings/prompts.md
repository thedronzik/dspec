# Кейс 08: настройки через /dspec settings

---

## Шаг 1. Посмотреть

**Пользователь:**
> /dspec settings

**Плагин:**
```text
Настройки dspec:
  evidence: required
  review: advisory
  reviewMinSlices: 5
  batching: slice
  slicesPerRun: 0
  regressionSlice: false

Модели (рекомендации; сам выбор модели — в селекторе UI):
  оркестратор: deepseek-official/deepseek-flash effort=high
  исполнители: deepseek-flash / off (ревью/тесты — low)

Изменение: /dspec settings review=blocking · orchestrator.reasoningEffort=high
```

---

## Шаг 2. Изменить

**Пользователь:**
> /dspec settings review=blocking

**Плагин:** пишет `.dspec/config.json`, показывает обновлённый список.

---

## Шаг 3. Ошибка

**Пользователь:**
> /dspec settings review=maybe

**Плагин:** `значение review должно быть одно из: off, advisory, blocking`.

---

## Что показывает кейс

1. Настройки видны и меняются одной командой, без правки профиля.
2. Значения валидируются: неверное — ошибка со списком допустимых.
3. Настройки живут в `.dspec/config.json` и переживают сессии.
