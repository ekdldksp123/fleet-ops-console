import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { PackedFrame } from '@/lib/frame-codec'
import type { WorkerRequest, WorkerResponse } from '@/lib/fleet.worker'
import { encodeFrame } from '@/lib/wire-format'

/**
 * "버퍼 할당" 계측. 워커가 새로 만든 버퍼를 세지 않아 풀이 비어도 0 으로 보이던 적이
 * 있다. 풀링이 동작하는지 확인하는 유일한 지표라, 지표 자체를 못 박는다.
 */
const ids = ['RB-00000', 'RB-00001']
const frame = (seq: number) => ({
  t: 1,
  seq,
  updates: [['RB-00000', 126.9, 37.24, 1, 50]] as [string, number, number, number, number][],
})

describe.each(['json', 'binary'] as const)('워커 버퍼 할당 계측 (%s)', (encoding) => {
  let send: (msg: WorkerRequest) => void
  let push: (seq: number) => Promise<PackedFrame>

  beforeEach(async () => {
    vi.resetModules()
    const frames: PackedFrame[] = []
    const scope = {
      onmessage: null as ((e: { data: WorkerRequest }) => void) | null,
      postMessage: (msg: WorkerResponse) => {
        if (msg.type === 'frame') frames.push(msg.packed)
      },
    }
    vi.stubGlobal('self', scope)

    let emit: (seq: number) => void = () => {}
    vi.stubGlobal(
      'EventSource',
      class {
        onmessage: ((e: { data: string }) => void) | null = null
        constructor() {
          emit = (seq) => this.onmessage?.({ data: JSON.stringify(frame(seq)) })
        }
        addEventListener() {}
        close() {}
      },
    )
    vi.stubGlobal('fetch', async () => {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          const index = new Map(ids.map((id, i) => [id, i]))
          emit = (seq) => controller.enqueue(encodeFrame(frame(seq), index))
        },
      })
      return new Response(body)
    })

    await import('@/lib/fleet.worker')
    send = (data) => scope.onmessage?.({ data })
    push = async (seq) => {
      emit(seq)
      await vi.waitFor(() => expect(frames).toHaveLength(seq))
      return frames[seq - 1]
    }
    send({ type: 'start', url: '/x', ids, encoding })
    await new Promise((r) => setTimeout(r))
  })

  afterEach(() => {
    send({ type: 'stop' })
    vi.unstubAllGlobals()
  })

  it('반납이 없으면 프레임마다 할당으로 센다', async () => {
    for (let seq = 1; seq <= 5; seq++) expect((await push(seq)).allocated).toBe(true)
  })

  it('반납하면 첫 프레임 뒤로는 할당하지 않는다', async () => {
    for (let seq = 1; seq <= 5; seq++) {
      const p = await push(seq)
      expect(p.allocated).toBe(seq === 1)
      send({
        type: 'recycle',
        idx: p.idx.buffer as ArrayBuffer,
        lonLat: p.lonLat.buffer as ArrayBuffer,
        status: p.status.buffer as ArrayBuffer,
        battery: p.battery.buffer as ArrayBuffer,
      })
    }
  })
})
