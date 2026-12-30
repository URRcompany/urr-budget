/**
 * 구글 캘린더 일정 → 프로젝트 가져오기 검증.
 * Run: npx --yes tsx scripts/check-calendar-import.ts
 */
import assert from 'node:assert/strict'
import { buildRows, parseIncome, parseIncomes, parseExpenses, parseLabor, parsePay, rowsToProjects, type CalendarEvent } from '../src/lib/calendarImport'
import { normalizeStore } from '../src/hooks/useStore'
import type { AppStore } from '../src/types'

// 페이 줄 읽기 — 실제 캘린더 메모 형식
assert.deepEqual(parsePay('아티스트 라이브클립 조명감독\n준비: 조명 무선 세팅\n페이: 40'), { kind: 'amount', amount: 400_000 })
assert.deepEqual(parsePay('캠 1대\n페이: 15'), { kind: 'amount', amount: 150_000 })
assert.deepEqual(parsePay('역할: 조명감독\n페이: 30'), { kind: 'amount', amount: 300_000 })
assert.deepEqual(parsePay('- 인터뷰 포함\n\n페이: 25'), { kind: 'amount', amount: 250_000 })
assert.deepEqual(parsePay('페이: 없음'), { kind: 'none' })
assert.deepEqual(parsePay('페이: 미정 — 확인 필요'), { kind: 'unknown' })
assert.deepEqual(parsePay('역할: 미정\n페이: 미정'), { kind: 'unknown' })
assert.deepEqual(parsePay('확인할 것: 16·20·23일 촬영 역할과 페이'), { kind: 'missing' })
assert.deepEqual(parsePay(undefined), { kind: 'missing' })
// 다른 표기
assert.deepEqual(parsePay('하루페이 25'), { kind: 'amount', amount: 250_000 })
assert.deepEqual(parsePay('페이: 40만'), { kind: 'amount', amount: 400_000 })
assert.deepEqual(parsePay('페이: 1,200만'), { kind: 'amount', amount: 12_000_000 })
assert.deepEqual(parsePay('페이: 400,000원'), { kind: 'amount', amount: 400_000 })
assert.deepEqual(parsePay('메모<br>페이: 40'), { kind: 'amount', amount: 400_000 })

const events: CalendarEvent[] = [
  { id: 'a', summary: '정섭감독 촬영 - 조명감독', description: '역할: 조명감독\n페이: 30', start: { date: '2026-11-23' } },
  { id: 'b', summary: '장애경제인대회 촬영', description: '페이: 25', start: { dateTime: '2026-11-18T10:00:00+09:00' } },
  { id: 'c', summary: '(미정) 정섭감독 촬영', description: '페이: 미정', start: { date: '2026-11-24' } },
  { id: 'd', summary: '1차 납품: 현대메디텍 브랜드필름', start: { date: '2026-11-26' } },
  { id: 'e', summary: '취소된 촬영', description: '페이: 10', status: 'cancelled', start: { date: '2026-11-20' } },
]
let rows = buildRows([{ calendar: '촬영', events }], [])
assert.equal(rows.length, 4, '취소된 일정은 빠진다')
assert.deepEqual(rows.map((r) => r.event.id), ['b', 'a', 'c', 'd'], '날짜순')
assert.equal(rows.find((r) => r.event.id === 'b')!.date, '2026-11-18')
assert.equal(rows.find((r) => r.event.id === 'a')!.preselect, true)
assert.equal(rows.find((r) => r.event.id === 'c')!.preselect, true, '촬영 캘린더의 미정 일정도 금액 미정으로 가져온다')
assert.equal(rows.find((r) => r.event.id === 'c')!.title, '정섭감독 촬영', '(미정) 머리표 제거')
assert.equal(rows.find((r) => r.event.id === 'd')!.preselect, true, '촬영 캘린더는 페이 줄이 없어도 가져온다')

// 가져오기 → 프로젝트
const { created } = rowsToProjects(rows.filter((r) => r.preselect))
assert.equal(created.length, 4)
assert.equal(created.find((x) => x.calendarEventId === 'c')!.amount, 0, '페이 미정은 금액 미정(0)')
const p = created.find((x) => x.calendarEventId === 'a')!
assert.equal(p.amount, 300_000)
assert.equal(p.date, '2026-11-23')
assert.equal(p.calendarPay, 300_000)

// 저장 후 다시 열면 '이미 가져옴'
const withPayment = { ...p, entries: [{ id: 'i', kind: 'income' as const, title: '', amount: 100_000, date: '2026-11-30' }] }
rows = buildRows([{ calendar: '촬영', events }], [withPayment])
assert.equal(rows.find((r) => r.event.id === 'a')!.state, 'linked')

// 캘린더에서 페이가 바뀌면 '바뀜' → 금액만 고치고 입금 기록은 유지
const changedEvents = events.map((e) => (e.id === 'a' ? { ...e, description: '페이: 35' } : e))
rows = buildRows([{ calendar: '촬영', events: changedEvents }], [withPayment])
const row = rows.find((r) => r.event.id === 'a')!
assert.equal(row.state, 'changed')
assert.equal(row.preselect, true)
const { updated } = rowsToProjects([row])
assert.equal(updated[0].id, p.id)
assert.equal(updated[0].amount, 350_000)
assert.equal(updated[0].entries.length, 1, '입금 기록 유지')

// 저장소 정리: 캘린더 연결 정보는 남기고, 없는 프로젝트엔 키를 만들지 않는다 (Firestore undefined 방지)
const store = normalizeStore({
  version: 4,
  activeProjectId: null,
  projects: [p, { ...p, id: 'plain', calendarEventId: undefined, calendarPay: undefined }],
} as AppStore)
assert.equal(store.projects[0].calendarEventId, 'a')
assert.equal(store.projects[0].calendarPay, 300_000)
assert.equal('calendarEventId' in store.projects[1], false)
assert.equal('calendarPay' in store.projects[1], false)

console.log('calendar import ✓')

// 캘린더와 연결 안 된 기존 프로젝트(손으로 넣었거나 예전에 옮긴 것)는 새로 추가하지 않고 연결한다
{
  const existing = (id: string, name: string, date: string, amount: number) => ({
    id, name, client: '', date, amount, dueDate: '', memo: '', entries: [], createdAt: '2026-11-14T00:00:00.000Z',
  })
  const projects = [
    existing('p1', '장애경제인대회 촬영', '2026-11-18', 250_000),
    existing('p2', '아티스트 라이브클립 (조명감독)', '2026-11-18', 400_000),
    existing('p3', '구로성심병원', '2026-12-09', 0),
    existing('p4', '구로성심병원', '2026-11-04', 420_000),
  ]
  const ev = (id: string, summary: string, date: string, description: string): CalendarEvent => ({
    id, summary, description, start: { date },
  })
  const r = buildRows([{ calendar: '촬영', events: [
    ev('e1', '장애경제인대회 촬영', '2026-11-18', '페이: 25'),
    ev('e2', '정섭감독 촬영 - 아티스트 라이브클립 조명감독', '2026-11-18', '페이: 40'),
    ev('e3', '현길감독 촬영 - 구로성심병원', '2026-12-09', '페이: 30'),
    ev('e4', '새 촬영', '2026-11-30', '페이: 20'),
  ] }], projects)
  const byId = Object.fromEntries(r.map((x) => [x.event.id, x]))
  assert.equal(byId.e1.state, 'match'); assert.equal(byId.e1.project?.id, 'p1')
  assert.equal(byId.e2.state, 'match'); assert.equal(byId.e2.project?.id, 'p2')
  assert.equal(byId.e3.state, 'match'); assert.equal(byId.e3.project?.id, 'p3', '날짜가 같은 쪽과만 짝')
  assert.equal(byId.e4.state, 'new')
  const { created, updated } = rowsToProjects(r)
  assert.equal(created.length, 1, '새 일정만 추가')
  const u3 = updated.find((p) => p.id === 'p3')!
  assert.equal(u3.amount, 300_000, '받을 금액이 비어 있으면 채움'); assert.equal(u3.calendarEventId, 'e3')
  const u2 = updated.find((p) => p.id === 'p2')!
  assert.equal(u2.amount, 400_000); assert.equal(u2.name, '아티스트 라이브클립 (조명감독)', '이름은 그대로')
  // 연결 후 다시 열면 '이미 가져옴'
  const again = buildRows([{ calendar: '촬영', events: [ev('e3', '현길감독 촬영 - 구로성심병원', '2026-12-09', '페이: 30')] }], [u3])
  assert.equal(again[0].state, 'linked')
  console.log('calendar import (기존 프로젝트 연결) ✓')
}

// '페이: 없음' 촬영과 '업무' 캘린더 일정은 기본으로 빼고, 업무 일정이라도 페이가 적혀 있으면 넣는다
{
  const ev = (id: string, summary: string, description?: string): CalendarEvent => ({ id, summary, description, start: { date: '2026-11-16' } })
  const r = buildRows([
    { calendar: '촬영', events: [ev('n', '정섭감독 촬영 - 조명감독+촬영감독', '페이: 없음'), ev('m', '(미정) 마켓 612 촬영 - 기간 중 2회차', '11/30~12/4 중 2회차')] },
    { calendar: '업무', events: [ev('w1', '최준범 대표님 사무실 방문', '시간: 미정'), ev('w2', '편집 외주', '페이: 20')] },
  ], [])
  const by = Object.fromEntries(r.map((x) => [x.event.id, x]))
  assert.equal(by.n.relevant, false); assert.equal(by.n.preselect, false, '페이 없음은 뺀다')
  assert.equal(by.m.relevant, true); assert.equal(by.m.preselect, true, '(미정) 촬영도 넣는다')
  assert.equal(by.m.title, '마켓 612 촬영 - 기간 중 2회차')
  assert.equal(by.w1.preselect, false, '업무 일정은 뺀다')
  assert.equal(by.w2.preselect, true, '업무라도 페이가 있으면 넣는다')
  console.log('calendar import (가져올 범위) ✓')
}

// 입금·인건비 줄 읽기 — 실제 캘린더 메모 형식
{
  assert.deepEqual(parsePay('페이: 미정 (12/5 확인)'), { kind: 'unknown' }, '미정 뒤 날짜를 금액으로 읽지 않는다')
  assert.deepEqual(parsePay('입금: 완료 (12/5 확인)\n페이: 30'), { kind: 'amount', amount: 300_000 })
  assert.deepEqual(parseIncome('입금: 완료 (12/5 확인)\n페이: 30', '2026-12-02'), { done: true, date: '2026-12-05', amount: 0 })
  assert.deepEqual(parseIncome('입금: 완료 (1/5 확인)', '2026-12-20'), { done: true, date: '2027-01-05', amount: 0 }, '해를 넘긴 입금')
  assert.deepEqual(parseIncome('입금: 완료', '2026-12-02'), { done: true, date: '', amount: 0 })
  assert.deepEqual(parseIncome('입금: 대기', '2026-12-02'), { done: false })
  assert.deepEqual(parseIncome('입금: 확인 필요', '2026-12-02'), { done: false })
  assert.deepEqual(parseIncome('페이: 30', '2026-12-02'), { done: false })
  assert.deepEqual(parseLabor('편집 인건비: 20만 원 (인제감독, 지급 필요)'), [{ role: '편집', name: '인제감독', amount: 200_000, paid: false }])
  assert.deepEqual(parseLabor('편집 인건비: 20 (인제감독, 지급 완료)'), [{ role: '편집', name: '인제감독', amount: 200_000, paid: true }])
  assert.deepEqual(parseLabor('편집 인건비: 미정'), [{ role: '편집', name: '', amount: 0, paid: false }])
  assert.deepEqual(parseLabor('페이: 40'), [])

  const memo = '입금: 완료 (12/5 확인)\n편집 인건비: 20만 원 (인제감독, 지급 필요)\n1차 납품 11/26, 최종 납품 11/30\n페이: 95'
  const ev: CalendarEvent = { id: 'hm', summary: '현대메디텍 브랜드필름 촬영', description: memo, start: { date: '2026-11-22' } }

  // 처음 가져올 때: 받을 금액 95만, 입금 95만(12/5), 인건비 20만(지급 전)
  const fresh = rowsToProjects(buildRows([{ calendar: '촬영', events: [ev] }], [])).created[0]
  assert.equal(fresh.amount, 950_000)
  const inc = fresh.entries.find((e) => e.kind === 'income')!
  assert.equal(inc.amount, 950_000); assert.equal(inc.date, '2026-12-05')
  const lab = fresh.entries.find((e) => e.kind === 'labor')!
  assert.equal(lab.title, '인제감독'); assert.equal(lab.role, '편집'); assert.equal(lab.amount, 200_000); assert.equal(lab.paid, false)

  // 입금 줄을 적기 전에 가져온 프로젝트 (예전 버전) → 다시 열면 '바뀜', 고르면 입금·인건비가 들어간다
  const old = { ...fresh, entries: [], calendarExtra: undefined }
  let rows = buildRows([{ calendar: '촬영', events: [ev] }], [old])
  assert.equal(rows[0].state, 'changed', '메모의 입금·인건비가 바뀌면 바뀜')
  assert.equal(rows[0].changes.extra, true); assert.equal(rows[0].changes.pay, false)
  let up = rowsToProjects(rows).updated[0]
  assert.equal(up.entries.filter((e) => e.kind === 'income').length, 1)
  assert.equal(up.entries.filter((e) => e.kind === 'labor').length, 1)

  // 한 번 더 열면 '이미 가져옴', 다시 적용해도 중복 없음
  rows = buildRows([{ calendar: '촬영', events: [ev] }], [up])
  assert.equal(rows[0].state, 'linked')
  up = rowsToProjects(rows.map((r) => ({ ...r, state: 'changed' as const }))).updated[0]
  assert.equal(up.entries.length, 2, '같은 입금·인건비를 두 번 넣지 않는다')

  // 장부에서 이미 일부 입금을 기록해 뒀으면 남은 금액만 넣는다
  const partial = { ...old, entries: [{ id: 'm1', kind: 'income' as const, title: '', amount: 500_000, date: '2026-11-30' }] }
  up = rowsToProjects(buildRows([{ calendar: '촬영', events: [ev] }], [partial])).updated[0]
  assert.deepEqual(up.entries.filter((e) => e.kind === 'income').map((e) => e.amount), [500_000, 450_000])

  // 장부에서 받을 금액을 손으로 고쳤으면, 페이가 그대로인 동안은 덮어쓰지 않는다
  const edited = { ...old, amount: 1_045_000 }
  up = rowsToProjects(buildRows([{ calendar: '촬영', events: [ev] }], [edited])).updated[0]
  assert.equal(up.amount, 1_045_000)

  // 인건비를 장부에 손으로 넣어 뒀으면 새로 만들지 않는다
  const manualLabor = { ...old, entries: [{ id: 'l1', kind: 'labor' as const, title: '인제감독', role: '편집', amount: 200_000, date: '', paid: true }] }
  up = rowsToProjects(buildRows([{ calendar: '촬영', events: [ev] }], [manualLabor])).updated[0]
  assert.equal(up.entries.filter((e) => e.kind === 'labor').length, 1)

  // 저장소 정리에서 calendarExtra 유지
  const st = normalizeStore({ version: 4, activeProjectId: null, projects: [fresh] } as AppStore)
  assert.equal(st.projects[0].calendarExtra, fresh.calendarExtra)
  console.log('calendar import (입금·인건비) ✓')
}

// 경비 줄: '… 비용:' · '식대·진행비:' → 장비 렌탈 / 식비·기타
{
  const memo = [
    '시간: 미정 — 확정되면 입력',
    '역할: 제작 (견적 URR-261218-01)',
    '1차 납품 12/26, 최종 납품 12/28',
    '페이: 475',
    '연출 인건비: 40만 원 (지급 필요)',
    '보조 인건비: 15만 원 (지급 필요)',
    '헤메 인건비: 30만 원 (지급 필요)',
    '로케이션 비용: 90만 원',
    '장비 비용: 10만 원',
    '소품 비용: 20만 원',
    '식대·진행비: 10만 원',
  ].join('\n')
  assert.deepEqual(parsePay(memo), { kind: 'amount', amount: 4_750_000 })
  assert.equal(parseLabor(memo).length, 3)
  assert.deepEqual(parseExpenses(memo), [
    { label: '로케이션', kind: 'misc', amount: 900_000 },
    { label: '장비', kind: 'equipment', amount: 100_000 },
    { label: '소품', kind: 'misc', amount: 200_000 },
    { label: '식대·진행비', kind: 'misc', amount: 100_000 },
  ])
  assert.deepEqual(parseExpenses('페이: 40\n편집 인건비: 20\n입금: 완료'), [], '페이·인건비·입금 줄은 경비가 아니다')
  assert.deepEqual(parseExpenses('장비 비용: 미정'), [{ label: '장비', kind: 'equipment', amount: 0 }])
  assert.deepEqual(parseExpenses('로케이션 비용: 없음'), [])
  assert.deepEqual(parseExpenses('장소: 렌탈샵 앞\n챙겨갈 것: 렌탈 장비'), [], '이름에 비용이 없으면 경비가 아니다')

  const ev: CalendarEvent = { id: 'am', summary: 'another minute 촬영', description: memo, start: { date: '2026-12-22' } }
  const fresh = rowsToProjects(buildRows([{ calendar: '촬영', events: [ev] }], [])).created[0]
  const kinds = (p: typeof fresh, k: string) => p.entries.filter((e) => e.kind === k).map((e) => [e.title, e.amount])
  assert.deepEqual(kinds(fresh, 'equipment'), [['장비', 100_000]])
  assert.deepEqual(kinds(fresh, 'misc'), [['로케이션', 900_000], ['소품', 200_000], ['식대·진행비', 100_000]])
  assert.equal(fresh.entries.filter((e) => e.kind === 'labor').length, 3)

  // 다시 열면 '이미 가져옴', 경비 금액을 고치면 '바뀜'이 되고 같은 기록을 고친다
  let rows = buildRows([{ calendar: '촬영', events: [ev] }], [fresh])
  assert.equal(rows[0].state, 'linked')
  const ev2 = { ...ev, description: memo.replace('로케이션 비용: 90만 원', '로케이션 비용: 100만 원') }
  rows = buildRows([{ calendar: '촬영', events: [ev2] }], [fresh])
  assert.equal(rows[0].state, 'changed')
  assert.equal(rows[0].changes.extra, true)
  const up = rowsToProjects(rows).updated[0]
  assert.deepEqual(kinds(up, 'misc'), [['로케이션', 1_000_000], ['소품', 200_000], ['식대·진행비', 100_000]])

  // 예전에 경비 줄 없이 가져온 프로젝트에 장부에서 손으로 넣은 경비가 있으면 새로 만들지 않는다
  const old = { ...fresh, calendarExtra: '', entries: [{ id: 'x1', kind: 'misc' as const, title: '로케이션', amount: 800_000, date: '2026-12-22' }] }
  const up2 = rowsToProjects(buildRows([{ calendar: '촬영', events: [ev] }], [old])).updated[0]
  assert.deepEqual(kinds(up2, 'misc'), [['로케이션', 800_000], ['소품', 200_000], ['식대·진행비', 100_000]])

  // 경비 줄이 없는 예전 일정은 비교 문자열이 그대로라 '바뀜'으로 뜨지 않는다
  const plain: CalendarEvent = { id: 'p', summary: '정섭감독 촬영', description: '페이: 30\n편집 인건비: 20 (인제감독, 지급 필요)', start: { date: '2026-11-23' } }
  const pp = rowsToProjects(buildRows([{ calendar: '촬영', events: [plain] }], [])).created[0]
  assert.equal(pp.calendarExtra, '인건비:편집|인제감독|200000|0')
  console.log('calendar import (경비) ✓')
}

// 나눠 받는 입금: '입금: 금액 완료' → 그 금액만 수입으로
{
  assert.deepEqual(parseIncome('입금: 242.175만 원 완료 (선금, 12/23)', '2026-12-22'), { done: true, date: '2026-12-23', amount: 2_421_750 })
  assert.deepEqual(parseIncome('입금: 242.175만 원 완료 (선금 50%)', '2026-12-22'), { done: true, date: '', amount: 2_421_750 }, '날짜 없음, 50%는 금액이 아니다')
  assert.deepEqual(parseIncome('입금: 50% 완료 12/23', '2026-12-22'), { done: true, date: '2026-12-23', amount: 0 }, '금액 없이 퍼센트만 쓰면 남은 전액')
  assert.deepEqual(parseIncome('입금: 2,421,750원 완료 (2026-12-23)', '2026-12-22'), { done: true, date: '2026-12-23', amount: 2_421_750 })
  assert.deepEqual(parseIncomes('입금: 242.175 완료 (선금)\n입금: 242.175 대기 (잔금)', '2026-12-22'), [{ done: true, date: '', amount: 2_421_750 }])

  const memo = (lines: string[]) => ['페이: 484.35', ...lines].join('\n')
  const ev: CalendarEvent = { id: 'am', summary: 'another minute 촬영', description: memo(['입금: 242.175만 원 완료 (선금)']), start: { date: '2026-12-22' } }
  const fresh = rowsToProjects(buildRows([{ calendar: '촬영', events: [ev] }], [])).created[0]
  const inc = (p: typeof fresh) => p.entries.filter((e) => e.kind === 'income').map((e) => [e.amount, e.date])
  assert.deepEqual(inc(fresh), [[2_421_750, '2026-12-22']], '선금만 들어가고, 날짜가 없으면 촬영일')
  assert.equal(fresh.amount, 4_843_500)

  // 다시 열면 '이미 가져옴', 다시 적용해도 중복 없음
  let rows = buildRows([{ calendar: '촬영', events: [ev] }], [fresh])
  assert.equal(rows[0].state, 'linked')
  let up = rowsToProjects(rows.map((r) => ({ ...r, state: 'changed' as const }))).updated[0]
  assert.equal(inc(up).length, 1)

  // 날짜를 나중에 적으면 '바뀜' → 같은 기록의 날짜만 고친다
  const dated = { ...ev, description: memo(['입금: 242.175만 원 완료 (선금, 12/24)']) }
  rows = buildRows([{ calendar: '촬영', events: [dated] }], [fresh])
  assert.equal(rows[0].state, 'changed')
  up = rowsToProjects(rows).updated[0]
  assert.deepEqual(inc(up), [[2_421_750, '2026-12-24']])

  // 잔금 줄을 더하면 잔금만 따로 들어간다
  const both = { ...ev, description: memo(['입금: 242.175만 원 완료 (선금, 12/24)', '입금: 242.175만 원 완료 (잔금, 1/10)']) }
  const up2 = rowsToProjects(buildRows([{ calendar: '촬영', events: [both] }], [up])).updated[0]
  assert.deepEqual(inc(up2), [[2_421_750, '2026-12-24'], [2_421_750, '2027-01-10']])

  // 선금 뒤에 금액 없는 '입금: 완료'를 쓰면 남은 금액만 들어간다
  const rest = { ...ev, description: memo(['입금: 242.175만 원 완료 (선금, 12/24)', '입금: 완료 (1/10)']) }
  const up3 = rowsToProjects(buildRows([{ calendar: '촬영', events: [rest] }], [up])).updated[0]
  assert.deepEqual(inc(up3), [[2_421_750, '2026-12-24'], [2_421_750, '2027-01-10']])

  // 장부에 선금을 손으로 넣어 뒀으면 새로 만들지 않는다
  const manual = { ...fresh, calendarExtra: '', entries: [{ id: 'm1', kind: 'income' as const, title: '선금', amount: 2_421_750, date: '2026-12-23' }] }
  const up4 = rowsToProjects(buildRows([{ calendar: '촬영', events: [ev] }], [manual])).updated[0]
  assert.deepEqual(inc(up4), [[2_421_750, '2026-12-23']])

  // 금액 없는 예전 '입금: 완료' 메모는 비교 문자열이 그대로
  const old = rowsToProjects(buildRows([{ calendar: '촬영', events: [{ id: 'o', summary: 'x 촬영', description: '페이: 30\n입금: 완료 (12/5)', start: { date: '2026-12-02' } }] }], [])).created[0]
  assert.equal(old.calendarExtra, '입금:2026-12-05')
  assert.deepEqual(inc(old), [[300_000, '2026-12-05']])
  console.log('calendar import (나눠 받는 입금) ✓')
}
