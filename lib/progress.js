/**
 * Прогресс по `tasks.md`: слайсы и задачи. Вынесено из `checks.js`, чтобы
 * проверки спеки не росли вместе с производными счётчиками.
 */

import { parseSlices } from './markdown.js'

/**
 * Прогресс по tasks.md. Слайс закрыт, когда закрыты все его задачи.
 *
 * @param {string} tasksText
 * @returns {{ slicesDone: number, slicesTotal: number, tasksDone: number, tasksTotal: number, currentTask: string | null }}
 */
export function progress(tasksText) {
  const { slices } = parseSlices(tasksText)
  let slicesDone = 0
  let tasksDone = 0
  let tasksTotal = 0
  let currentTask = null
  for (const slice of slices) {
    if (slice.tasks.length > 0 && slice.tasks.every((task) => task.done)) slicesDone += 1
    for (const task of slice.tasks) {
      tasksTotal += 1
      if (task.done) tasksDone += 1
      else if (currentTask === null) currentTask = task.id
    }
  }
  return { slicesDone, slicesTotal: slices.length, tasksDone, tasksTotal, currentTask }
}
