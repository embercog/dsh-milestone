// Day detail panel: stats row, per-model bars, session list, then the brief and
// detail report blocks. While either report is still generating, the panel
// polls /api/milestone/day every 5 seconds until both settle.
import type * as React from 'react'
import type { DayRecord, GenStatus } from './types.js'
import { useLocale } from './locale.js'
import type { LocaleValue } from './locale.js'
import type { MilestoneStyles } from './styles.js'
import type { ReactApi } from './heatmap.js'

const DAY_PATH = '/api/milestone/day'
const REGENERATE_PATH = '/api/milestone/regenerate'

const POLL_TICKS_MAX = 60

export type RequestJson = (path: string, init?: RequestInit) => Promise<unknown>

export interface DayPanelProps {
  record: DayRecord
  onRefresh: (record: DayRecord) => Promise<void> | void
  locale: React.Context<LocaleValue>
  styles: MilestoneStyles
}

interface ReportBlockProps {
  title: string
  status: GenStatus
  text?: string
  onRegenerate?: () => void
  onGenerate?: () => void
  locale: React.Context<LocaleValue>
  styles: MilestoneStyles
}

function sortedModels(modelCalls: Record<string, number>): Array<[string, number]> {
  return Object.entries(modelCalls ?? {})
    .filter(([, count]) => count > 0)
    .sort((a, b) => b[1] - a[1])
}

export function createDayPanel(React: ReactApi, requestJson: RequestJson) {
  const h = React.createElement

  function ReportBlock({ title, status, text, onRegenerate, onGenerate, locale, styles }: ReportBlockProps) {
    const t = useLocale(React, locale)
    const part = title === t('brief') ? 'brief' : 'detail'
    if (status === 'done') {
      const body = typeof text === 'string' && text.length > 0
        ? text
        : (typeof text === 'object' && text !== null ? JSON.stringify(text, null, 2) : '')
      return h('div', { 'data-dsh-part': part, style: styles.sessionCard },
        h('div', { style: styles.sessionTitle }, title),
        body.length > 0
          ? h('pre', { style: styles.pre }, body)
          : h('div', { style: styles.statusDoneText }, t('emptyDay')))
    }
    if (status === 'pending') {
      return h('div', { 'data-dsh-part': part, style: styles.sessionCard },
        h('div', { style: styles.sessionTitle }, title),
        h('div', { style: styles.statusFailed },
          t('notGenerated'),
          h('button', { type: 'button', style: styles.btn, disabled: onGenerate === undefined, onClick: onGenerate }, t('generate'))))
    }
    if (status === 'generating') {
      return h('div', { 'data-dsh-part': part, style: styles.sessionCard },
        h('div', { style: styles.sessionTitle }, title),
        h('div', { style: styles.statusGenerating }, t('generating')))
    }
    return h('div', { 'data-dsh-part': 'failed', style: styles.sessionCard },
      h('div', { style: styles.sessionTitle }, title),
      h('div', { style: styles.statusFailed },
        t('error'),
        h('button', { type: 'button', style: styles.btn, disabled: onRegenerate === undefined, onClick: onRegenerate }, t('retry'))))
  }

  return function DayPanel({ record, onRefresh, locale, styles }: DayPanelProps) {
  const t = useLocale(React, locale)
    const regenerating = React.useState(false)
    const busy = regenerating[0]
    const setBusy = regenerating[1]
    const stalled = React.useState(false)
    const pollStalled = stalled[0]
    const setPollStalled = stalled[1]
    // While the panel stays open, auto-trigger regenerate only once per (day, kind).
    const firedRef = React.useRef<Set<string>>(new Set())

    const regenerate = React.useCallback(async (kind: 'brief' | 'detail') => {
      setBusy(true)
      try {
        await requestJson(REGENERATE_PATH, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ date: record.day, kind }),
        })
        await onRefresh(record)
      } catch {
        // The poller picks up the new state either way; a failed POST surfaces
        // through the still-failed status on the next refresh.
      } finally {
        setBusy(false)
      }
    }, [record.day, onRefresh, setBusy])

    const generate = React.useCallback(async (kind: 'brief' | 'detail') => {
      const key = `${record.day}:${kind}`
      firedRef.current.add(key)
      await regenerate(kind)
    }, [record.day, regenerate])

    // Auto-trigger generation when a not-yet-generated day is opened; dedupe keeps one request per (day, kind).
    React.useEffect(() => {
      const waiters: Array<Promise<unknown>> = []
      for (const kind of ['brief', 'detail'] as const) {
        const key = `${record.day}:${kind}`
        if (record[`${kind}Status`] !== 'pending' || firedRef.current.has(key)) continue
        firedRef.current.add(key)
        waiters.push(requestJson(REGENERATE_PATH, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ date: record.day, kind }),
        }).catch(() => {
          // On a failed trigger, remove the key from the fired set so entering the day again can retry.
          firedRef.current.delete(key)
        }))
      }
      if (waiters.length > 0) {
        void Promise.all(waiters).then(() => onRefresh(record))
      }
    }, [record.day, record.briefStatus, record.detailStatus, onRefresh])

    const poll = React.useCallback(async () => {
      try {
        const fresh = await requestJson(`${DAY_PATH}?date=${encodeURIComponent(record.day)}`)
        onRefresh(fresh as DayRecord)
      } catch {
        // Transient poll failures are retried on the next tick.
      }
    }, [record.day, onRefresh])

    const briefGenerating = record.briefStatus === 'generating'
    const detailGenerating = record.detailStatus === 'generating'
    React.useEffect(() => {
      setPollStalled(false)
      if (!briefGenerating && !detailGenerating) return undefined
      let ticks = 0
      const timer = setInterval(() => {
        ticks += 1
        if (ticks > POLL_TICKS_MAX) {
          clearInterval(timer)
          setPollStalled(true)
          return
        }
        void poll()
      }, 5000)
      return () => clearInterval(timer)
    }, [briefGenerating, detailGenerating, poll, setPollStalled])

    const stats = record.stats ?? { sessions: 0, userMessages: 0, toolCalls: 0, modelCalls: {}, hourBuckets: [] }
    const models = sortedModels(stats.modelCalls)
    const maxModel = models.length > 0 ? models[0][1] : 0
    const sessions = Array.isArray(record.sessions) ? record.sessions : []

    return h('div', { 'data-dsh-part': 'daypanel' },
      h('div', { style: styles.sectionTitle }, record.day),
      h('div', { style: styles.statRow },
        h('div', { style: styles.statCard },
          h('div', { style: styles.statValue }, String(stats.sessions ?? 0)),
          h('div', { style: styles.statLabel }, t('statSessions'))),
        h('div', { style: styles.statCard },
          h('div', { style: styles.statValue }, String(stats.userMessages ?? 0)),
          h('div', { style: styles.statLabel }, t('statUserMessages'))),
        h('div', { style: styles.statCard },
          h('div', { style: styles.statValue }, String(stats.toolCalls ?? 0)),
          h('div', { style: styles.statLabel }, t('statToolCalls')))),
      models.length > 0
        ? h('div', { 'data-dsh-part': 'day-models', style: { marginTop: 12 } },
          models.map(([model, count]) => h('div', { key: model, style: styles.barRow },
            h('span', { style: styles.barName, title: model }, model),
            h('div', { style: styles.barTrack },
              h('div', { style: styles.barFill(maxModel > 0 ? (count / maxModel) * 100 : 0) })),
            h('span', { style: styles.barCount }, String(count)))))
        : null,
      h('div', { 'data-dsh-part': 'day-sessions', style: { marginTop: 12 } },
        h('div', { style: styles.sectionTitle }, `${t('sessionsTitle')} (${sessions.length})`),
        sessions.length === 0
          ? h('div', { style: styles.loading }, t('emptyDay'))
          : sessions.map(session => h('div', { key: session.id, style: styles.sessionCard },
            h('div', { style: styles.sessionTitle }, session.title ?? session.id),
            h('div', { style: `${styles.meta} ${styles.mono}`.trim() }, session.cwd ?? ''),
            Array.isArray(session.prompts) && session.prompts.length > 0
              ? h('div', { style: { marginTop: 4 } },
                h('div', { style: styles.statLabel }, t('prompts')),
                h('ul', { style: styles.list },
                  session.prompts.slice(0, 3).map((text, index) => h('li', { key: index }, text))))
              : null))),
      pollStalled ? h('div', { style: styles.note }, t('pollStalled')) : null,
      h(ReportBlock, {
        title: t('brief'),
        text: record.brief,
        status: record.briefStatus,
        onRegenerate: busy ? undefined : () => { void regenerate('brief') },
        onGenerate: busy ? undefined : () => { void generate('brief') },
        locale, styles,
      }),
      h(ReportBlock, {
        title: t('detail'),
        text: record.detail,
        status: record.detailStatus,
        onRegenerate: busy ? undefined : () => { void regenerate('detail') },
        onGenerate: busy ? undefined : () => { void generate('detail') },
        locale, styles,
      }))
  }
}
