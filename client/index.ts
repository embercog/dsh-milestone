// Browser half of dsh-milestone: the sidebar Milestones page. Data comes from the
// Host half's fetch routes (/api/milestone/*). React is provided by the host
// through the ModuleLoader factory's `require`, so this bundle never imports it.
import type * as ReactNS from 'react'
import { DICTIONARIES, REGISTER_NS } from './locale.ts'
import { createLocaleContext } from './locale.ts'
import { createStyles } from './styles.ts'
import { createHeatmap } from './heatmap.ts'
import type { ReactApi } from './heatmap.ts'
import { createDayPanel } from './daypanel.ts'
import type { RequestJson } from './daypanel.ts'
import { createPage } from './page.ts'

declare const window: Window & {
  __ModuleLoader__: {
    load: (module: {
      id: string
      factory: (require: (id: string) => unknown) => unknown
    }) => void
  }
}

window.__ModuleLoader__.load({
  id: 'dsh-milestone',
  factory(require: (id: string) => unknown) {
    const React = require('react') as ReactApi
    const h = React.createElement

    const PANEL_ID = 'dsh-milestone'

    const requestJson: RequestJson = async (path, init) => {
      const response = await fetch(path, { credentials: 'same-origin', ...init })
      const text = await response.text()
      let payload: Record<string, unknown>
      try {
        payload = text.length > 0 ? JSON.parse(text) as Record<string, unknown> : {}
      } catch {
        throw new Error(`HTTP ${response.status}: ${text.slice(0, 200)}`)
      }
      if (!response.ok) {
        const error = payload?.error as { message?: string } | undefined
        throw new Error(error?.message ?? `HTTP ${response.status}`)
      }
      return payload
    }

    const styles = createStyles()
    const LocaleContext = createLocaleContext(React)
    const Heatmap = createHeatmap(React)
    const DayPanel = createDayPanel(React, requestJson)
    const Page = createPage(React, requestJson, Heatmap, DayPanel)

    // Fallback when the host locale service is absent: resolve from the local
    // dictionaries following the browser UI language.
    const FALLBACK_LANG: 'zh' | 'en' =
      typeof navigator !== 'undefined' && !String(navigator.language ?? '').startsWith('zh') ? 'en' : 'zh'
    const localT = (key: string): string => DICTIONARIES[FALLBACK_LANG][key] ?? key

    // Sidebar icon; inherits the active/inactive colour like the digest icon.
    function PanelIcon({ size }: { size?: number }) {
      const dimension = typeof size === 'number' ? size : 18
      return h('svg', {
        viewBox: '0 0 24 24', width: dimension, height: dimension,
        fill: 'none', stroke: 'currentColor', strokeWidth: 1.6,
        strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true,
      },
        h('path', { d: 'M3.5 20.5v-6M9.5 20.5V9M15.5 20.5v-8M21 20.5V4.5' }))
    }

    interface LoaderContext {
      get?: (id: string) => unknown
      effect?: (fn: () => unknown, name?: string) => unknown
      logger?: { warn?: (...args: unknown[]) => void }
      slots?: {
        inject: (slot: string, fn: () => unknown) => unknown
        register: (config: Record<string, unknown>, component: unknown) => unknown
      }
    }

    function report(ctx: LoaderContext | undefined, step: string, error: unknown): void {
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
      apply(ctx: LoaderContext) {
        try {
          // locale MUST stay declared in the factory's inject array: a bare
          // property access on a non-injected service throws inside cordis.
          const locale = typeof ctx.get === 'function' ? ctx.get('locale') as
            | { register?: (ns: string, dicts: unknown) => unknown; bind?: (ns: string) => (key: string) => string }
            | undefined : undefined
          let t: (key: string) => string = localT
          if (locale !== undefined && typeof locale.register === 'function') {
            try {
              ctx.effect?.(() => locale.register?.(REGISTER_NS, DICTIONARIES), 'milestone: dictionaries')
              if (typeof locale.bind === 'function') t = locale.bind(REGISTER_NS)
            } catch (error) {
              report(ctx, 'locale dictionary', error)
            }
          }
          const page = function MilestonesPage() {
            return h(LocaleContext.Provider, { value: { t } }, h(Page, { locale: LocaleContext, styles }))
          }
          const localeOptions: Record<string, unknown> = locale === undefined ? {} : { locale: REGISTER_NS }
          try {
            // The main panel must be registered under the same id the sidebar
            // entry selects; without it the click fails with "not registered".
            ctx.slots?.inject('main', () => ctx.slots?.register({
              name: 'main',
              key: PANEL_ID,
              ...localeOptions,
            }, page))
          } catch (error) {
            report(ctx, 'main panel', error)
          }
          try {
            ctx.slots?.inject('sidebar.panellist', () => ctx.slots?.register({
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
