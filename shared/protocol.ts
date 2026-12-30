import { z } from 'zod'

export const widths = { routines: 8, shop: 10, projects: 6, courses: 7, voyages: 12, debts: 5 } as const
export const collections = z.enum(['routines', 'shop', 'projects', 'courses', 'voyages', 'debts'])
export type Collection = z.infer<typeof collections>
export type Member = 'p1' | 'p2'
const id = z.string().regex(/^[A-Za-z0-9_-]{1,100}$/)
const metadata = { operationId: z.uuid(), revision: z.number().int().nonnegative() }
const settings = z.discriminatedUnion('name', [
  z.object({ name: z.literal('hiddenEvents'), value: z.array(id).max(500) }),
  z.object({ name: z.literal('eventNames'), value: z.record(id, z.string().max(80)).refine(value => Object.keys(value).length <= 300) }),
])
const put = z.object({
  a: z.literal('put'), t: collections, id,
  row: z.array(z.union([z.string().max(30000), z.number()])),
  ...metadata,
}).refine(op => op.row.length === widths[op.t] && op.row[0] === op.id)
const mutation = z.union([
  put,
  z.object({ a: z.literal('del'), t: collections, id, ...metadata }),
  z.object({ a: z.literal('setting'), ...metadata }).and(settings),
])
const charlieRecommendations = z.object({
  a: z.literal('charlieRecommendations'),
  appointments: z.array(z.object({
    key: z.string().trim().min(1).max(100).regex(/^[A-Za-z0-9._:-]+$/),
    title: z.string().trim().min(1).max(100),
    dueDate: z.iso.date(),
    category: z.enum(['date', 'afaire', 'charlie']).default('afaire'),
    notes: z.string().trim().max(2000).default(''),
    miniQuests: z.array(z.string().trim().min(1).max(120)).max(20).default([]),
  })).min(1).max(50),
})
const rentReceiptStatus = z.object({
  a: z.literal('rentReceiptStatus'),
  month: z.string().regex(/^\d{4}-(?:0[1-9]|1[0-2])$/),
  status: z.enum(['not-generated', 'generated']),
})
export const questReference = z.string().regex(/^[a-z0-9._:-]{1,100}$/)
  .describe('Référence externe stable, en minuscules : lettres sans accent, chiffres et . _ : - (par exemple charlie:vaccin:ror-dose-2)')
export const newQuest = z.object({
  title: z.string().trim().min(1).max(100).describe('Titre affiché dans l’app, 100 caractères au plus'),
  description: z.string().trim().max(1400).optional().describe('Texte des notes de la quête'),
  dueDate: z.iso.date().optional().describe('Date limite, au format AAAA-MM-JJ'),
  sourceUrl: z.url({ protocol: /^https$/ }).max(500).optional().describe('Lien https de la source, affiché comme bouton dans la quête'),
  reference: questReference,
})
export type NewQuest = z.infer<typeof newQuest>
const pushSubscription = z.object({
  endpoint: z.url().max(2048),
  expirationTime: z.number().nullable().optional(),
  keys: z.object({
    p256dh: z.string().min(20).max(256),
    auth: z.string().min(8).max(256),
  }),
})
export const request = z.union([
  z.object({ a: z.literal('login'), member: z.enum(['p1', 'p2']), code: z.string().min(1).max(200) }),
  z.object({ a: z.enum(['load', 'logout', 'agenda', 'weather']) }),
  z.object({ a: z.literal('pushPublicKey') }),
  z.object({ a: z.literal('pushSubscribe'), subscription: pushSubscription }),
  z.object({ a: z.literal('pushUnsubscribe'), endpoint: z.url().max(2048) }),
  z.object({
    a: z.literal('agendaSearch'),
    from: z.iso.date(),
    to: z.iso.date(),
  }).refine(value => value.from <= value.to &&
    (Date.parse(value.to + 'T00:00:00Z') - Date.parse(value.from + 'T00:00:00Z')) / 864e5 <= 366),
  z.object({
    a: z.literal('agendaCreate'),
    calendarId: id,
    title: z.string().trim().min(1).max(120),
    start: z.string().max(16),
    end: z.string().max(16),
    allDay: z.boolean().optional().default(false),
  }).refine(value => {
    const pattern = value.allDay ? /^\d{4}-\d{2}-\d{2}$/ : /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d$/
    return pattern.test(value.start) && pattern.test(value.end) && (value.allDay ? value.start <= value.end : value.start < value.end)
  }),
  z.object({
    a: z.literal('agendaDelete'),
    sources: z.array(z.object({ calendarId: id, eventId: z.string().min(1).max(1024) })).min(1).max(10),
  }),
  z.object({
    a: z.literal('agendaRename'),
    sources: z.array(z.object({ calendarId: id, eventId: z.string().min(1).max(1024) })).min(1).max(10),
    title: z.string().trim().min(1).max(120),
  }),
  charlieRecommendations,
  rentReceiptStatus,
  mutation,
])
export type Mutation = z.infer<typeof mutation>
export type DashboardRequest = z.infer<typeof request>
export type CalendarEvent = {
  id: string
  summary: string
  start: { date: string } | { dateTime: string }
  end?: { date: string } | { dateTime: string }
  calendars: string[]
  sources?: { calendarId: string; eventId: string }[]
}
export type Agenda = { events: CalendarEvent[]; tripEvents?: CalendarEvent[]; calendars: { id: string; name: string }[] }
export type Snapshot = {
  sheets: Record<Collection, Array<Array<string | number>>>
  settings: { hiddenEvents?: string[]; eventNames?: Record<string, string> }
  revisions: Record<string, number>
  people: { p1: string; p2: string }
  questScores: { p1: number; p2: number }
  routineScores: { p1: number; p2: number }
}
