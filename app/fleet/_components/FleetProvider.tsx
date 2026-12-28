'use client'

import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'

import { FleetClient } from '@/lib/fleet-client'
import type { FleetMeta, Robot } from '@/lib/types'
import { useFleetUi } from '@/store/fleet-store'

const FleetContext = createContext<FleetClient | null>(null)

export function FleetProvider({
  initialRobots,
  meta,
  children,
}: {
  initialRobots: Robot[]
  meta: FleetMeta
  children: ReactNode
}) {
  // useMemo 로 인스턴스를 한 번만 만든다. useState 초기화 함수를 써도 되지만,
  // 이 값은 렌더 결과에 직접 관여하지 않으므로 memo 로 충분하다.
  const client = useMemo(() => new FleetClient(initialRobots, meta), [initialRobots, meta])

  // 수신 경로(메인/워커/이진)는 사람이 토글하는 저빈도 상태라 Zustand 에 둔다.
  const feedMode = useFleetUi((s) => s.feedMode)

  useEffect(() => {
    // 장애 주입 훅. e2e 가 `?frames=N` 을 심어 스트림을 N 프레임 뒤 끊게 만든다.
    // 재연결은 손으로 구현한 경로라(lib/binary-feed.ts) 실제로 끊어 보지 않으면
    // 조용히 멈추는 걸 못 잡는다. URL 검색 파라미터로만 켜지므로 평소엔 빈 문자열이다.
    const injected = new URLSearchParams(window.location.search).get('frames')
    client.streamQuery = injected ? `?frames=${Number(injected) || ''}` : ''

    // 첫 연결 전에 모드를 정해 둔다. connect 안에서 분기하므로 순서가 중요하다.
    client.feedMode = feedMode
    client.connect()
    return () => client.disconnect()
    // feedMode 를 의존성에 넣지 않는다 — 넣으면 모드 변경 시 연결을 끊고 다시
    // 맺는 게 아니라 effect 전체가 재실행되며 클라이언트 수명주기가 흔들린다.
    // 모드 변경은 아래 별도 effect 가 setFeedMode 로 처리한다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client])

  useEffect(() => {
    client.setFeedMode(feedMode)
  }, [client, feedMode])

  return <FleetContext.Provider value={client}>{children}</FleetContext.Provider>
}

export function useFleet(): FleetClient {
  const client = useContext(FleetContext)
  if (!client) throw new Error('useFleet 은 FleetProvider 안에서만 사용할 수 있습니다')
  return client
}

/** 데이터가 낡았으면 몇 초 전 것인지, 최신이면 null. */
export function useStaleSeconds(): number | null {
  const fleet = useFleet()
  const [stale, setStale] = useState<number | null>(null)

  useEffect(() => {
    // 프레임이 안 오는 걸 알아내는 일이라 onFrame 이 아니라 타이머로 본다.
    // 최신인 동안은 계속 null 이라 리렌더가 없다.
    const timer = setInterval(() => setStale(fleet.staleSeconds()), 500)
    return () => clearInterval(timer)
  }, [fleet])

  return stale
}
