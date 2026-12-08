/**
 * Готовая строка прогресса для ответа этапа: производный вид из `tasks.md` и
 * спеки, а не пересказ артефактов. Идея из AWOS: человеку показывают `N/Total`,
 * а не заставляют считать по файлам. Нет данных — пустая строка.
 */

import { readFile } from 'node:fs/promises'
import path from 'node:path'

import { progress } from './checks.js'
import { markdownDefinitions } from './markdown.js'

/**
 * @param {{ workspace?: string, specDir?: string, specText?: string, quick?: boolean }} input
 * @returns {Promise<string>}
 */
export async function progressLine({ workspace, specDir, specText, quick = false }) {
  if (typeof workspace !== 'string' || workspace === '' || typeof specDir !== 'string' || specDir === '') return ''
  const dir = path.resolve(workspace, specDir)
  const tasksText = await readFile(path.join(dir, 'tasks.md'), 'utf8').catch(() => '')
  const counts = progress(tasksText)
  // Пока плана нет, FR/AC из шаблона ещё не объём: у plan статус появится
  // после заполнения tasks.md. У quick задач нет по замыслу — считаем AC.
  if (counts.tasksTotal === 0 && quick !== true) return ''
  // Считаем определения, а не упоминания: FR/AC в Change Log, примерах и прозе
  // не должны раздувать прогресс (та же грамматика, что у checkSpec).
  const { frs, acs } = markdownDefinitions(String(specText))
  const parts = []
  if (counts.slicesTotal > 0) parts.push(`слайсы ${counts.slicesDone}/${counts.slicesTotal}`)
  if (counts.tasksTotal > 0) parts.push(`задачи ${counts.tasksDone}/${counts.tasksTotal}`)
  if (frs.size > 0) parts.push(`FR ${frs.size}`)
  if (acs.size > 0) parts.push(`AC ${acs.size}`)
  return parts.join(', ')
}
