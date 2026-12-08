import { useEffect, useRef, useState } from 'react'
import type { AppStore } from '../types'
import { useAuth } from '../context/AuthContext'
import {
  isCloudSyncConfigured,
  linkGoogleCredential,
  watchFirebaseUser,
} from '../lib/firebase'
import type { User } from 'firebase/auth'
import {
  pushCloudStore,
  resolveInitialStore,
  subscribeCloudStore,
  setLocalSyncMeta,
  toAppStore,
  mergeStoresByProjectId,
  projectIdsEqual,
  markLocalDirty,
  storeFingerprint,
  type SyncStatus,
} from '../lib/cloudSync'

interface UseCloudSyncOptions {
  store: AppStore
  setStore: (store: AppStore) => void
  normalizeStore: (store: AppStore) => AppStore
}

/** Firebase 세션 복원 대기. 이보다 길면 GIS만 남은 상태로 보고 재로그인 유도 */
const FIREBASE_REAUTH_GRACE_MS = 5000

function syncErrorMessage(err: unknown): string {
  if (err instanceof Error && err.message) return err.message
  return '클라우드 동기화에 실패했습니다.'
}

export function useCloudSync({ store, setStore, normalizeStore }: UseCloudSyncOptions) {
  const { user, syncCredential, clearSyncCredential, signOut } = useAuth()
  const [status, setStatus] = useState<SyncStatus>(
    isCloudSyncConfigured() ? 'idle' : 'off',
  )
  const [lastSyncedAt, setLastSyncedAt] = useState<number | null>(null)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const applyingRemoteRef = useRef(false)
  const initialSyncDoneRef = useRef(false)
  const uidRef = useRef<string | null>(null)
  // 마지막으로 클라우드와 맞춘(받았거나 올린) 내용. 지금 store가 이것과 다르면 올려야 할 로컬 변경이 있다.
  // (예전엔 '원격 적용 횟수' 카운터로 건너뛰었는데, 두 번의 원격 적용이 한 번의 렌더로 합쳐지면
  //  카운터가 남아 다음 로컬 변경 — 예: 캘린더 가져오기 — 이 업로드도 dirty 표시도 안 되고 사라졌다.)
  // 첫 값은 localStorage에서 읽은 내용: 지난번에 못 올린 변경은 dirty 표시로 남아 있다.
  const syncedFingerprintRef = useRef<string>(storeFingerprint(store))
  // 우리가 방금 올린 쓰기의 updatedAt. onSnapshot 에코를 걸러 무한 루프 방지.
  const lastPushedUpdatedAtRef = useRef(0)
  const storeRef = useRef(store)
  const syncCredentialRef = useRef(syncCredential)
  const reauthTimerRef = useRef<number | null>(null)

  storeRef.current = store
  syncCredentialRef.current = syncCredential

  const clearReauthTimer = () => {
    if (reauthTimerRef.current != null) {
      window.clearTimeout(reauthTimerRef.current)
      reauthTimerRef.current = null
    }
  }

  // GIS 로그인 직후 Firebase Auth 연결
  useEffect(() => {
    if (!isCloudSyncConfigured() || !syncCredential) return
    let cancelled = false
    ;(async () => {
      try {
        setStatus('syncing')
        setErrorMessage(null)
        await linkGoogleCredential(syncCredential)
        if (!cancelled) clearSyncCredential()
      } catch (err) {
        if (!cancelled) {
          setStatus('error')
          setErrorMessage(syncErrorMessage(err))
        }
      }
    })()
    return () => {
      cancelled = true
    }
  }, [syncCredential, clearSyncCredential])

  // Firebase 사용자 + 초기 동기화 + 실시간 구독
  useEffect(() => {
    if (!isCloudSyncConfigured() || !user) {
      setStatus(isCloudSyncConfigured() ? 'idle' : 'off')
      initialSyncDoneRef.current = false
      uidRef.current = null
      clearReauthTimer()
      return
    }

    let unsubRemote: (() => void) | null = null
    let cancelled = false

    // Firebase 로그인이 아직 진행 중일 수 있으므로 동기화 준비 상태로 표시한다.
    setStatus('syncing')
    setErrorMessage(null)

    const startForUser = async (fbUser: User) => {
      uidRef.current = fbUser.uid

      if (!initialSyncDoneRef.current) {
        setStatus('syncing')
        const { store: resolved, source, pushedAt } = await resolveInitialStore(
          fbUser.uid,
          storeRef.current,
        )
        if (cancelled) return
        if (pushedAt) lastPushedUpdatedAtRef.current = pushedAt
        applyingRemoteRef.current = true
        const next = normalizeStore(resolved)
        syncedFingerprintRef.current = storeFingerprint(next)
        setStore(next)
        applyingRemoteRef.current = false
        initialSyncDoneRef.current = true
        setLastSyncedAt(Date.now())
        setStatus(source === 'empty' ? 'idle' : 'synced')
      }

      if (!unsubRemote && !cancelled) {
        unsubRemote = subscribeCloudStore(
          fbUser.uid,
          (remote) => {
            if (applyingRemoteRef.current) return
            // 우리가 방금 올린 쓰기(또는 그보다 오래된 것)가 되돌아온 에코는 무시한다.
            if (remote.updatedAt <= lastPushedUpdatedAtRef.current) return
            applyingRemoteRef.current = true
            const remoteStore = toAppStore(remote)
            // 아직 올리지 못한 로컬 변경이 있으면 로컬을 우선한다 (방금 가져온 캘린더 일정 등이
            // 다른 기기의 쓰기에 덮이지 않게). 없으면 원격을 우선하고, 로컬 전용 프로젝트만 보존한다.
            const localUnsynced = storeFingerprint(storeRef.current) !== syncedFingerprintRef.current
            const merged = localUnsynced
              ? mergeStoresByProjectId(storeRef.current, remoteStore)
              : mergeStoresByProjectId(remoteStore, storeRef.current)
            const next = normalizeStore(merged)
            if (!localUnsynced) syncedFingerprintRef.current = storeFingerprint(next)
            setStore(next)
            setLocalSyncMeta(remote.updatedAt)
            applyingRemoteRef.current = false
            setLastSyncedAt(Date.now())
            setStatus('synced')
            setErrorMessage(null)

            if (!localUnsynced && !projectIdsEqual(merged, remoteStore)) {
              void pushCloudStore(fbUser.uid, next)
                .then((ts) => {
                  lastPushedUpdatedAtRef.current = ts
                  syncedFingerprintRef.current = storeFingerprint(next)
                  setLastSyncedAt(ts)
                })
                .catch((err) => {
                  setStatus('error')
                  setErrorMessage(syncErrorMessage(err))
                })
            }
            // localUnsynced면 아래 업로드 이펙트가 바뀐 store를 올린다.
          },
          (err) => {
            setStatus('error')
            setErrorMessage(syncErrorMessage(err))
          },
        )
      }
    }

    const scheduleReauthIfNeeded = () => {
      if (reauthTimerRef.current != null) return
      reauthTimerRef.current = window.setTimeout(() => {
        reauthTimerRef.current = null
        if (cancelled || uidRef.current) return
        // 링킹 진행 중이면 조금 더 기다린다.
        if (syncCredentialRef.current) {
          scheduleReauthIfNeeded()
          return
        }
        // GIS 세션만 있고 Firebase Auth가 없음 → 새 Google 토큰이 필요.
        setStatus('needs_reauth')
        setErrorMessage('클라우드 동기화를 위해 다시 로그인해 주세요.')
        signOut()
      }, FIREBASE_REAUTH_GRACE_MS)
    }

    // 이벤트 기반 처리: Firebase 인증 상태가 준비되는 즉시(신규 로그인 후
    // linkGoogleCredential 완료 시점이든, 저장된 세션 복원 시점이든) 동기화를
    // 시작한다. 기존의 일회성 waitForFirebaseUser는 로그인 네트워크 왕복이 느린
    // 모바일에서 첫 콜백(null)에 먼저 resolve 되어 동기화가 아예 실행되지 않는
    // 레이스가 있었다.
    const unsubAuth = watchFirebaseUser((fbUser) => {
      if (cancelled) return
      if (fbUser) {
        clearReauthTimer()
        void startForUser(fbUser).catch((err) => {
          if (!cancelled) {
            setStatus('error')
            setErrorMessage(syncErrorMessage(err))
          }
        })
      } else {
        initialSyncDoneRef.current = false
        uidRef.current = null
        unsubRemote?.()
        unsubRemote = null
        if (syncCredentialRef.current) {
          setStatus('syncing')
        } else {
          setStatus('idle')
          scheduleReauthIfNeeded()
        }
      }
    })

    return () => {
      cancelled = true
      clearReauthTimer()
      unsubAuth()
      unsubRemote?.()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- store excluded: initial sync only
  }, [user?.email, setStore, normalizeStore, signOut])

  // 로컬 변경 → 클라우드 업로드 (debounce)
  const pushNowRef = useRef<(() => void) | null>(null)
  useEffect(() => {
    // 클라우드와 맞춘 내용 그대로면(첫 로드·원격 적용) 올릴 것이 없다.
    const fingerprint = storeFingerprint(store)
    if (fingerprint === syncedFingerprintRef.current) {
      pushNowRef.current = null
      return
    }

    // 동기화 전이거나 업로드 실패 시에도 "미동기화 로컬 변경"으로 표시한다.
    // (재접속 시 오래된 클라우드가 로컬을 덮어쓰지 않도록)
    if (isCloudSyncConfigured()) {
      markLocalDirty()
    }

    const uid = uidRef.current
    if (!uid || !initialSyncDoneRef.current) return
    if (!isCloudSyncConfigured()) return

    setStatus('syncing')
    let done = false
    const push = () => {
      if (done) return
      done = true
      pushNowRef.current = null
      void pushCloudStore(uid, store)
        .then((ts) => {
          lastPushedUpdatedAtRef.current = ts
          syncedFingerprintRef.current = fingerprint
          setLastSyncedAt(ts)
          setStatus('synced')
          setErrorMessage(null)
        })
        .catch((err) => {
          setStatus('error')
          setErrorMessage(syncErrorMessage(err))
        })
    }
    pushNowRef.current = push
    const timer = window.setTimeout(push, 1500)

    return () => {
      window.clearTimeout(timer)
      if (pushNowRef.current === push) pushNowRef.current = null
    }
  }, [store])

  // 탭을 닫거나 다른 앱으로 넘어가면 기다리던 업로드를 바로 보낸다.
  useEffect(() => {
    const flush = () => pushNowRef.current?.()
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') flush()
    }
    window.addEventListener('pagehide', flush)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      window.removeEventListener('pagehide', flush)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [])

  return {
    status,
    lastSyncedAt,
    errorMessage,
    enabled: isCloudSyncConfigured(),
  }
}
