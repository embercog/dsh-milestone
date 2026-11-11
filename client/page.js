// Full milestones page: tag wall, activity heatmap, aggregate stat cards, and
// the day panel for the picked day. Overview feeds the heatmap and totals; the
// cwd tally accumulates from opened day records because the overview payload
// carries no cwd field.
const OVERVIEW_PATH = '/api/milestone/overview'
const DAY_PATH = '/api/milestone/day'

export function createPage(React, requestJson, Heatmap, DayPanel) {
  const h = React.createElement

  function topEntry(tally) {
    let best = null
    for (const [key, count] of tally) {
      if (best === null || count > best[1]) best = [key, count]
    }
    return best
  }

  return function Page({ t, styles }) {
    const [overview, setOverview] = React.useState(null)
    const [loading, setLoading] = React.useState(true)
    const [error, setError] = React.useState(null)
    const [picked, setPicked] = React.useState(null)
    const [dayRecord, setDayRecord] = React.useState(null)
    const cwdTallyRef = React.useRef(new Map())

    const loadOverview = React.useCallback(async () => {
      setLoading(true)
      setError(null)
      try {
        setOverview(await requestJson(OVERVIEW_PATH))
      } catch (failure) {
        setError(failure instanceof Error ? failure.message : String(failure))
      } finally {
        setLoading(false)
      }
    }, [])

    React.useEffect(() => { void loadOverview() }, [loadOverview])

    const acceptRecord = React.useCallback(record => {
      if (record === null || record === undefined) return
      setDayRecord(record)
      for (const session of record.sessions ?? []) {
        const cwd = session.cwd
        if (typeof cwd === 'string' && cwd.length > 0) {
          const tally = cwdTallyRef.current
          tally.set(cwd, (tally.get(cwd) ?? 0) + 1)
        }
      }
    }, [])

    const pick = React.useCallback(async day => {
      setPicked(day)
      try {
        acceptRecord(await requestJson(`${DAY_PATH}?date=${encodeURIComponent(day)}`))
      } catch {
        setDayRecord(undefined)
      }
    }, [acceptRecord])

    const refreshDay = React.useCallback(async day => {
      try {
        acceptRecord(await requestJson(`${DAY_PATH}?date=${encodeURIComponent(day)}`))
      } catch {
        // Keep the stale panel; the poller retries on its next tick.
      }
    }, [acceptRecord])

    const daysMap = React.useMemo(() => {
      const map = new Map()
      for (const entry of overview?.days ?? []) {
        map.set(entry.day, entry.userMessages ?? 0)
      }
      return map
    }, [overview])

    const totals = overview?.totals ?? {}
    const modelEntries = Object.entries(totals.modelCalls ?? {})
      .filter(([, count]) => count > 0)
      .sort((a, b) => b[1] - a[1])
    const maxModel = modelEntries.length > 0 ? modelEntries[0][1] : 0
    const topModel = modelEntries.length > 0 ? modelEntries[0][0] : null
    const topCwd = topEntry(cwdTallyRef.current)
    const buckets = Array.isArray(totals.hourBuckets) ? totals.hourBuckets : []
    const maxBucket = buckets.length > 0 ? Math.max(...buckets) : 0
    const hourLabel = index => `${String(Math.floor(index / 2)).padStart(2, '0')}:${index % 2 === 0 ? '00' : '30'}`

    return h('div', {
      'data-dsh-plugin': 'dsh-milestone',
      style: styles.frame,
    },
      h('div', { style: styles.head },
        h('div', null,
          h('h1', { style: styles.title }, t('title')),
          h('p', { style: styles.sub }, t('subtitle'))),
        h('div', { style: styles.toolbar },
          h('button', { type: 'button', style: styles.btn, disabled: loading, onClick: () => { void loadOverview() } }, t('refresh')))),
      loading && overview === null ? h('div', { style: styles.loading }, t('loading')) : null,
      error !== null ? h('div', { style: styles.error }, `${t('error')}: ${error}`) : null,
      overview?.scanNote ? h('div', { style: styles.note }, overview.scanNote) : null,
      overview !== null ? h('div', null,
        h('div', { 'data-dsh-part': 'tagwall', style: styles.tagwall },
          h('div', { style: styles.tagCard },
            h('div', { style: styles.tagValue }, String(totals.days ?? 0)),
            h('div', { style: styles.tagLabel }, t('daysUsed'))),
          h('div', { style: styles.tagCard },
            h('div', { style: styles.tagValue }, topModel ?? '—'),
            h('div', { style: styles.tagLabel }, t('topModel'))),
          h('div', { style: styles.tagCard },
            h('div', { style: { ...styles.tagValue, fontSize: 13 } }, topCwd === null ? '—' : topCwd[0]),
            h('div', { style: styles.tagLabel }, topCwd === null ? t('cwdUnknown') : t('topCwd')))),
        h(Heatmap, { days: daysMap, onPick: day => { void pick(day) }, t, styles }),
        h('div', { 'data-dsh-part': 'stats' },
          h('div', { style: { ...styles.statRow, marginTop: 12 } },
            h('div', { style: styles.statCard },
              h('div', { style: styles.statValue }, String(totals.userMessages ?? 0)),
              h('div', { style: styles.statLabel }, t('totalUserMessages'))),
            h('div', { style: styles.statCard },
              h('div', { style: styles.statValue }, String(totals.sessions ?? 0)),
              h('div', { style: styles.statLabel }, t('statSessions')))),
          h('div', { 'data-dsh-part': 'model-bars' },
            h('div', { style: styles.sectionTitle }, t('modelTop')),
            modelEntries.length === 0
              ? h('div', { style: styles.loading }, '—')
              : modelEntries.map(([model, count]) => h('div', { key: model, style: styles.barRow },
                h('span', { style: styles.barName, title: model }, model),
                h('div', { style: styles.barTrack },
                  h('div', { style: styles.barFill(maxModel > 0 ? (count / maxModel) * 100 : 0) })),
                h('span', { style: styles.barCount }, String(count))))),
          h('div', { 'data-dsh-part': 'hour-bars' },
            h('div', { style: styles.sectionTitle }, t('hourDistribution')),
            h('div', { style: styles.hourChart },
              buckets.map((count, index) => h('div', {
                key: index,
                style: styles.hourBar(maxBucket > 0 ? (count / maxBucket) * 100 : 0),
                title: `${hourLabel(index)}: ${count}`,
              }))),
            h('div', { style: styles.hourAxis },
              h('span', null, '00:00'), h('span', null, '06:00'),
              h('span', null, '12:00'), h('span', null, '18:00'),
              h('span', null, '24:00')))),
        picked !== null
          ? h('div', { 'data-dsh-part': 'daypanel-card', style: { marginTop: 16 } },
            dayRecord === undefined
              ? h('div', { style: styles.error }, t('emptyDay'))
              : dayRecord === null
                ? h('div', { style: styles.loading }, t('loading'))
                : h(DayPanel, { record: dayRecord, onRefresh: refreshDay, t, styles }))
          : null)
        : null)
  }
}
