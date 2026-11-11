// GitHub-style activity heatmap over the last 371 days (53 Monday-aligned
// week columns). `days` is a Map from `YYYY-MM-DD` to the day's user-message
// count; picking a cell reports the day back through `onPick`.
export function createHeatmap(React) {
  const h = React.createElement

  function pad(value) {
    return String(value).padStart(2, '0')
  }

  function dayKey(date) {
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
  }

  function level(count) {
    if (count <= 0) return 0
    if (count <= 3) return 1
    if (count <= 8) return 2
    if (count <= 15) return 3
    return 4
  }

  // Returns 53 columns; each column is an array of 7 `{ key, count, future }`
  // entries starting on a Monday, so the whole grid is 371 candidate days.
  function buildColumns(days) {
    const today = new Date()
    const todayKey = dayKey(today)
    const cursor = new Date(today)
    cursor.setDate(cursor.getDate() - 370)
    const weekday = cursor.getDay()
    const offsetToMonday = (weekday + 6) % 7
    cursor.setDate(cursor.getDate() - offsetToMonday)
    const columns = []
    for (let week = 0; week < 53; week++) {
      const column = []
      let firstOfMonth = null
      for (let day = 0; day < 7; day++) {
        const key = dayKey(cursor)
        if (cursor.getDate() === 1) firstOfMonth = key
        column.push({
          key,
          count: days.get(key) ?? 0,
          future: key > todayKey,
          monthStart: firstOfMonth === key && day === cursor.getDate() - 1,
        })
        cursor.setDate(cursor.getDate() + 1)
      }
      columns.push({ monthStartKey: firstOfMonth, days: column })
    }
    return columns
  }

  const MONTH_NAMES = ['1月', '2月', '3月', '4月', '5月', '6月', '7月', '8月', '9月', '10月', '11月', '12月']
  const MONTH_NAMES_EN = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

  function monthLabel(key, en) {
    const month = Number(key.slice(5, 7))
    const names = en ? MONTH_NAMES_EN : MONTH_NAMES
    return names[month - 1] ?? ''
  }

  return function Heatmap({ days, onPick, t, styles }) {
    const columns = React.useMemo(() => buildColumns(days), [days])
    const monthCells = []
    let lastLabeledMonth = null
    for (const column of columns) {
      if (column.monthStartKey !== null) {
        const month = column.monthStartKey.slice(0, 7)
        if (month !== lastLabeledMonth) {
          lastLabeledMonth = month
          monthCells.push({ key: column.days[0].key, label: monthLabel(column.monthStartKey, false) })
        } else {
          monthCells.push(null)
        }
      } else {
        monthCells.push(null)
      }
    }
    const enMonths = monthCells.map(cell => (cell === null ? null : monthLabel(cell.key, true)))

    const cell = entry => {
      if (entry.future) return h('div', { key: entry.key, style: { ...styles.heatCell0, visibility: 'hidden' } })
      if (entry.count <= 0) {
        return h('div', { key: entry.key, style: styles.heatCell0, title: `${entry.key}: 0` })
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
      h('div', { style: styles.heatMonthRow },
        monthCells.map((cellEntry, index) => h('div', {
          key: columns[index].days[0].key,
          style: { ...styles.heatMonthLabel, width: 0, flexGrow: cellEntry === null ? 0 : 1, overflow: 'visible', whiteSpace: 'nowrap' },
        }, cellEntry === null ? null : enMonths[index]))),
      h('div', { style: styles.heatGrid },
        columns.map((column, index) => h('div', { key: columns[index].days[0].key, style: styles.heatWeek },
          column.days.map(cell))),
      ),
      h('div', { style: styles.legend },
        t('less'),
        [0, 1, 2, 3, 4].map(lvl => h('span', { key: lvl, style: styles.legendCell(lvl) })),
        t('more')),
    )
  }
}
