/**
 * Сводка токенов из NDJSON-событий headless-прогона DSH.
 *
 * Использование:
 *   dsh --profile headless --json "задача" > turn1.jsonl
 *   node bench/parse-usage.mjs turn1.jsonl [turn2.jsonl ...]
 *
 * Считает по событиям `status/step_end`, где DSH отдаёт usage конкретного шага.
 * `billed` = вход + выход (платится по полному тарифу), `processed` = всё вместе
 * с кэш-чтениями (кэш дешевле, но объём показывает нагрузку на контекст).
 */

import { readFileSync } from 'node:fs'

let billed = 0
let processed = 0
let steps = 0

for (const file of process.argv.slice(2)) {
  const lines = readFileSync(file, 'utf8').split(/\r?\n/)
  let fileBilled = 0
  let fileProcessed = 0
  let fileSteps = 0
  for (const line of lines) {
    if (line.trim() === '') continue
    let event
    try {
      event = JSON.parse(line)
    } catch {
      continue
    }
    if (event.type !== 'status' || event.phase !== 'step_end' || event.usage === undefined) continue
    const usage = event.usage
    fileSteps += 1
    fileBilled += usage.inputTokens + usage.outputTokens
    fileProcessed += usage.inputTokens + usage.outputTokens + usage.cacheReadTokens + usage.cacheWriteTokens
  }
  steps += fileSteps
  billed += fileBilled
  processed += fileProcessed
  console.log(
    `${file}: шагов ${fileSteps}, биллинг ${fileBilled}, обработано ${fileProcessed}`,
  )
}

console.log(`ИТОГО: шагов ${steps}, биллинг ${billed}, обработано ${processed}`)
