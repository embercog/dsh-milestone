// Locale wiring: the host locale service owns language selection. Components
// read the bound resolver through this context instead of any global t.
import type * as React from 'react'
import type { Translate } from './types.js'
import type { ReactApi } from './heatmap.js'

export interface LocaleValue {
  t: Translate
}

export function createLocaleContext(React: ReactApi) {
  return React.createContext<LocaleValue>({ t: (key: string) => key })
}

export function useLocale(React: ReactApi, context: React.Context<LocaleValue>): Translate {
  const locale = React.useContext(context)
  return typeof locale?.t === 'function' ? locale.t : (key: string) => key
}
