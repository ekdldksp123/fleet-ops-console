import { describe, expect, it } from 'vitest'

import { FleetClient, STALE_AFTER_MS } from '@/lib/fleet-client'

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
