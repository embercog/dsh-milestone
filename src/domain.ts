import { z } from 'zod'
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import type { DayRecord, GlobalCursor, ProcessedDay, ProcessedEntry } from './types.js'

const genStatus = z.enum(['pending', 'generating', 'done', 'failed'])

const statsSchema = z.object({
  sessions: z.number().int().nonnegative(),
  userMessages: z.number().int().nonnegative(),
  toolCalls: z.number().int().nonnegative(),
  modelCalls: z.record(z.string(), z.number().int().nonnegative()),
  hourBuckets: z.array(z.number().int().nonnegative()).length(48),
  files: z.array(z.string()),
}).strict()

const sessionEntrySchema = z.object({
  id: z.string(), title: z.string(), cwd: z.string(),
  prompts: z.array(z.string()), outcomes: z.array(z.string()),
  startedAt: z.number(), lastAt: z.number(),
}).strict()

const daySchema = z.object({
  day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  stats: statsSchema,
  sessions: z.array(sessionEntrySchema),
  brief: z.string().optional(), detail: z.string().optional(),
  briefStatus: genStatus, detailStatus: genStatus,
  briefAt: z.number().optional(), detailAt: z.number().optional(),
}).strict()

// 游标里的上次投影用宽松 schema：counts/entry 字段缺省归零兜底，schema 演进时旧值仍可读。
const processedDaySchema = z.object({
  counts: z.looseObject({
    sessions: z.number().default(0),
    userMessages: z.number().default(0),
    toolCalls: z.number().default(0),
    modelCalls: z.record(z.string(), z.number()).default({}),
    hourBuckets: z.array(z.number()).default([]),
    files: z.array(z.string()).default([]),
  }),
  entry: z.looseObject({
    id: z.string(), title: z.string(), cwd: z.string(),
    prompts: z.array(z.string()).default([]), outcomes: z.array(z.string()).default([]),
    startedAt: z.number(), lastAt: z.number(),
  }),
})

const processedEntrySchema = z.object({
  mtimeMs: z.number(),
  days: z.record(z.string(), processedDaySchema),
})

const cursorSchema = z.object({
  lastScanAt: z.number(),
  // 值兼容 Task 3 存量的纯数字 mtime 水位：旧游标可读，不会因 schema 升级归零重扫。
  processed: z.record(z.string(), z.union([z.number(), processedEntrySchema])),
}).strict()

export const milestoneDomain = defineDomain({
  name: 'milestone', version: 1, layout: 'per-record',
  invalidRecords: 'backup-and-skip',
  // initial 是介质尚无 global 时的取值；cursor schema 拒绝 null，满足 defineDomain 的往返约束。
  global: { schema: cursorSchema, initial: { lastScanAt: 0, processed: {} } satisfies GlobalCursor },
  tables: { days: domainTable<string, DayRecord>(daySchema) },
})
