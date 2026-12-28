import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { FleetClient, RECONNECT_AFTER_MS, STALE_AFTER_MS } from '@/lib/fleet-client'

describe('FleetClient.staleSeconds', () => {
  const client = new FleetClient([])
  client.lastFrameAt = 1_000_000

  it('기준 시간 전에는 최신으로 본다', () => {
    expect(client.staleSeconds(1_000_000 + STALE_AFTER_MS - 1)).toBeNull()
  })

  it('기준 시간부터 몇 초 전 데이터인지 알려준다', () => {
    expect(client.staleSeconds(1_000_000 + STALE_AFTER_MS)).toBe(3)
    expect(client.staleSeconds(1_000_000 + 12_900)).toBe(12)
  })
})

describe('FleetClient 무응답 재연결', () => {
  class FakeEventSource extends EventTarget {
    static CLOSED = 2
    static all: FakeEventSource[] = []
    readyState = 1
    onopen: (() => void) | null = null
    onmessage: ((e: { data: string }) => void) | null = null
    onerror: (() => void) | null = null
    constructor() {
      super()
      FakeEventSource.all.push(this)
    }
    close() {
      this.readyState = 2
    }
  }
  const sources = FakeEventSource.all
  let client: FleetClient

  beforeEach(() => {
    vi.useFakeTimers()
    vi.stubGlobal('EventSource', FakeEventSource)
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    sources.length = 0
    client = new FleetClient([])
    client.feedMode = 'main'
    client.connect()
  })

  afterEach(() => {
    client.disconnect()
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('열린 채 조용하면 옛 연결을 닫고 새로 맺는다', () => {
    sources[0].onopen?.()
    vi.advanceTimersByTime(RECONNECT_AFTER_MS - 1)
    expect(sources).toHaveLength(1)

    vi.advanceTimersByTime(1)
    expect(sources).toHaveLength(2)
    expect(sources[0].readyState).toBe(2)

    // 새 연결도 같은 시간을 기다려 준다. 안 그러면 매초 다시 연결한다.
    vi.advanceTimersByTime(RECONNECT_AFTER_MS - 1)
    expect(sources).toHaveLength(2)
    vi.advanceTimersByTime(1)
    expect(sources).toHaveLength(3)
  })

  it('EventSource 가 재시도를 포기해도 다시 연결한다', () => {
    sources[0].readyState = 2
    sources[0].onerror?.()
    expect(client.state).toBe('closed')

    vi.advanceTimersByTime(RECONNECT_AFTER_MS)
    expect(sources).toHaveLength(2)
  })

  it('프레임이 오는 동안은 다시 연결하지 않는다', () => {
    for (let seq = 1; seq <= 10; seq++) {
      vi.advanceTimersByTime(RECONNECT_AFTER_MS / 2)
      sources[0].onmessage?.({ data: JSON.stringify({ seq, t: Date.now(), updates: [] }) })
    }
    expect(client.lastSeq).toBe(10)
    expect(sources).toHaveLength(1)
  })

  it('disconnect 뒤에는 되살아나지 않는다', () => {
    client.disconnect()
    vi.advanceTimersByTime(RECONNECT_AFTER_MS * 3)
    expect(sources).toHaveLength(1)
  })
})
