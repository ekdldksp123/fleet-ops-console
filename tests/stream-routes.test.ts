import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { DeltaFrame } from '@/lib/types'
import { readHeader } from '@/lib/wire-format'

/**
 * 스트림 라우트의 재동기화 — 실제 Route Handler 를 가짜 시뮬레이터로 돌린다.
 *
 * 델타는 바뀐 로봇만 담으므로, 서버가 버린 델타는 클라이언트 상태에 영구히 구멍을
 * 낸다. 라우트가 그 구멍을 키프레임으로 메우는지를 여기서 본다. 백프레셔는 진짜로
 * 일으킨다 — ReadableStream 기본 큐는 1칸이라, 읽지 않은 프레임이 하나 있으면 다음
 * 프레임에서 desiredSize 가 0이 된다.
 */

const sim = vi.hoisted(() => {
  const ids = ['RB-00000', 'RB-00001']
  const state = { seq: 0, subscriber: null as null | ((frame: DeltaFrame) => void) }
  return {
    state,
    meta: () => ({ size: 2, tickMs: 100, zones: [], initialDistribution: { 0: 0, 1: 2, 2: 0, 3: 0 } }),
    idIndex: () => new Map(ids.map((id, i) => [id, i])),
    keyframe: (): DeltaFrame => ({
      t: 1,
      seq: state.seq,
      full: true,
      updates: ids.map((id): DeltaFrame['updates'][number] => [id, 126.9, 37.2, 1, 50]),
    }),
    subscribe(fn: (frame: DeltaFrame) => void) {
      state.subscriber = fn
      return () => {
        state.subscriber = null
      }
    },
    /** tick 흉내: seq 를 올리고 RB-00000 한 대만 바뀐 델타를 낸다. */
    tick() {
      state.seq++
      state.subscriber?.({ t: 1, seq: state.seq, updates: [['RB-00000', 126.9, 37.2, 0, 50]] })
    },
  }
})

vi.mock('@/lib/simulator', () => ({ getSimulator: () => sim }))

const { GET: binaryGET } = await import('@/app/api/fleet/binary/route')
const { GET: sseGET } = await import('@/app/api/fleet/stream/route')

beforeEach(() => {
  sim.state.seq = 0
  sim.state.subscriber = null
})

describe('이진 스트림 라우트', () => {
  it('연결 직후 키프레임을 보내고, 백프레셔로 델타를 버린 뒤엔 키프레임으로 메운다', async () => {
    const res = await binaryGET(new Request('http://localhost/api/fleet/binary'))
    const reader = res.body!.getReader()

    // 아직 아무도 읽지 않아 큐에 연결 키프레임이 차 있다 → seq 1 델타는 버려진다.
    sim.tick()
    expect(readHeader((await reader.read()).value!)).toMatchObject({ full: true, seq: 0, count: 2 })

    // 버린 게 있으므로 seq 2 는 델타 대신 키프레임. seq 1 의 변경도 여기 들어 있다.
    sim.tick()
    expect(readHeader((await reader.read()).value!)).toMatchObject({ full: true, seq: 2, count: 2 })

    // 메운 뒤에는 다시 평범한 델타다. 키프레임을 계속 보내면 대역폭만 는다.
    sim.tick()
    expect(readHeader((await reader.read()).value!)).toMatchObject({ full: false, seq: 3, count: 1 })

    await reader.cancel()
    expect(sim.state.subscriber).toBeNull() // 끊으면 구독도 풀린다
  })
})

describe('SSE 스트림 라우트', () => {
  it('연결 직후 키프레임을 보낸다', async () => {
    sim.state.seq = 41 // 이미 돌고 있던 서버
    const res = await sseGET(new Request('http://localhost/api/fleet/stream'))
    const reader = res.body!.getReader()
    const decoder = new TextDecoder()

    // retry, meta, 키프레임 — 세 메시지가 start() 안에서 바로 큐에 들어간다.
    let text = ''
    for (let i = 0; i < 3; i++) text += decoder.decode((await reader.read()).value)
    const data = text
      .split('\n')
      .filter((line) => line.startsWith('data: {"t"'))
      .map((line) => JSON.parse(line.slice('data: '.length)) as DeltaFrame)

    expect(data).toHaveLength(1)
    expect(data[0]).toMatchObject({ full: true, seq: 41 })
    expect(data[0].updates).toHaveLength(2)
    expect(text).toContain('id: 41\n')

    await reader.cancel()
  })
})
