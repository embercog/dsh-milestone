// Inline style factory for the milestones page. Every colour resolves through
// host CSS variables; the only hard-coded value is the accent fallback.
import type * as React from 'react'

export interface MilestoneStyles {
  frame: React.CSSProperties
  scroll: React.CSSProperties
  title: React.CSSProperties
  sub: React.CSSProperties
  toolbar: React.CSSProperties
  head: React.CSSProperties
  btn: React.CSSProperties
  btnIcon: React.CSSProperties
  loading: React.CSSProperties
  error: React.CSSProperties
  note: React.CSSProperties
  tagwall: React.CSSProperties
  tagCard: React.CSSProperties
  tagValue: React.CSSProperties
  tagLabel: React.CSSProperties
  sectionTitle: React.CSSProperties
  section: React.CSSProperties
  subsection: React.CSSProperties
  heatBody: React.CSSProperties
  heatMonthLabelSpacer: React.CSSProperties
  heatMain: React.CSSProperties
  heatDayLabels: React.CSSProperties
  heatDayLabel: React.CSSProperties
  heatGrid: React.CSSProperties
  heatWeek: React.CSSProperties
  heatMonthRow: React.CSSProperties
  heatMonthLabel: React.CSSProperties
  heatCell0: React.CSSProperties
  heatCell: (level: number) => React.CSSProperties
  legend: React.CSSProperties
  legendCell: (level: number) => React.CSSProperties
  barRow: React.CSSProperties
  barName: React.CSSProperties
  barTrack: React.CSSProperties
  barFill: (width: number) => React.CSSProperties
  barCount: React.CSSProperties
  hourChart: React.CSSProperties
  hourBar: (height: number) => React.CSSProperties
  hourAxis: React.CSSProperties
  statRow: React.CSSProperties
  statCard: React.CSSProperties
  statValue: React.CSSProperties
  statLabel: React.CSSProperties
  sessionCard: React.CSSProperties
  sessionTitle: React.CSSProperties
  meta: React.CSSProperties
  mono: React.CSSProperties
  list: React.CSSProperties
  pre: React.CSSProperties
  statusGenerating: React.CSSProperties
  statusFailed: React.CSSProperties
  statusDoneText: React.CSSProperties
}

export function createStyles(): MilestoneStyles {
  const accent = 'var(--dsw-alias-accent, #4f8ef7)'
  const bgLayer1 = 'var(--dsw-alias-bg-layer-1, transparent)'
  const border = 'var(--dsw-alias-border-l1, transparent)'
  const label = 'var(--dsw-alias-label-primary, inherit)'
  const labelSecondary = 'var(--dsw-alias-label-secondary, inherit)'
  const errorColor = 'var(--dsw-alias-state-error-primary, inherit)'
  const warnColor = 'var(--dsw-alias-state-warn-primary, inherit)'

  const card: React.CSSProperties = {
    background: bgLayer1,
    border: `1px solid ${border}`,
    borderRadius: 10,
    padding: '14px 16px',
    marginTop: 12,
  }

  const heatCellBase: React.CSSProperties = {
    width: 12,
    height: 12,
    minWidth: 12,
    minHeight: 12,
    boxSizing: 'border-box',
    borderRadius: 2,
    border: 'none',
    padding: 0,
    margin: 0,
    appearance: 'none',
    outline: 'none',
    cursor: 'pointer',
  }

  const HEAT_OPACITY = ['0.15', '0.35', '0.6', '0.85', '1']

  return {
    // Scroll viewport spans the slot like the system pages (plugin manager
    // .pageBody): the scrollbar skin itself is the global ui-theme rule, so no
    // geometry or colour rebind is declared here.
    scroll: {
      height: '100%',
      overflowY: 'auto',
      color: label,
    },
    frame: {
      maxWidth: 960,
      margin: '0 auto',
      padding: '0 clamp(24px, 4vw, 48px) 48px',
    },
    head: { display: 'flex', alignItems: 'flex-start', gap: 16, flexWrap: 'wrap', padding: '28px 0 0', marginBottom: 32 },
    // Title, subtitle, head-to-content gap and button follow the system full
    // page convention (plugin manager): .pageTitle 20px/500/28px, .pageIntro
    // 13px/20px with a 4px top margin, 32px below the head row, and the
    // outline/sm Button face (28px tall, 12px text, hairline inset stroke).
    title: { fontSize: 20, fontWeight: 500, lineHeight: '28px', margin: 0 },
    sub: { fontSize: 13, lineHeight: '20px', color: labelSecondary, margin: '4px 0 0' },
    toolbar: { marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 8 },
    btn: {
      boxSizing: 'border-box',
      display: 'inline-flex',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 4,
      height: 28,
      border: 'none',
      borderRadius: 'var(--dsw-radius-sm, 6px)',
      background: 'transparent',
      boxShadow: 'inset 0 0 0 var(--dsh-hairline-width, 0.5px) var(--dsw-alias-border-l3, var(--dsw-alias-border-strong, currentColor))',
      color: label,
      fontSize: 12,
      lineHeight: '18px',
      padding: '0 10px',
      cursor: 'pointer',
    },
    btnIcon: { flexShrink: 0 },
    loading: { fontSize: 12, color: labelSecondary, marginTop: 16 },
    error: { fontSize: 12, color: errorColor, margin: '12px 0', whiteSpace: 'pre-wrap' },
    note: { fontSize: 12, color: warnColor, margin: '10px 0' },
    tagwall: { display: 'flex', gap: 10, flexWrap: 'wrap' },
    tagCard: { flex: '1 1 180px', background: bgLayer1, border: `1px solid ${border}`, borderRadius: 8, padding: '10px 12px' },
    tagValue: { fontSize: 16, fontWeight: 600, wordBreak: 'break-all' },
    tagLabel: { fontSize: 11, color: labelSecondary, marginTop: 2 },
    // Group headings follow the system .groupTitle: 14px/22px at weight 500.
    sectionTitle: { fontSize: 14, lineHeight: '22px', fontWeight: 500, margin: '0 0 12px' },
    // Group spacing follows the system .pageBody gap: 32px between sections.
    section: { marginTop: 32 },
    subsection: { marginTop: 16 },
    heatBody: { display: 'flex', gap: 6, alignItems: 'flex-start' },
    heatMonthLabelSpacer: { height: 18 },
    heatMain: { overflowX: 'auto' },
    heatDayLabels: { display: 'flex', flexDirection: 'column', gap: 3, marginRight: 2 },
    heatDayLabel: { height: 12, fontSize: 10, lineHeight: '12px', color: labelSecondary, width: 22, textAlign: 'right' },
    heatGrid: { display: 'flex', gap: 3, overflowX: 'auto' },
    heatWeek: { display: 'flex', flexDirection: 'column', gap: 3, flexShrink: 0 },
    heatMonthRow: { position: 'relative', height: 18, marginBottom: 2 },
    heatMonthLabel: { fontSize: 10, color: labelSecondary, whiteSpace: 'nowrap' },
    heatCell0: { ...heatCellBase, background: bgLayer1, border: `0.5px solid ${border}`, cursor: 'default' },
    heatCell: (level: number) => ({
      ...heatCellBase,
      background: accent,
      opacity: HEAT_OPACITY[level - 1] ?? '1',
    }),
    legend: { display: 'flex', alignItems: 'center', gap: 4, marginTop: 8, fontSize: 11, color: labelSecondary },
    legendCell: (level: number) => ({
      width: 12,
      height: 12,
      borderRadius: 2,
      background: level === 0 ? bgLayer1 : accent,
      opacity: level === 0 ? 1 : HEAT_OPACITY[level - 1],
      border: level === 0 ? `0.5px solid ${border}` : 'none',
    }),
    barRow: { display: 'flex', alignItems: 'center', gap: 8, padding: '3px 0', fontSize: 12 },
    barName: { flex: '0 0 180px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: labelSecondary },
    barTrack: { flex: 1, height: 10, borderRadius: 5, background: bgLayer1, border: `0.5px solid ${border}`, overflow: 'hidden' },
    barFill: (width: number) => ({ height: '100%', width: `${width}%`, background: accent, borderRadius: 5 }),
    barCount: { flex: '0 0 56px', textAlign: 'right', color: labelSecondary },
    hourChart: { display: 'flex', alignItems: 'flex-end', gap: 2, height: 72, marginTop: 8 },
    hourBar: (height: number) => ({ flex: 1, minHeight: 1, height: `${height}%`, background: accent, opacity: 0.7, borderRadius: 1 }),
    hourAxis: { display: 'flex', justifyContent: 'space-between', fontSize: 10, color: labelSecondary, marginTop: 4 },
    statRow: { display: 'flex', gap: 10, flexWrap: 'wrap', marginTop: 12 },
    statCard: { flex: '1 1 130px', background: bgLayer1, border: `1px solid ${border}`, borderRadius: 8, padding: '10px 12px' },
    statValue: { fontSize: 20, fontWeight: 600 },
    statLabel: { fontSize: 11, color: labelSecondary, marginTop: 2 },
    sessionCard: card,
    sessionTitle: { fontSize: 13, fontWeight: 600 },
    meta: { fontSize: 11, color: labelSecondary },
    mono: { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: 11 },
    list: { margin: 0, paddingLeft: 18, fontSize: 12, lineHeight: 1.6 },
    pre: { whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontSize: 12, lineHeight: 1.7, margin: '6px 0 0', fontFamily: 'inherit' },
    statusGenerating: { fontSize: 12, color: labelSecondary },
    statusFailed: { display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, color: errorColor },
    statusDoneText: { fontSize: 12, color: labelSecondary },
  }
}
