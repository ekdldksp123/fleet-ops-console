import { beforeEach, describe, expect, it } from 'vitest'

import { applyDelta, collectAlerts, filterRobots, summarize, summarizeByZone } from '@/lib/delta'
import type { DeltaFrame, Robot } from '@/lib/types'

function robot(overrides: Partial<Robot> = {}): Robot {
  return {
    id: 'RB-00001',
    name: 'AMR 0001',
    zone: 'A동 적재',
    lon: 126.9,
    lat: 37.24,
    statusCode: 1,
    battery: 80,
    ...overrides,
  }
}

function frame(updates: DeltaFrame['updates'], seq = 1): DeltaFrame {
  return { t: 1_000, seq, updates }
}

describe('applyDelta', () => {
  let robots: Map<string, Robot>

  beforeEach(() => {
    robots = new Map([
      ['RB-00001', robot()],
      ['RB-00002', robot({ id: 'RB-00002', lon: 126.91, statusCode: 0, battery: 40 })],
    ])
  })

  it('좌표와 상태를 병합하고 바뀐 id 만 보고한다', () => {
    const result = applyDelta(robots, frame([['RB-00001', 126.95, 37.25, 2, 79.5]]), 0)

    expect(result.changed).toEqual(['RB-00001'])
    expect(result.dropped).toBe(false)
    const merged = robots.get('RB-00001')!
    expect(merged.lon).toBe(126.95)
    expect(merged.lat).toBe(37.25)
    expect(merged.statusCode).toBe(2)
    expect(merged.battery).toBe(79.5)
  })

  it('값이 실제로 같으면 changed 에 넣지 않는다 (불필요한 리렌더 방지)', () => {
    const result = applyDelta(robots, frame([['RB-00001', 126.9, 37.24, 1, 80]]), 0)
    expect(result.changed).toEqual([])
  })

  it('seq 가 역전되거나 중복이면 프레임 전체를 버린다', () => {
    const stale = applyDelta(robots, frame([['RB-00001', 999, 999, 3, 0]], 5), 10)
    expect(stale.dropped).toBe(true)
    expect(robots.get('RB-00001')!.lon).toBe(126.9) // 오염되지 않음

    const duplicate = applyDelta(robots, frame([['RB-00001', 999, 999, 3, 0]], 10), 10)
    expect(duplicate.dropped).toBe(true)
  })

  it('키프레임은 seq 가 되돌아가도 적용된다 (서버 재시작)', () => {
    // 재시작한 서버는 seq 를 0부터 다시 센다. 일반 델타처럼 버리면 새 서버의 프레임을
    // 영영 못 받는다 — 화면이 에러 없이 얼어붙는다.
    const keyframe = { ...frame([['RB-00001', 126.95, 37.25, 2, 70]], 3), full: true }
    const result = applyDelta(robots, keyframe, 5_000)

    expect(result.dropped).toBe(false)
    expect(robots.get('RB-00001')!.statusCode).toBe(2)
  })

  it('델타를 놓쳐도 키프레임 하나로 상태가 맞춰진다', () => {
    // 델타는 바뀐 로봇만 담는다. RB-00002 의 정지 델타(seq 2)를 놓치면 그 뒤 델타에는
    // RB-00002 가 다시 오지 않아 화면에 '이동중' 으로 남는다.
    robots.get('RB-00002')!.statusCode = 1
    applyDelta(robots, frame([['RB-00001', 126.95, 37.25, 1, 79]], 1), 0)
    // seq 2 = [['RB-00002', 126.91, 37.24, 0, 40]] — 백프레셔로 버려짐
    applyDelta(robots, frame([['RB-00001', 126.96, 37.25, 1, 78]], 3), 1)
    expect(robots.get('RB-00002')!.statusCode).toBe(1) // 놓친 채로 남는다

    // 서버는 버린 뒤 첫 기회에 키프레임을 보낸다. seq 는 마지막 델타와 같다.
    const keyframe: DeltaFrame = {
      t: 1_000,
      seq: 3,
      full: true,
      updates: [
        ['RB-00001', 126.96, 37.25, 1, 78],
        ['RB-00002', 126.91, 37.24, 0, 40],
      ],
    }
    const result = applyDelta(robots, keyframe, 3)

    expect(result.changed).toEqual(['RB-00002'])
    expect(robots.get('RB-00002')!.statusCode).toBe(0)
  })

  it('스냅샷에 없는 id 는 조용히 삼키지 않고 드러낸다', () => {
    const result = applyDelta(robots, frame([['RB-99999', 126.9, 37.2, 1, 50]]), 0)
    expect(result.unknown).toEqual(['RB-99999'])
    expect(result.changed).toEqual([])
    expect(robots.size).toBe(2)
  })

  it('객체 아이덴티티를 유지한다 (제자리 병합)', () => {
    const before = robots.get('RB-00001')
    applyDelta(robots, frame([['RB-00001', 126.95, 37.25, 1, 70]]), 0)
    expect(robots.get('RB-00001')).toBe(before)
  })

  it('한 프레임에 여러 대가 와도 전부 처리한다', () => {
    const result = applyDelta(
      robots,
      frame([
        ['RB-00001', 126.95, 37.25, 1, 70],
        ['RB-00002', 126.96, 37.26, 3, 39],
      ]),
      0,
    )
    expect(result.changed).toHaveLength(2)
    expect(robots.get('RB-00002')!.statusCode).toBe(3)
  })
})

describe('summarize', () => {
  it('상태별 집계와 평균 배터리를 낸다', () => {
    const summary = summarize([
      robot({ id: 'a', statusCode: 1, battery: 100 }),
      robot({ id: 'b', statusCode: 1, battery: 50 }),
      robot({ id: 'c', statusCode: 3, battery: 10 }),
    ])
    expect(summary.total).toBe(3)
    expect(summary.byStatus[1]).toBe(2)
    expect(summary.byStatus[3]).toBe(1)
    expect(summary.byStatus[0]).toBe(0)
    expect(summary.avgBattery).toBeCloseTo(53.333, 3)
    expect(summary.lowBattery).toBe(1)
  })

  it('빈 플릿에서 0으로 나누지 않는다', () => {
    const summary = summarize([])
    expect(summary.total).toBe(0)
    expect(summary.avgBattery).toBe(0)
  })
})

describe('filterRobots', () => {
  const fleet = [
    robot({ id: 'RB-00001', name: 'AMR 0001', zone: 'A동 적재', statusCode: 1 }),
    robot({ id: 'RB-00002', name: 'AMR 0002', zone: 'C동 도장', statusCode: 3 }),
    robot({ id: 'RB-00003', name: 'AMR 0003', zone: 'A동 적재', statusCode: 0 }),
  ]

  it('필터가 없으면 원본 배열을 그대로 돌려준다 (불필요한 복사 회피)', () => {
    expect(filterRobots(fleet, { statusFilter: 'all', query: '  ' })).toBe(fleet)
  })

  it('상태로 거른다', () => {
    const result = filterRobots(fleet, { statusFilter: 3, query: '' })
    expect(result.map((r) => r.id)).toEqual(['RB-00002'])
  })

  it('구역명 부분 일치로 거른다', () => {
    const result = filterRobots(fleet, { statusFilter: 'all', query: 'A동' })
    expect(result).toHaveLength(2)
  })

  it('대소문자를 무시한다', () => {
    expect(filterRobots(fleet, { statusFilter: 'all', query: 'amr 0002' })).toHaveLength(1)
  })

  it('상태와 검색어를 함께 적용한다 (AND)', () => {
    const result = filterRobots(fleet, { statusFilter: 0, query: 'A동' })
    expect(result.map((r) => r.id)).toEqual(['RB-00003'])
  })
})

describe('구역별 집계', () => {
  const zones = ['A동 적재', 'B동 조립', 'C동 도장']

  it('구역별로 상태·저전력을 센다', () => {
    const robots = [
      robot({ id: 'a1', zone: 'A동 적재', statusCode: 1, battery: 80 }),
      robot({ id: 'a2', zone: 'A동 적재', statusCode: 3, battery: 10 }),
      robot({ id: 'b1', zone: 'B동 조립', statusCode: 1, battery: 50 }),
    ]
    const [a, b, c] = summarizeByZone(robots, zones)

    expect(a).toEqual({
      zone: 'A동 적재',
      total: 2,
      byStatus: { 0: 0, 1: 1, 2: 0, 3: 1 },
      lowBattery: 1,
    })
    expect(b.total).toBe(1)
    expect(c.total).toBe(0)
  })

  it('0대인 구역도 행을 유지한다', () => {
    // 행이 사라지면 실시간 갱신에서 표 높이가 흔들리고 눈으로 추적이 안 된다.
    const result = summarizeByZone([], zones)
    expect(result).toHaveLength(3)
    expect(result.map((r) => r.zone)).toEqual(zones)
    expect(result.every((r) => r.total === 0)).toBe(true)
  })

  it('출력 순서가 입력 zones 순서로 고정된다', () => {
    // 대수 순 정렬이면 값이 흔들릴 때마다 행이 위아래로 튄다.
    const robots = [
      robot({ id: 'c1', zone: 'C동 도장' }),
      robot({ id: 'c2', zone: 'C동 도장' }),
      robot({ id: 'c3', zone: 'C동 도장' }),
      robot({ id: 'a1', zone: 'A동 적재' }),
    ]
    expect(summarizeByZone(robots, zones).map((r) => r.zone)).toEqual(zones)
  })

  it('목록에 없는 구역은 버리지 않고 뒤에 붙인다', () => {
    // 조용히 버리면 합계가 안 맞는데 단서가 없다.
    const robots = [robot({ id: 'x1', zone: '알 수 없는 구역' })]
    const result = summarizeByZone(robots, zones)

    expect(result).toHaveLength(4)
    expect(result[3]).toMatchObject({ zone: '알 수 없는 구역', total: 1 })
    // 합계가 보존된다
    expect(result.reduce((n, r) => n + r.total, 0)).toBe(robots.length)
  })

  it('전체 합계가 summarize 와 일치한다', () => {
    const robots = [
      robot({ id: 'a1', zone: 'A동 적재', statusCode: 0 }),
      robot({ id: 'b1', zone: 'B동 조립', statusCode: 2 }),
      robot({ id: 'z1', zone: '외곽 통로', statusCode: 3 }),
    ]
    const whole = summarize(robots)
    const byZone = summarizeByZone(robots, zones)

    expect(byZone.reduce((n, r) => n + r.total, 0)).toBe(whole.total)
    for (const code of [0, 1, 2, 3] as const) {
      expect(byZone.reduce((n, r) => n + r.byStatus[code], 0)).toBe(whole.byStatus[code])
    }
  })
})

describe('경보 수집', () => {
  it('오류와 저전력을 각각 센다', () => {
    const { alerts, totalErrors, totalLowBattery } = collectAlerts([
      robot({ id: 'a', statusCode: 3, battery: 90 }),
      robot({ id: 'b', statusCode: 1, battery: 5 }),
      robot({ id: 'c', statusCode: 1, battery: 80 }),
    ])
    expect(totalErrors).toBe(1)
    expect(totalLowBattery).toBe(1)
    expect(alerts).toHaveLength(2)
  })

  it('오류 로봇은 배터리가 낮아도 오류 한 줄만 차지한다', () => {
    // 두 줄이 되면 경보 개수와 로봇 대수가 안 맞아 헷갈린다.
    const { alerts, totalErrors, totalLowBattery } = collectAlerts([
      robot({ id: 'a', statusCode: 3, battery: 3 }),
    ])
    expect(alerts).toHaveLength(1)
    expect(alerts[0].kind).toBe('error')
    expect(totalErrors).toBe(1)
    expect(totalLowBattery).toBe(0)
  })

  it('오류가 저전력보다 먼저, 같은 종류면 배터리 낮은 순', () => {
    const { alerts } = collectAlerts([
      robot({ id: 'low1', statusCode: 1, battery: 15 }),
      robot({ id: 'err1', statusCode: 3, battery: 90 }),
      robot({ id: 'low2', statusCode: 1, battery: 4 }),
      robot({ id: 'err2', statusCode: 3, battery: 10 }),
    ])
    expect(alerts.map((a) => a.robotId)).toEqual(['err2', 'err1', 'low2', 'low1'])
  })

  it('배터리까지 같으면 id 순으로 안정 정렬한다', () => {
    // 실시간 갱신에서 순서가 흔들리면 목록을 눈으로 못 읽는다.
    const { alerts } = collectAlerts([
      robot({ id: 'RB-9', statusCode: 3, battery: 50 }),
      robot({ id: 'RB-1', statusCode: 3, battery: 50 }),
      robot({ id: 'RB-5', statusCode: 3, battery: 50 }),
    ])
    expect(alerts.map((a) => a.robotId)).toEqual(['RB-1', 'RB-5', 'RB-9'])
  })

  it('limit 으로 목록을 자르지만 total 은 전체를 센다', () => {
    // 잘린 개수를 호출자가 알 수 있어야 조용히 감추는 게 아니다.
    const many = Array.from({ length: 100 }, (_, i) =>
      robot({ id: `RB-${i}`, statusCode: 3, battery: 50 }),
    )
    const { alerts, totalErrors } = collectAlerts(many, 10)
    expect(alerts).toHaveLength(10)
    expect(totalErrors).toBe(100)
  })

  it('경보가 없으면 빈 목록', () => {
    const { alerts, totalErrors, totalLowBattery } = collectAlerts([
      robot({ id: 'a', statusCode: 1, battery: 80 }),
    ])
    expect(alerts).toEqual([])
    expect(totalErrors).toBe(0)
    expect(totalLowBattery).toBe(0)
  })
})
