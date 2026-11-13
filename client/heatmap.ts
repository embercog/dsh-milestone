// GitHub-style activity heatmap over the last 371 days (53 Monday-aligned
// week columns). `days` is a Map from `YYYY-MM-DD` to the day's user-message
// count; picking a cell reports the day back through `onPick`.
import type * as React from 'react'
import type { MilestoneStyles } from './styles.ts'
import { useLocale } from './locale.ts'
import type { LocaleValue } from './locale.ts'

export type ReactApi = typeof React

export interface HeatmapProps {
  days: Map<string, number>
  onPick: (day: string) => void
  locale: React.Context<LocaleValue>
  styles: MilestoneStyles
}

interface HeatCellEntry {
  key: string
  count: number
  future: boolean
}

interface HeatColumn {
  monthStartKey: string | null
  days: HeatCellEntry[]
}

interface MonthCell {
  key: string
  label: string
}

export function createHeatmap(React: ReactApi) {
  const h = React.createElement

  function pad(value: number): string {
    return String(value).padStart(2, '0')
  }

  function dayKey(date: Date): string {
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
  }

  function level(count: number): number {
    if (count <= 0) return 0
    if (count <= 3) return 1
    if (count <= 8) return 2
    if (count <= 15) return 3
    return 4
  }

  // Returns 53 columns; each column is an array of 7 entries starting on a
  // Monday, so the whole grid is 371 candidate days. Entries before the
  // one-year cutoff (today - 364 days) and after today render as nothing,
  // like the TRAE grid.
  function buildColumns(days: Map<string, number>): HeatColumn[] {
    const today = new Date()
    const todayKey = dayKey(today)
    const cutoff = new Date(today)
    cutoff.setDate(cutoff.getDate() - 364)
    const cutoffKey = dayKey(cutoff)
    const cursor = new Date(today)
    cursor.setDate(cursor.getDate() - 370)
    const weekday = cursor.getDay()
    const offsetToMonday = (weekday + 6) % 7
    cursor.setDate(cursor.getDate() - offsetToMonday)
    const columns: HeatColumn[] = []
    // End at the Sunday of today's week so the current week is never truncated
    // by a fixed 53-column count.
    const end = new Date(today)
    end.setDate(end.getDate() + (7 - ((end.getDay() + 6) % 7)) - 1)
    const endKey = dayKey(end)
    while (dayKey(cursor) <= endKey) {
      const column: HeatCellEntry[] = []
      let firstOfMonth: string | null = null
      for (let day = 0; day < 7; day++) {
        const key = dayKey(cursor)
        if (cursor.getDate() === 1) firstOfMonth = key
        column.push({
          key,
          count: days.get(key) ?? 0,
          future: key > todayKey || key < cutoffKey,
        })
        cursor.setDate(cursor.getDate() + 1)
      }
      columns.push({ monthStartKey: firstOfMonth, days: column })
    }
    return columns
  }

  return function Heatmap({ days, onPick, locale, styles }: HeatmapProps) {
  const t = useLocale(React, locale)
    const columns = React.useMemo(() => buildColumns(days), [days])
    // Heatmap labels stay English regardless of locale: CJK month names have
    // uneven glyph widths that break the flexGrow label alignment, and the
    // three-letter month / single-letter weekday grid is the GitHub convention
    // this component follows.
    const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
    const dayLabels = ['M', 'T', 'W', 'T', 'F', 'S', 'S']
    const monthLabel = (key: string): string => monthNames[Number(key.slice(5, 7)) - 1] ?? ''
    // Labels always derive from the column's own month-start day, never from
    // the column's Monday, which usually sits in the previous month.
    const monthCells: Array<MonthCell | null> = []
    let lastLabeledMonth: string | null = null
    for (const column of columns) {
      if (column.monthStartKey !== null) {
        const month = column.monthStartKey.slice(0, 7)
        if (month !== lastLabeledMonth) {
          lastLabeledMonth = month
          monthCells.push({ key: column.days[0].key, label: monthLabel(column.monthStartKey) })
        } else {
          monthCells.push(null)
        }
      } else {
        monthCells.push(null)
      }
    }
    // Edge columns like the TRAE grid: the first and last (partial) columns get
    // the boundary month name too, so the row reads Nov … Nov instead of
    // starting blank when the window opens mid-month. Skip an edge label whose
    // month equals the nearest already-placed label (adjacent duplicates).
    if (monthCells.length > 0) {
      if (monthCells[0] === null) {
        const label = monthLabel(columns[0].days[0].key)
        const nextLabel = monthCells.find(cellEntry => cellEntry !== null)?.label
        if (label !== nextLabel) {
          monthCells[0] = { key: columns[0].days[0].key, label }
        }
      }
      const last = monthCells.length - 1
      if (monthCells[last] === null) {
        const lastDay = columns[last].days[columns[last].days.length - 1]
        const label = monthLabel(lastDay.key)
        const prevLabel = [...monthCells].reverse().find(cellEntry => cellEntry !== null)?.label
        if (label !== prevLabel) {
          monthCells[last] = { key: columns[last].days[0].key, label }
        }
      }
    }

    const cell = (entry: HeatCellEntry) => {
      // Out-of-window days (future, and leading days before the one-year
      // cutoff) render an invisible spacer so every column keeps 7 rows and
      // dates stay on their weekday row; only the box is hidden.
      if (entry.future) return h('div', { key: entry.key, style: { ...styles.heatCell0, visibility: 'hidden' } })
      if (entry.count <= 0) {
        return h('div', { key: entry.key, style: styles.heatCell0, title: `${entry.key}: 0 ${t('timesQa')}` })
      }
      const lvl = level(entry.count)
      return h('button', {
        key: entry.key,
        type: 'button',
        style: styles.heatCell(lvl),
        title: `${entry.key}: ${entry.count} ${t('timesQa')}`,
        'aria-label': `${entry.key}: ${entry.count}`,
        onClick: () => onPick(entry.key),
      })
    }

    return h('div', { 'data-dsh-part': 'heatmap' },
      // Two columns so the month row shares the labels column offset: the left
      // column reserves the same width above the labels, keeping months aligned
      // with the grid.
      h('div', { style: styles.heatBody },
        h('div', { style: styles.heatDayLabels, 'aria-hidden': 'true' },
          h('div', { style: styles.heatMonthLabelSpacer }),
          // Row labels like the TRAE-style grid: mark Mon/Wed/Fri, leave the rest blank.
          [0, 1, 2, 3, 4, 5, 6].map(row => h('span', {
            key: row,
            style: styles.heatDayLabel,
          }, row % 2 === 0 ? (dayLabels[row] ?? '') : ''))),
        h('div', { style: styles.heatMain },
          // Month labels are absolutely positioned at their column's exact
          // offset (index * cell 12px + gap 3px): flexGrow distributes leftover
          // space across labeled columns only, which drifts when the gap
          // between two labels varies.
          h('div', { style: styles.heatMonthRow },
            monthCells.map((cellEntry, index) => cellEntry === null ? null : h('div', {
              key: columns[index].days[0].key,
              style: { ...styles.heatMonthLabel, left: index * 15, position: 'absolute', overflow: 'visible', whiteSpace: 'nowrap' },
            }, cellEntry.label))),
          h('div', { style: styles.heatGrid },
            columns.map((column, index) => h('div', { key: columns[index].days[0].key, style: styles.heatWeek },
              column.days.map(cell))),
          ),
        ),
      ),
      h('div', { style: styles.legend },
        t('less'),
        [0, 1, 2, 3, 4].map(lvl => h('span', { key: lvl, style: styles.legendCell(lvl) })),
        t('more')),
    )
  }
}
