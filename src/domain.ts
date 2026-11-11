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

// The cursor previous projection uses a loose schema: missing counts/entry fields fall back to zero, so old values stay readable across schema evolution.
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
  // Values stay compatible with Task 3 legacy bare-number mtime watermarks: old cursors remain readable and a schema upgrade never resets them to a rescan.
  processed: z.record(z.string(), z.union([z.number(), processedEntrySchema])),
}).strict()

export const milestoneDomain = defineDomain({
  name: 'milestone', version: 1, layout: 'per-record',
  invalidRecords: 'backup-and-skip',
  // initial is the value when the medium has no global yet; the cursor schema rejects null, satisfying the defineDomain round-trip constraint.
  global: { schema: cursorSchema, initial: { lastScanAt: 0, processed: {} } satisfies GlobalCursor },
  tables: { days: domainTable<string, DayRecord>(daySchema) },
})
