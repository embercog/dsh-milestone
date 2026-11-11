// Browser half of dsh-milestone: the sidebar "里程碑" page. Data comes from the
// Host half's fetch routes (/api/milestone/*). React is provided by the host
// through the ModuleLoader factory's `require`, so this bundle never imports it.
import { DICTIONARIES } from './i18n.js'
import { createStyles } from './styles.js'
import { createHeatmap } from './heatmap.js'
import { createDayPanel } from './daypanel.js'
import { createPage } from './page.js'

window.__ModuleLoader__.load({
  id: 'dsh-milestone',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const NS = 'dsh-milestone'
    const PANEL_ID = 'dsh-milestone'

    async function requestJson(path, init) {
      const response = await fetch(path, { credentials: 'same-origin', ...init })
      const text = await response.text()
      let payload
      try {
        payload = text.length > 0 ? JSON.parse(text) : {}
      } catch {
        throw new Error(`HTTP ${response.status}: ${text.slice(0, 200)}`)
      }
      if (!response.ok) throw new Error(payload?.error?.message ?? `HTTP ${response.status}`)
      return payload
    }

    const styles = createStyles()
    const Heatmap = createHeatmap(React)
    const DayPanel = createDayPanel(React, requestJson)
    const Page = createPage(React, requestJson, Heatmap, DayPanel)

    // Sidebar icon; inherits the active/inactive colour like the digest icon.
    function PanelIcon({ size }) {
      const dimension = typeof size === 'number' ? size : 18
      return h('svg', {
        viewBox: '0 0 24 24', width: dimension, height: dimension,
        fill: 'none', stroke: 'currentColor', strokeWidth: 1.6,
        strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true,
      },
        h('path', { d: 'M3.5 20.5v-6M9.5 20.5V9M15.5 20.5v-8M21 20.5V4.5' }))
    }

    function report(ctx, step, error) {
      const message = error instanceof Error ? error.message : String(error)
      if (typeof console !== 'undefined' && typeof console.error === 'function') {
        console.error(`dsh-milestone: ${step} registration failed:`, error)
      }
      try {
        ctx?.logger?.warn?.(`dsh-milestone: ${step} registration failed: ${message}`)
      } catch {
        // A throwing logger must not defeat the guard.
      }
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        try {
          const locale = typeof ctx.get === 'function' ? ctx.get('locale') : undefined
          let t = key => key
          if (locale !== undefined && typeof locale.register === 'function') {
            try {
              ctx.effect(() => locale.register(NS, DICTIONARIES), 'dsh-milestone: dictionaries')
              if (typeof locale.bind === 'function') t = locale.bind(NS)
            } catch (error) {
              report(ctx, 'locale dictionary', error)
            }
          }
          const page = function MilestonesPage() {
            return h(Page, { t, styles })
          }
          const localeOptions = locale === undefined ? {} : { locale: NS }
          try {
            ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
              name: 'sidebar.panellist',
              id: PANEL_ID,
              order: 13,
              ...localeOptions,
              label: () => t('panel'),
            }, PanelIcon))
          } catch (error) {
            report(ctx, 'sidebar icon', error)
          }
        } catch (error) {
          report(ctx, 'apply', error)
        }
      },
    }
  },
})
