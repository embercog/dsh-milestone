// Full milestones page: tag wall, activity heatmap, aggregate stat cards, and
// the day panel for the picked day. Overview feeds the heatmap and totals,
// including the cwd tally for the top working directory tag.
import type * as React from 'react'
import type { DayRecord, OverviewBody } from './types.ts'
import { useLocale } from './locale.ts'
import type { LocaleValue } from './locale.ts'
import type { MilestoneStyles } from './styles.ts'
import type { ReactApi } from './heatmap.ts'
import type { HeatmapProps } from './heatmap.ts'
import type { DayPanelProps, RequestJson } from './daypanel.ts'

const OVERVIEW_PATH = '/api/milestone/overview'
const DAY_PATH = '/api/milestone/day'

interface PageProps {
  locale: React.Context<LocaleValue>
  styles: MilestoneStyles
}

type HeatmapComponent = (props: HeatmapProps) => React.ReactElement | null
type DayPanelComponent = (props: DayPanelProps) => React.ReactElement | null

export function createPage(
  React: ReactApi,
  requestJson: RequestJson,
  Heatmap: HeatmapComponent,
  DayPanel: DayPanelComponent,
) {
  const h = React.createElement

  function topEntry(tally: Map<string, number>): [string, number] | null {
    let best: [string, number] | null = null
    for (const [key, count] of tally) {
      if (best === null || count > best[1]) best = [key, count]
    }
    return best
  }

  // Panel switches remount this component. Cached outside the component so a
  // remount renders the previous data instantly and only refreshes in the
  // background; without it every entry flashes an empty loading state.
  const cache: { overview: OverviewBody | null } = {
    overview: null,
  }

  return function Page({ locale, styles }: PageProps) {
  const t = useLocale(React, locale)
    // Seed from the cache so a remount paints data on the first frame.
    const overviewState = React.useState<OverviewBody | null>(cache.overview)
    const overview = overviewState[0]
    const setOverview = overviewState[1]
    const loadingState = React.useState(cache.overview === null)
    const loading = loadingState[0]
    const setLoading = loadingState[1]
    const errorState = React.useState<string | null>(null)
    const error = errorState[0]
    const setError = errorState[1]
    const pickedState = React.useState<string | null>(null)
    const picked = pickedState[0]
    const setPicked = pickedState[1]
    const recordState = React.useState<DayRecord | null | undefined>(null)
    const dayRecord = recordState[0]
    const setDayRecord = recordState[1]

    const loadOverview = React.useCallback(async () => {
      // With cached data this is a background refresh: never blank the panel.
      if (cache.overview === null) setLoading(true)
      setError(null)
      try {
        const next = await requestJson(OVERVIEW_PATH) as OverviewBody
        cache.overview = next
        setOverview(next)
      } catch (failure) {
        setError(failure instanceof Error ? failure.message : String(failure))
      } finally {
        setLoading(false)
      }
    }, [])

    React.useEffect(() => { void loadOverview() }, [loadOverview])

    const acceptRecord = React.useCallback((record: DayRecord | null | undefined) => {
      if (record === null || record === undefined) return
      setDayRecord(record)
    }, [setDayRecord])

    const pick = React.useCallback(async (day: string) => {
      setPicked(day)
      try {
        acceptRecord(await requestJson(`${DAY_PATH}?date=${encodeURIComponent(day)}`) as DayRecord)
      } catch {
        setDayRecord(undefined)
      }
    }, [acceptRecord, setDayRecord, setPicked])

    const refreshDay = React.useCallback(async (record: DayRecord) => {
      const day = record.day
      try {
        acceptRecord(await requestJson(`${DAY_PATH}?date=${encodeURIComponent(day)}`) as DayRecord)
      } catch {
        // Keep the stale panel; the poller retries on its next tick.
      }
    }, [acceptRecord])

    const daysMap = React.useMemo(() => {
      const map = new Map<string, number>()
      for (const entry of overview?.days ?? []) {
        map.set(entry.day, entry.userMessages ?? 0)
      }
      return map
    }, [overview])

    const totals = overview?.totals ?? { days: 0, userMessages: 0, sessions: 0, modelCalls: {}, hourBuckets: [] }
    const modelEntries = Object.entries(totals.modelCalls ?? {})
      .filter(([, count]) => count > 0)
      .sort((a, b) => b[1] - a[1])
    const maxModel = modelEntries.length > 0 ? modelEntries[0][1] : 0
    const topModel = modelEntries.length > 0 ? modelEntries[0][0] : null
    // The host aggregates one cwd count per session appearance; the tag shows the most-used directory.
    const topCwd = topEntry(new Map(Object.entries(totals.cwdCounts ?? {}).filter(([, count]) => count > 0)))
    const buckets = Array.isArray(totals.hourBuckets) ? totals.hourBuckets : []
    const maxBucket = buckets.length > 0 ? Math.max(...buckets) : 0
    const hourLabel = (index: number): string =>
      `${String(Math.floor(index / 2)).padStart(2, '0')}:${index % 2 === 0 ? '00' : '30'}`

    // Two-layer page frame like the digest/system pages: the root spans the
    // slot and owns the vertical scroll, the inner column caps width and
    // centres; the head row carries the top inset.
    return h('div', {
      'data-dsh-plugin': 'dsh-milestone',
      style: styles.scroll,
    },
      h('div', { style: styles.frame },
        h('div', { style: styles.head },
        h('div', null,
          h('h1', { style: styles.title }, t('title')),
          h('p', { style: styles.sub }, t('subtitle'))),
        h('div', { style: styles.toolbar },
          h('button', { type: 'button', style: styles.btn, disabled: loading, onClick: () => { void loadOverview() } },
            h('svg', { width: 13, height: 13, 'data-icon': 'dsw-icon-refresh-outline-regular', 'aria-hidden': true, style: styles.btnIcon },
              h('use', { href: '#dsw-icon-refresh-outline-regular' })),
            t('refresh')))),
      loading && overview === null ? h('div', { style: styles.loading }, t('loading')) : null,
      error !== null ? h('div', { style: styles.error }, `${t('error')}: ${error}`) : null,
      overview?.scanNote ? h('div', { style: styles.note }, overview.scanNote) : null,
      overview !== null ? h('div', null,
        h('div', { 'data-dsh-part': 'overview-section', style: styles.section },
          h('div', { style: styles.sectionTitle }, t('overview')),
          h('div', { 'data-dsh-part': 'tagwall', style: styles.tagwall },
            h('div', { style: styles.tagCard },
              h('div', { style: styles.tagValue }, String(totals.days ?? 0)),
              h('div', { style: styles.tagLabel }, t('daysUsed'))),
            h('div', { style: styles.tagCard },
              h('div', { style: styles.tagValue }, topModel ?? '—'),
              h('div', { style: styles.tagLabel }, t('topModel'))),
            h('div', { style: styles.tagCard },
              h('div', { style: { ...styles.tagValue, fontSize: 13 } }, topCwd === null ? '—' : topCwd[0]),
              h('div', { style: styles.tagLabel }, topCwd === null ? t('cwdUnknown') : t('topCwd'))))),
        h('div', { 'data-dsh-part': 'heatmap-section', style: styles.section },
          h('div', { style: styles.sectionTitle }, t('heatmapTitle')),
          h(Heatmap, { days: daysMap, onPick: (day: string) => { void pick(day) }, locale, styles })),
        h('div', { 'data-dsh-part': 'stats', style: styles.section },
          h('div', { style: styles.statRow },
            h('div', { style: styles.statCard },
              h('div', { style: styles.statValue }, String(totals.userMessages ?? 0)),
              h('div', { style: styles.statLabel }, t('totalUserMessages'))),
            h('div', { style: styles.statCard },
              h('div', { style: styles.statValue }, String(totals.sessions ?? 0)),
              h('div', { style: styles.statLabel }, t('statSessions')))),
          h('div', { 'data-dsh-part': 'model-bars', style: styles.subsection },
            h('div', { style: styles.sectionTitle }, t('modelTop')),
            modelEntries.length === 0
              ? h('div', { style: styles.loading }, '—')
              : modelEntries.map(([model, count]) => h('div', { key: model, style: styles.barRow },
                h('span', { style: styles.barName, title: model }, model),
                h('div', { style: styles.barTrack },
                  h('div', { style: styles.barFill(maxModel > 0 ? (count / maxModel) * 100 : 0) })),
                h('span', { style: styles.barCount }, String(count))))),
          h('div', { 'data-dsh-part': 'hour-bars', style: styles.subsection },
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
                : h(DayPanel, { record: dayRecord, onRefresh: refreshDay, locale, styles }))
          : null)
        : null))
  }
}
