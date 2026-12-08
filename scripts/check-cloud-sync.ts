/**
 * Pure-function checks for cloud sync merge helpers.
 * Run: npx --yes tsx scripts/check-cloud-sync.ts
 */
import assert from 'node:assert/strict'
import {
  mergeStoresByProjectId,
  omitUndefined,
  projectIdsEqual,
  shouldPreferLocalStore,
  storeFingerprint,
} from '../src/lib/cloudSync'
import { normalizeStore } from '../src/hooks/useStore'
import type { AppStore, Entry, Project } from '../src/types'

function project(id: string, name: string): Project {
  return { id, name, client: '', date: '', entries: [], createdAt: '2026-01-01T00:00:00.000Z' }
}

// —— 데이터 유실 방지: 프로젝트 ID 병합 ——
const localOnly: AppStore = {
  version: 4,
  activeProjectId: 'p_new',
  projects: [project('p_old', '기존'), project('p_new', '어제 추가')],
}
const cloudOld: AppStore = {
  version: 4,
  activeProjectId: 'p_old',
  projects: [project('p_old', '기존')],
}

const cloudPreferred = mergeStoresByProjectId(cloudOld, localOnly)
assert.equal(cloudPreferred.version, 4)
assert.equal(cloudPreferred.projects.length, 2)
assert.equal(cloudPreferred.projects.find((p) => p.id === 'p_new')?.name, '어제 추가')

const localPreferred = mergeStoresByProjectId(localOnly, cloudOld)
assert.equal(localPreferred.projects.length, 2)
assert.ok(projectIdsEqual(localPreferred, localOnly))

// dirty 없이 localMeta가 클라우드보다 오래되면 cloud가 이김
assert.equal(
  shouldPreferLocalStore({
    localHasData: true,
    dirtyAt: 0,
    localMetaUpdatedAt: 1000,
    remoteUpdatedAt: 2000,
  }),
  false,
)

// 미동기화 dirty가 있으면 로컬 우선
assert.equal(
  shouldPreferLocalStore({
    localHasData: true,
    dirtyAt: 3000,
    localMetaUpdatedAt: 1000,
    remoteUpdatedAt: 2000,
  }),
  true,
)

const withUndefined = omitUndefined({
  projects: [
    {
      entries: [
        { kind: 'income', title: '계약금', role: undefined, amount: 1 },
        { kind: 'labor', title: '김촬영', role: '촬영', amount: 1 },
      ],
    },
  ],
})
assert.equal('role' in withUndefined.projects[0].entries[0], false)
assert.equal(withUndefined.projects[0].entries[1].role, '촬영')

const normalized = normalizeStore({
  version: 4,
  activeProjectId: null,
  projects: [
    {
      id: 'p1',
      name: 'CF',
      client: '',
      date: '',
      createdAt: '2026-01-01T00:00:00.000Z',
      entries: [
        { id: 'e1', kind: 'income', title: '계약금', amount: 1000, date: '2026-10-16' },
        { id: 'e2', kind: 'labor', title: '김촬영', role: '촬영', amount: 500, date: '2026-10-16' },
      ] as Entry[],
    },
  ],
})
assert.equal('role' in normalized.projects[0].entries[0], false)
assert.equal(normalized.projects[0].entries[1].role, '촬영')

console.log('check-cloud-sync: ok')

// —— 로컬 변경 감지: 내용이 같으면 같은 지문, 캘린더 연결만 바뀌어도 다른 지문 ——
{
  const base: AppStore = normalizeStore({ version: 4, activeProjectId: null, projects: [project('p1', '구로성심병원')] } as AppStore)
  const same = normalizeStore(JSON.parse(JSON.stringify(base)) as AppStore)
  assert.equal(storeFingerprint(base), storeFingerprint(same), '정규화한 같은 내용은 같은 지문')
  const linked = normalizeStore({ ...base, projects: [{ ...base.projects[0], amount: 420_000, calendarEventId: 'ev1', calendarPay: 420_000 }] })
  assert.notEqual(storeFingerprint(base), storeFingerprint(linked), '캘린더 연결·금액 채움도 로컬 변경으로 본다')
  console.log('cloud sync fingerprint ✓')
}
