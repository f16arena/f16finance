import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { isTelegramChatMuted } from '../lib/core/telegram-mute'

describe('isTelegramChatMuted', () => {
  it('без списка никого не глушит', () => {
    assert.equal(isTelegramChatMuted('123', ''), false)
    assert.equal(isTelegramChatMuted('', ''), false)
    assert.equal(isTelegramChatMuted(null, '123'), false)
  })

  it('глушит чат из списка: число, строка, группа, кавычки', () => {
    assert.equal(isTelegramChatMuted(123, '123, -100456'), true)
    assert.equal(isTelegramChatMuted('-100456', '"123,-100456"'), true)
  })

  it('не глушит по части номера', () => {
    assert.equal(isTelegramChatMuted('12', '123'), false)
    assert.equal(isTelegramChatMuted('100456', '-100456'), false)
  })
})
