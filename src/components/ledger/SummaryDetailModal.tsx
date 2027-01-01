import type { Entry, Project } from '../../types'
import { ENTRY_KIND_LABEL } from '../../types'
import type { Ledger } from '../../lib/money'
import { dshort, won } from './format'

/** 요약 카드 종류 */
export type SummaryKind = 'due' | 'received' | 'expense' | 'cash'

interface SummaryDetailModalProps {
  kind: SummaryKind
  projects: Project[]
  ledger: (p: Project) => Ledger
  onClose: () => void
  /** 줄을 누르면 그 프로젝트를 연다 */
  onOpenProject: (p: Project) => void
}

const TITLE: Record<SummaryKind, string> = {
  due: '아직 받을 돈',
  received: '받은 돈',
  expense: '쓴 돈',
  cash: '지금 남은 돈',
}

type EntryRow = { project: Project; entry: Entry }

function entryRows(projects: Project[], pick: (e: Entry) => boolean): EntryRow[] {
  return projects
    .flatMap((project) => project.entries.filter(pick).map((entry) => ({ project, entry })))
    .sort((a, b) => (b.entry.date || '0').localeCompare(a.entry.date || '0'))
}

const sum = (rows: EntryRow[]) => rows.reduce((s, r) => s + r.entry.amount, 0)
const dateCell = (d: string) => (d ? dshort(d) : '—')

export function SummaryDetailModal({ kind, projects, ledger, onClose, onOpenProject }: SummaryDetailModalProps) {
  const open = (p: Project) => {
    onClose()
    onOpenProject(p)
  }

  let body: React.ReactNode
  if (kind === 'due') body = <DueDetail projects={projects} ledger={ledger} open={open} />
  else if (kind === 'received') body = <ReceivedDetail projects={projects} open={open} />
  else if (kind === 'expense') body = <ExpenseDetail projects={projects} open={open} />
  else body = <CashDetail projects={projects} ledger={ledger} open={open} />

  return (
    <div className="lg-overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="lg-modal lg-detail">
        <h2>{TITLE[kind]} 상세내역</h2>
        {body}
        <p className="lg-meta" style={{ marginTop: 10 }}>
          줄을 누르면 그 프로젝트를 열어요. 위에서 고른 기간 기준이에요.
        </p>
        <div className="lg-mfoot">
          <span className="lg-spacer" />
          <button type="button" className="lg-btn" onClick={onClose}>
            닫기
          </button>
        </div>
      </div>
    </div>
  )
}

function Empty({ text }: { text: string }) {
  return <div className="lg-empty-li">{text}</div>
}

/* 아직 받을 돈: 촬영 끝났는데 다 못 받은 프로젝트 + 줘야 할 인건비가 남은 프로젝트, 그리고 촬영 예정 */
function DueDetail({ projects, ledger, open }: { projects: Project[]; ledger: (p: Project) => Ledger; open: (p: Project) => void }) {
  const rows = projects
    .map((p) => ({ p, l: ledger(p) }))
    .filter(({ l }) => (l.status !== 'done' && l.due > 0) || l.laborUnpaid > 0)
    .sort((a, b) => (a.p.date || '9').localeCompare(b.p.date || '9'))
  const past = rows.filter((r) => !r.l.upcoming)
  const upcoming = rows.filter((r) => r.l.upcoming)
  const signed = (n: number) => (n < 0 ? `−${won(-n)}` : won(n))
  const table = (list: typeof rows) => {
    const due = list.reduce((s, r) => s + r.l.due, 0)
    const labor = list.reduce((s, r) => s + r.l.laborUnpaid, 0)
    return (
      <div className="lg-table-wrap">
        <table className="lg-table">
          <thead>
            <tr>
              <th>촬영일</th>
              <th>프로젝트</th>
              <th className="r lg-hide-sm">받을 금액</th>
              <th className="r lg-hide-sm">받은 돈</th>
              <th className="r">남은 돈</th>
              <th className="r">줄 인건비</th>
              <th className="r">빼면</th>
            </tr>
          </thead>
          <tbody>
            {list.map(({ p, l }) => (
              <tr key={p.id} className="clickable" onClick={() => open(p)}>
                <td className="lg-num">{dateCell(p.date)}</td>
                <td>
                  {p.name}
                  {l.overdue && <span className="lg-badge lg-b-late">기한 지남</span>}
                </td>
                <td className="r lg-num lg-hide-sm">{won(l.amount)}</td>
                <td className="r lg-num lg-hide-sm">{won(l.received)}</td>
                <td className="r lg-num">
                  <b>{won(l.due)}</b>
                </td>
                <td className="r lg-num lg-red">{l.laborUnpaid ? `−${won(l.laborUnpaid)}` : '—'}</td>
                <td className="r lg-num">{signed(l.due - l.laborUnpaid)}</td>
              </tr>
            ))}
            <tr className="lg-detail-total">
              <td colSpan={2}>합계 {list.length}건</td>
              <td className="lg-hide-sm" colSpan={2} />
              <td className="r lg-num">
                <b>{won(due)}</b>
              </td>
              <td className="r lg-num lg-red">{labor ? `−${won(labor)}` : '—'}</td>
              <td className="r lg-num">
                <b>{signed(due - labor)}</b>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    )
  }
  return (
    <>
      <div className="lg-sec">
        <span>촬영 끝났는데 입금 안 된 돈 · 줘야 할 인건비 · 오래된 촬영 순</span>
      </div>
      {past.length ? table(past) : <Empty text="촬영 끝난 건은 모두 입금 완료 👏" />}
      {upcoming.length > 0 && (
        <>
          <div className="lg-sec" style={{ marginTop: 16 }}>
            <span>촬영 예정 (위 금액에는 안 들어감)</span>
          </div>
          {table(upcoming)}
        </>
      )}
    </>
  )
}

/* 받은 돈: 입금 기록 최신순 */
function ReceivedDetail({ projects, open }: { projects: Project[]; open: (p: Project) => void }) {
  const rows = entryRows(projects, (e) => e.kind === 'income')
  if (!rows.length) return <Empty text="아직 입금 기록이 없어요" />
  return (
    <div className="lg-table-wrap">
      <table className="lg-table">
        <thead>
          <tr>
            <th>입금일</th>
            <th>프로젝트</th>
            <th className="lg-hide-sm">메모</th>
            <th className="r">금액</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(({ project, entry }) => (
            <tr key={entry.id} className="clickable" onClick={() => open(project)}>
              <td className="lg-num">{dateCell(entry.date)}</td>
              <td>{project.name}</td>
              <td className="lg-hide-sm lg-meta">{entry.title}</td>
              <td className="r lg-num">{won(entry.amount)}</td>
            </tr>
          ))}
          <tr className="lg-detail-total">
            <td colSpan={2}>합계 {rows.length}건</td>
            <td className="lg-hide-sm" />
            <td className="r lg-num">
              <b>{won(sum(rows))}</b>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  )
}

/* 쓴 돈: 인건비 · 장비 · 기타로 나눠 최신순 */
function ExpenseDetail({ projects, open }: { projects: Project[]; open: (p: Project) => void }) {
  const groups = (['labor', 'equipment', 'misc'] as const)
    .map((kind) => ({ kind, rows: entryRows(projects, (e) => e.kind === kind) }))
    .filter((g) => g.rows.length)
  if (!groups.length) return <Empty text="아직 지출 기록이 없어요" />
  return (
    <>
      {groups.map(({ kind, rows }, i) => (
        <div key={kind} style={{ marginTop: i ? 16 : 0 }}>
          <div className="lg-sec">
            <span>
              {ENTRY_KIND_LABEL[kind]} · {won(sum(rows))}
            </span>
            {kind === 'labor' && sum(rows.filter((r) => !r.entry.paid)) > 0 && (
              <span className="lg-red">아직 안 준 돈 {won(sum(rows.filter((r) => !r.entry.paid)))}</span>
            )}
          </div>
          <div className="lg-table-wrap">
            <table className="lg-table">
              <thead>
                <tr>
                  <th>날짜</th>
                  <th>프로젝트</th>
                  <th>{kind === 'labor' ? '이름' : '항목'}</th>
                  <th className="r">금액</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(({ project, entry }) => (
                  <tr key={entry.id} className="clickable" onClick={() => open(project)}>
                    <td className="lg-num">{dateCell(entry.date)}</td>
                    <td>{project.name}</td>
                    <td>
                      {entry.title || '—'}
                      {entry.role ? <span className="lg-meta"> · {entry.role}</span> : null}
                      {kind === 'labor' && !entry.paid && <span className="lg-badge lg-b-late">안 줌</span>}
                    </td>
                    <td className="r lg-num">{won(entry.amount)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ))}
    </>
  )
}

/* 지금 남은 돈: 받은 돈 − 이미 낸 돈, 프로젝트별 */
function CashDetail({ projects, ledger, open }: { projects: Project[]; ledger: (p: Project) => Ledger; open: (p: Project) => void }) {
  const rows = projects
    .map((p) => {
      const l = ledger(p)
      const paidOut = l.expense - l.laborUnpaid
      return { p, l, paidOut, cash: l.received - paidOut }
    })
    .filter((r) => r.l.received || r.paidOut || r.l.laborUnpaid)
    .sort((a, b) => (b.p.date || '0').localeCompare(a.p.date || '0'))
  const received = rows.reduce((s, r) => s + r.l.received, 0)
  const paidOut = rows.reduce((s, r) => s + r.paidOut, 0)
  const unpaid = rows.reduce((s, r) => s + r.l.laborUnpaid, 0)
  const profit = projects.reduce((s, p) => s + ledger(p).profit, 0)
  return (
    <>
      <div className="lg-detail-calc">
        <div>
          <span>받은 돈</span>
          <span className="lg-num">{won(received)}</span>
        </div>
        <div>
          <span>− 이미 낸 돈</span>
          <span className="lg-num">{won(paidOut)}</span>
        </div>
        <div className="is-total">
          <span>= 지금 남은 돈</span>
          <span className={`lg-num ${received - paidOut < 0 ? 'lg-red' : ''}`}>{won(received - paidOut)}</span>
        </div>
        {unpaid > 0 && (
          <div className="lg-meta">
            <span>아직 안 준 인건비 (나갈 돈)</span>
            <span className="lg-num lg-red">{won(unpaid)}</span>
          </div>
        )}
        <div className="lg-meta">
          <span>다 받고 다 주면 예상 수익</span>
          <span className="lg-num">{won(profit)}</span>
        </div>
      </div>
      {rows.length ? (
        <div className="lg-table-wrap" style={{ marginTop: 14 }}>
          <table className="lg-table">
            <thead>
              <tr>
                <th>촬영일</th>
                <th>프로젝트</th>
                <th className="r lg-hide-sm">받은 돈</th>
                <th className="r lg-hide-sm">낸 돈</th>
                <th className="r">남은 돈</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(({ p, l, paidOut: out, cash }) => (
                <tr key={p.id} className="clickable" onClick={() => open(p)}>
                  <td className="lg-num">{dateCell(p.date)}</td>
                  <td>{p.name}</td>
                  <td className="r lg-num lg-hide-sm">{won(l.received)}</td>
                  <td className="r lg-num lg-hide-sm">{won(out)}</td>
                  <td className={`r lg-num ${cash < 0 ? 'lg-red' : ''}`}>{won(cash)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <Empty text="아직 입금·지출 기록이 없어요" />
      )}
    </>
  )
}
