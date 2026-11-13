// Milestone-owned locale namespace and dictionaries, aligned with the
// ui-chat client locale pattern (client/locale.ts as the single i18n source).
import type * as React from 'react'
import type { Translate } from './types.ts'
import type { ReactApi } from './heatmap.ts'

/** Namespace for milestone copy. */
export const NS = 'milestone'

/** Registration key kept at the historical full bundle id: existing host
 *  registrations use it, so register/bind stay on this value. */
export const REGISTER_NS = 'dsh-milestone'

/** Simplified Chinese dictionary and key-set source of truth. */
export const zh = {

    panel: '里程碑',
    title: '里程碑',
    subtitle: '最近一年 DSH 会话活动的总览：热力图、模型偏好与时段分布（只读）。',
    loading: '正在读取里程碑数据…',
    generating: '生成中…',
    retry: '重试',
    regenerate: '重新生成',
    notGenerated: '未生成',
    generate: '生成',
    pollStalled: '生成排队中，请稍后刷新',
    refresh: '刷新',
    statSessions: '会话',
    statUserMessages: '问答',
    statToolCalls: '工具调用',
    modelCalls: '模型调用',
    hourDistribution: '时段分布（48 个半小时桶）',
    less: '少',
    more: '多',
    timesQa: '次问答',
    monthNames: '1月,2月,3月,4月,5月,6月,7月,8月,9月,10月,11月,12月',
    dayLabels: '一,二,三,四,五,六,日',
    totalUserMessages: '总问答数',
    daysUsed: '使用天数',
    topModel: '常用模型',
    topCwd: '主力工作目录',
    cwdUnknown: '打开任意一天后显示',
    sessionsTitle: '会话清单',
    prompts: '用户请求',
    brief: 'AI 日报',
    detail: '详情报告',
    emptyDay: '这一天没有记录。',
    error: '读取失败',
    modelTop: '模型偏好'
} satisfies Record<string, string>

/** English dictionary. With only two locales, zh is the authoritative key
 *  set; later languages would satisfy this same shape (ui-chat convention). */
export const en = {

    panel: 'Milestones',
    title: 'Milestones',
    subtitle: 'A year of DSH session activity at a glance: heatmap, model preference and hour distribution (read-only).',
    loading: 'Loading milestone data…',
    generating: 'Generating…',
    retry: 'Retry',
    regenerate: 'Regenerate',
    notGenerated: 'Not generated',
    generate: 'Generate',
    pollStalled: 'Generation is queued; refresh later',
    refresh: 'Refresh',
    statSessions: 'Sessions',
    statUserMessages: 'Exchanges',
    statToolCalls: 'Tool calls',
    modelCalls: 'Model calls',
    hourDistribution: 'Hour distribution (48 half-hour buckets)',
    less: 'Less',
    more: 'More',
    timesQa: 'exchanges',
    monthNames: 'Jan,Feb,Mar,Apr,May,Jun,Jul,Aug,Sep,Oct,Nov,Dec',
    dayLabels: 'Mon,Tue,Wed,Thu,Fri,Sat,Sun',
    totalUserMessages: 'Total exchanges',
    daysUsed: 'Days used',
    topModel: 'Top model',
    topCwd: 'Main workspace',
    cwdUnknown: 'Open any day to detect',
    sessionsTitle: 'Sessions',
    prompts: 'Requests',
    brief: 'AI report',
    detail: 'Detail report',
    emptyDay: 'No records for this day.',
    error: 'Request failed',
    modelTop: 'Model preference'
} satisfies Record<keyof typeof zh, string>

export const DICTIONARIES: Record<'zh' | 'en', Record<string, string>> = { zh, en }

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
