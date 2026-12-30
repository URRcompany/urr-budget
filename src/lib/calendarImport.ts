import type { Entry, Project } from '../types'
import { normalizeISODate, uid } from './format'

/** 구글 캘린더 일정 중 가져오기에 필요한 부분 */
export interface CalendarEvent {
  id: string
  summary?: string
  description?: string
  status?: string
  start?: { date?: string; dateTime?: string }
}

/**
 * 캘린더 메모의 페이 줄을 읽은 결과.
 * - amount: 금액이 적혀 있음 (원 단위)
 * - none:   '페이: 없음'
 * - unknown: '페이: 미정' 등 숫자가 없음
 * - missing: 페이 줄 자체가 없음
 */
export type PayInfo =
  | { kind: 'amount'; amount: number }
  | { kind: 'none' }
  | { kind: 'unknown' }
  | { kind: 'missing' }

const PAY_LINE = /(?:^|\n)\s*(?:하루\s*)?페이\s*[:：]?\s*([^\n]*)/

/** 캘린더 메모는 HTML로 올 때가 있어 줄바꿈 태그를 풀고 나머지 태그는 지운다. */
function memoText(description: string): string {
  return description
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
}

/** '40' · '40만' · '20만 원' · '400,000원' → 원 단위. 1만 미만 숫자는 만 원 단위로 본다. */
function readAmount(value: string): number | null {
  const num = /([\d][\d,]*(?:\.\d+)?)\s*(만)?/.exec(value)
  if (!num) return null
  const n = Number(num[1].replace(/,/g, ''))
  if (!Number.isFinite(n) || n <= 0) return null
  return num[2] || n < 10_000 ? Math.round(n * 10_000) : Math.round(n)
}

/**
 * '페이: 40' → 40만 원. 1만 미만 숫자는 만 원 단위로 본다.
 * '페이: 400,000' · '페이: 40만' · '페이: 1,200만' 도 읽는다.
 * '페이: 미정 (12/5 확인)'처럼 미정 뒤에 날짜가 붙어도 금액으로 읽지 않는다.
 */
export function parsePay(description: string | undefined): PayInfo {
  if (!description) return { kind: 'missing' }
  const m = PAY_LINE.exec(memoText(description))
  if (!m) return { kind: 'missing' }
  const value = m[1].trim()
  if (/^(없음|무료|노페이|무페이)/.test(value)) return { kind: 'none' }
  if (/^(미정|확인|추후|협의|tbd)/i.test(value)) return { kind: 'unknown' }
  const amount = readAmount(value)
  return amount === null ? { kind: 'unknown' } : { kind: 'amount', amount }
}

/**
 * '입금:' 한 줄.
 * - '입금: 완료 (12/5 확인)' → amount 0: 남은 금액 전부를 받음
 * - '입금: 242.175만 원 완료 (선금, 12/23)' → 그 금액만 받음 (선금·잔금처럼 나눠 받을 때)
 * 날짜가 없으면 date는 빈 문자열
 */
export type IncomeInfo = { done: true; date: string; amount: number } | { done: false }
export type IncomeLine = Extract<IncomeInfo, { done: true }>

const INCOME_LINES = /(?:^|\n)[ \t]*입금\s*[:：]\s*([^\n]*)/g
const MONTH_DAY = /(?<![\d.])(\d{1,2})\s*[/.]\s*(\d{1,2})(?![\d.])/

/** 'M/D' → 일정 날짜 기준으로 연도를 붙인다 (12월 촬영에 1/5 입금이면 다음 해) */
function monthDayToISO(month: number, day: number, base: string): string {
  const baseYear = Number(base.slice(0, 4)) || new Date().getFullYear()
  const pad = (n: number) => String(n).padStart(2, '0')
  let iso = normalizeISODate(`${baseYear}-${pad(month)}-${pad(day)}`)
  if (iso && base && iso < base) {
    const gap = (new Date(base).getTime() - new Date(iso).getTime()) / 86_400_000
    if (gap > 60) iso = normalizeISODate(`${baseYear + 1}-${pad(month)}-${pad(day)}`)
  }
  return iso
}

function readIncomeLine(value: string, eventDay: string): IncomeInfo {
  if (!/완료|받음|입금됨|확인함/.test(value) || /미입금|대기|아직|미정|예정|필요/.test(value)) return { done: false }
  const iso = /(\d{4}-\d{2}-\d{2})/.exec(value)
  const md = MONTH_DAY.exec(value)
  const date = iso ? normalizeISODate(iso[1]) : md ? monthDayToISO(Number(md[1]), Number(md[2]), eventDay) : ''
  // 금액: 괄호 안 메모·날짜·퍼센트는 빼고 읽는다
  const bare = value
    .replace(/[(（][^)）]*[)）]/g, ' ')
    .replace(/\d{4}-\d{2}-\d{2}/g, ' ')
    .replace(new RegExp(MONTH_DAY.source, 'g'), ' ')
    .replace(/\d+(?:\.\d+)?\s*%/g, ' ')
  return { done: true, date, amount: readAmount(bare) ?? 0 }
}

/** 메모의 '입금: … 완료' 줄 전부 (대기·필요 같은 줄은 뺀다) */
export function parseIncomes(description: string | undefined, eventDay = ''): IncomeLine[] {
  if (!description) return []
  const out: IncomeLine[] = []
  for (const m of memoText(description).matchAll(INCOME_LINES)) {
    const info = readIncomeLine(m[1].trim(), eventDay)
    if (info.done) out.push(info)
  }
  return out
}

/** 첫 '입금:' 줄 */
export function parseIncome(description: string | undefined, eventDay = ''): IncomeInfo {
  if (!description) return { done: false }
  const m = new RegExp(INCOME_LINES.source).exec(memoText(description))
  return m ? readIncomeLine(m[1].trim(), eventDay) : { done: false }
}

/** '편집 인건비: 20만 원 (인제감독, 지급 필요)' 한 줄 */
export interface LaborInfo {
  /** '편집' — 인건비 앞에 쓴 말 */
  role: string
  /** '인제감독' — 괄호 안 첫 항목 */
  name: string
  /** 0 = 금액 미정 */
  amount: number
  paid: boolean
}

const LABOR_LINE = /(?:^|\n)[ \t]*([^\n:：]*?)\s*인건비\s*[:：]\s*([^\n]*)/g

export function parseLabor(description: string | undefined): LaborInfo[] {
  if (!description) return []
  const text = memoText(description)
  const out: LaborInfo[] = []
  for (const m of text.matchAll(LABOR_LINE)) {
    const role = m[1].replace(/^[-·•*\s]+/, '').trim()
    const value = m[2].trim()
    if (/^(없음|무료)/.test(value)) continue
    const paren = /[(（]([^)）]*)[)）]/.exec(value)
    const inside = paren ? paren[1].split(/[,，]/).map((t) => t.trim()).filter(Boolean) : []
    const name = inside.find((t) => !/지급|입금|송금|미정|필요|완료/.test(t)) ?? ''
    const beforeParen = paren ? value.slice(0, paren.index) : value
    const amount = /^(미정|확인)/.test(beforeParen.trim()) ? 0 : (readAmount(beforeParen) ?? 0)
    const paid = /지급\s*완료|송금\s*완료|지급함|지급됨/.test(value) && !/미지급|지급\s*필요|지급\s*전|지급\s*예정/.test(value)
    out.push({ role, name, amount, paid })
  }
  return out
}

/** '로케이션 비용: 90만 원' · '식대·진행비: 10만 원' 한 줄 */
export interface ExpenseInfo {
  /** '로케이션' — '비용' 앞에 쓴 말 ('식대·진행비'처럼 비용이 없으면 그대로) */
  label: string
  kind: 'equipment' | 'misc'
  /** 0 = 금액 미정 */
  amount: number
}

/** 경비 줄로 보는 이름: '… 비용' · 식대 · 식비 · 진행비 · 렌탈 · 대여 */
const EXPENSE_LABEL = /비용|식대|식비|진행비|렌탈|대여/
const EQUIPMENT_LABEL = /장비|렌탈|대여/

export function parseExpenses(description: string | undefined): ExpenseInfo[] {
  if (!description) return []
  const out: ExpenseInfo[] = []
  for (const line of memoText(description).split('\n')) {
    const m = /^[ \t\-·•*]*([^:：]+?)\s*[:：]\s*(.*)$/.exec(line)
    if (!m) continue
    const rawLabel = m[1].trim()
    // 인건비·페이·입금 줄은 따로 읽는다
    if (/인건비|페이|입금/.test(rawLabel) || !EXPENSE_LABEL.test(rawLabel)) continue
    const value = m[2].trim()
    if (/^(없음|무료)/.test(value)) continue
    const label = rawLabel.replace(/\s*비용$/, '').trim() || rawLabel
    const amount = /^(미정|확인)/.test(value) ? 0 : (readAmount(value.split(/[(（]/)[0]) ?? 0)
    out.push({ label, kind: EQUIPMENT_LABEL.test(label) ? 'equipment' : 'misc', amount })
  }
  return out
}

/** 입금·인건비·경비 줄을 비교용 문자열로 — 저장해 두었다가 캘린더 쪽이 바뀌었는지 본다 */
export function extraKey(incomes: IncomeLine[], labor: LaborInfo[], expenses: ExpenseInfo[] = []): string {
  const parts: string[] = []
  // 금액 없는 '입금: 완료'는 예전과 같은 문자열 (이미 가져온 일정이 '바뀜'으로 뜨지 않게)
  for (const i of incomes) parts.push(i.amount ? `입금:${i.amount}|${i.date}` : `입금:${i.date}`)
  for (const l of labor) parts.push(`인건비:${l.role}|${l.name}|${l.amount}|${l.paid ? 1 : 0}`)
  for (const x of expenses) parts.push(`경비:${x.label}|${x.kind}|${x.amount}`)
  return parts.join(';')
}

/** 하루 종일 일정은 start.date, 시간 일정은 start.dateTime의 날짜 부분 */
export function eventDate(e: CalendarEvent): string {
  const raw = e.start?.date ?? e.start?.dateTime?.slice(0, 10) ?? ''
  return normalizeISODate(raw)
}

const TENTATIVE = /^\s*\(미정\)\s*/

export function isTentative(e: CalendarEvent): boolean {
  return TENTATIVE.test(e.summary ?? '')
}

/** 프로젝트 이름: '(미정) ' 머리표는 떼고 쓴다 */
export function eventTitle(e: CalendarEvent): string {
  return (e.summary ?? '').replace(TENTATIVE, '').trim() || '제목 없는 일정'
}

/**
 * new: 새 프로젝트로 추가
 * linked: 이미 이 일정과 연결됨
 * changed: 연결됐는데 캘린더 쪽 페이·날짜가 바뀜
 * match: 연결은 안 됐지만 같은 날·비슷한 이름의 프로젝트가 이미 있음 (손으로 넣었거나 예전에 옮긴 것)
 */
export type RowState = 'new' | 'linked' | 'changed' | 'match'

export interface ImportRow {
  event: CalendarEvent
  calendar: string
  date: string
  title: string
  pay: PayInfo
  /** 메모의 '입금: … 완료' 줄 */
  incomes: IncomeLine[]
  /** 메모의 '… 인건비:' 줄 */
  labor: LaborInfo[]
  /** 메모의 '… 비용:' · '식대·진행비:' 줄 */
  expenses: ExpenseInfo[]
  /** 이미 가져온 프로젝트와 비교했을 때 바뀐 것 */
  changes: { pay: boolean; date: boolean; extra: boolean }
  tentative: boolean
  /** 이미 이 일정과 연결된 프로젝트 */
  project: Project | null
  state: RowState
  /**
   * 정산장부에 넣을 만한 일정인지 (목록에 기본으로 보여줌).
   * '촬영' 캘린더는 '페이: 없음'만 빼고 전부 — 페이 미정·안 적힘·(미정) 일정은 금액 미정으로 들어간다.
   * 다른 캘린더('업무': 미팅·납품·마감)는 페이가 적힌 일정만.
   */
  relevant: boolean
  /** 처음 열었을 때 체크해 둘지 */
  preselect: boolean
}

/** 촬영 일정이 담긴 캘린더 이름 */
export const SHOOT_CALENDAR = '촬영'

export function isRelevant(calendar: string, pay: PayInfo): boolean {
  if (calendar === SHOOT_CALENDAR) return pay.kind !== 'none'
  return pay.kind === 'amount'
}

// 이름 비교에서 빼는 흔한 낱말
const STOP_WORDS = new Set(['촬영', '감독', '촬영감독', '조명감독', '행사', '영상', '미정'])

function nameTokens(name: string): Set<string> {
  return new Set(
    name
      .toLowerCase()
      .split(/[^0-9a-z가-힣]+/)
      .filter((t) => t.length >= 2 && !STOP_WORDS.has(t)),
  )
}

/** 같은 날 일정과 프로젝트가 같은 일인지: 이름에 겹치는 낱말이 하나라도 있으면 같은 일로 본다 */
function looksSame(title: string, projectName: string): boolean {
  const a = nameTokens(title)
  const b = nameTokens(projectName)
  for (const t of a) {
    if (b.has(t)) return true
    for (const u of b) if (t.includes(u) || u.includes(t)) return true
  }
  return false
}

function payAmount(pay: PayInfo): number {
  return pay.kind === 'amount' ? pay.amount : 0
}

export function buildRows(
  byCalendar: { calendar: string; events: CalendarEvent[] }[],
  projects: Project[],
): ImportRow[] {
  const linked = new Map(
    projects.filter((p) => p.calendarEventId).map((p) => [p.calendarEventId as string, p]),
  )
  // 캘린더와 연결 안 된 프로젝트 — 같은 일정을 또 추가하지 않도록 짝을 찾는다
  const unlinked = projects.filter((p) => !p.calendarEventId)
  const claimed = new Set<string>()
  const rows: ImportRow[] = []
  for (const { calendar, events } of byCalendar) {
    for (const event of events) {
      if (event.status === 'cancelled') continue
      const date = eventDate(event)
      const pay = parsePay(event.description)
      const incomes = parseIncomes(event.description, date)
      const labor = parseLabor(event.description)
      const expenses = parseExpenses(event.description)
      const extra = extraKey(incomes, labor, expenses)
      const changes = { pay: false, date: false, extra: false }
      const tentative = isTentative(event)
      let project = linked.get(event.id) ?? null
      let state: RowState = 'new'
      if (!project && date) {
        const twin = unlinked.find(
          (p) => !claimed.has(p.id) && p.date === date && looksSame(eventTitle(event), p.name),
        )
        if (twin) {
          claimed.add(twin.id)
          project = twin
          state = 'match'
        }
      }
      if (project && state !== 'match') {
        changes.pay = payAmount(pay) !== (project.calendarPay ?? 0)
        changes.date = !!date && date !== project.date
        changes.extra = extra !== (project.calendarExtra ?? '')
        state = changes.pay || changes.date || changes.extra ? 'changed' : 'linked'
      }
      const relevant = isRelevant(calendar, pay)
      rows.push({
        event,
        calendar,
        date,
        title: eventTitle(event),
        pay,
        incomes,
        labor,
        expenses,
        changes,
        tentative,
        project,
        state,
        relevant,
        preselect: state === 'changed' || state === 'match' || (state === 'new' && relevant),
      })
    }
  }
  return rows.sort((a, b) => (a.date || '9').localeCompare(b.date || '9'))
}

/** 받은 돈 합계 */
function incomeTotal(entries: Entry[]): number {
  return entries.filter((e) => e.kind === 'income').reduce((sum, e) => sum + e.amount, 0)
}

/**
 * 캘린더 메모의 입금·인건비를 프로젝트 기록에 맞춘다.
 * - 입금: 금액 완료 → 그 금액을 수입으로 넣는다 (id가 cal-income-…-순번). 같은 금액을 손으로 넣어 뒀으면 새로 만들지 않는다.
 * - 입금: 완료 (금액 없음) → 아직 다 받지 않았으면 남은 금액을 수입으로 한 번만 넣는다. 이미 넣은 캘린더 입금은 그대로 둔다.
 * - 날짜가 없으면 일정 날짜로 넣는다.
 * - 인건비 → 캘린더에서 온 기록(id가 cal-labor-)을 메모대로 고친다. 같은 이름·금액을 손으로 넣어 뒀으면 새로 만들지 않는다.
 * - 경비(로케이션·장비·식대 등) → 캘린더에서 온 기록(id가 cal-exp-)을 메모대로 고친다. 같은 종류·같은 이름을 손으로 넣어 뒀으면 새로 만들지 않는다.
 * 입금·인건비·경비를 메모에서 지워도 장부 기록은 지우지 않는다 (돈 기록은 손으로만 지운다).
 */
export function syncEntries(
  entries: Entry[],
  eventId: string,
  amount: number,
  incomes: IncomeLine[],
  labor: LaborInfo[],
  fallbackDate: string,
  expenses: ExpenseInfo[] = [],
): Entry[] {
  const next = [...entries]
  incomes
    .filter((i) => i.amount > 0)
    .forEach((i, n) => {
      const id = `cal-income-${eventId}-${n}`
      const date = i.date || fallbackDate
      const at = next.findIndex((e) => e.id === id)
      if (at >= 0) {
        next[at] = { ...next[at], amount: i.amount, date }
        return
      }
      const manual = next.some((e) => e.kind === 'income' && !e.id.startsWith('cal-') && e.amount === i.amount)
      if (!manual) next.push({ id, kind: 'income', title: '캘린더: 입금', amount: i.amount, date })
    })
  const full = incomes.find((i) => !i.amount)
  const incomeId = `cal-income-${eventId}`
  if (full && amount > 0 && !next.some((e) => e.id === incomeId)) {
    const rest = amount - incomeTotal(next)
    if (rest > 0) {
      next.push({ id: incomeId, kind: 'income', title: '캘린더: 입금 완료', amount: rest, date: full.date || fallbackDate })
    }
  }
  labor.forEach((l, i) => {
    if (!l.amount) return
    const id = `cal-labor-${eventId}-${i}`
    const entry: Entry = { id, kind: 'labor', title: l.name || l.role || '인건비', role: l.role, amount: l.amount, date: fallbackDate, paid: l.paid }
    const at = next.findIndex((e) => e.id === id)
    if (at >= 0) {
      next[at] = { ...next[at], title: entry.title, role: entry.role, amount: entry.amount, paid: entry.paid }
      return
    }
    const manual = next.some((e) => e.kind === 'labor' && !e.id.startsWith('cal-') && e.amount === l.amount && (!l.name || e.title === l.name))
    if (!manual) next.push(entry)
  })
  const bare = (t: string) => t.replace(/\s|비용/g, '')
  for (const x of expenses) {
    if (!x.amount) continue
    const id = `cal-exp-${eventId}-${bare(x.label)}`
    const at = next.findIndex((e) => e.id === id)
    if (at >= 0) {
      next[at] = { ...next[at], kind: x.kind, title: x.label, amount: x.amount }
      continue
    }
    const manual = next.some(
      (e) => e.kind === x.kind && !e.id.startsWith('cal-') && bare(e.title) !== '' && (bare(e.title).includes(bare(x.label)) || bare(x.label).includes(bare(e.title))),
    )
    if (!manual) next.push({ id, kind: x.kind, title: x.label, amount: x.amount, date: fallbackDate })
  }
  return next
}

/** 고른 줄을 새 프로젝트 / 수정할 프로젝트로 나눈다 */
export function rowsToProjects(rows: ImportRow[]): { created: Project[]; updated: Project[] } {
  const created: Project[] = []
  const updated: Project[] = []
  for (const r of rows) {
    const amount = payAmount(r.pay)
    const calendarExtra = extraKey(r.incomes, r.labor, r.expenses)
    if (r.project && r.state === 'match') {
      // 이미 있는 프로젝트에 일정만 연결한다. 이름·날짜·입력해 둔 받을 금액은 그대로,
      // 받을 금액이 비어 있을 때만 캘린더 페이로 채운다.
      const total = r.project.amount || amount
      updated.push({
        ...r.project,
        amount: total,
        entries: syncEntries(r.project.entries, r.event.id, total, r.incomes, r.labor, r.project.date || r.date, r.expenses),
        calendarEventId: r.event.id,
        calendarPay: amount,
        calendarExtra,
      })
      continue
    }
    if (r.project) {
      // 받을 금액은 캘린더 페이가 바뀌었을 때만 고친다 (장부에서 손으로 고친 금액을 지키려고).
      // 기존 입금·인건비 기록은 지우지 않고, 메모의 입금·인건비만 더하거나 고친다.
      const total = r.changes.pay ? amount : r.project.amount
      const date = r.date || r.project.date
      updated.push({
        ...r.project,
        amount: total,
        date,
        entries: syncEntries(r.project.entries, r.event.id, total, r.incomes, r.labor, date, r.expenses),
        calendarPay: amount,
        calendarExtra,
      })
      continue
    }
    created.push({
      id: uid('p'),
      name: r.title,
      client: '',
      date: r.date,
      amount,
      dueDate: '',
      memo: `구글 캘린더 '${r.calendar}'에서 가져옴`,
      entries: syncEntries([], r.event.id, amount, r.incomes, r.labor, r.date, r.expenses),
      createdAt: new Date().toISOString(),
      calendarEventId: r.event.id,
      calendarPay: amount,
      calendarExtra,
    })
  }
  return { created, updated }
}
