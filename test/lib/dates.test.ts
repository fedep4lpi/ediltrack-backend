import { test } from 'node:test'
import * as assert from 'node:assert/strict'
import {
  DEFAULT_TIMEZONE,
  getMonthDateRange,
  getTodayParts,
  isFutureMonth,
  isValidIsoDate,
  resolveAppTimezone
} from '../../src/lib/dates.ts'

test('resolveAppTimezone uses explicit value, APP_TIMEZONE env, or DEFAULT_TIMEZONE', () => {
  const prev = process.env.APP_TIMEZONE
  try {
    delete process.env.APP_TIMEZONE
    assert.equal(resolveAppTimezone(), DEFAULT_TIMEZONE)
    assert.equal(resolveAppTimezone('UTC'), 'UTC')

    process.env.APP_TIMEZONE = 'America/New_York'
    assert.equal(resolveAppTimezone(), 'America/New_York')
    assert.equal(resolveAppTimezone('Europe/London'), 'Europe/London')

    process.env.APP_TIMEZONE = '   '
    assert.equal(resolveAppTimezone(), DEFAULT_TIMEZONE)
  } finally {
    if (prev === undefined) {
      delete process.env.APP_TIMEZONE
    } else {
      process.env.APP_TIMEZONE = prev
    }
  }
})

test('getTodayParts respects Europe/Rome timezone across UTC midnight in winter (CET) and summer (CEST)', () => {
  // Winter (CET = UTC+1): 2026-01-31T23:30:00Z -> 2026-02-01 in Rome
  const winterUtc = Date.UTC(2026, 0, 31, 23, 30, 0)
  assert.deepEqual(getTodayParts(winterUtc, 'UTC'), {
    year: 2026,
    month: 1,
    day: 31,
    isoDate: '2026-01-31'
  })
  assert.deepEqual(getTodayParts(winterUtc, 'Europe/Rome'), {
    year: 2026,
    month: 2,
    day: 1,
    isoDate: '2026-02-01'
  })

  // Summer (CEST = UTC+2): 2026-07-31T22:15:00Z -> 2026-08-01 in Rome
  const summerUtc = Date.UTC(2026, 6, 31, 22, 15, 0)
  assert.deepEqual(getTodayParts(summerUtc, 'UTC'), {
    year: 2026,
    month: 7,
    day: 31,
    isoDate: '2026-07-31'
  })
  assert.deepEqual(getTodayParts(summerUtc, 'Europe/Rome'), {
    year: 2026,
    month: 8,
    day: 1,
    isoDate: '2026-08-01'
  })
})

test('isValidIsoDate validates Gregorian calendar dates and rejects invalid formats', () => {
  assert.equal(isValidIsoDate('2026-12-10'), true)
  assert.equal(isValidIsoDate('2024-02-29'), true)
  assert.equal(isValidIsoDate('2000-02-29'), true)

  assert.equal(isValidIsoDate('2026-02-29'), false)
  assert.equal(isValidIsoDate('1900-02-29'), false)
  assert.equal(isValidIsoDate('2026-04-31'), false)
  assert.equal(isValidIsoDate('2026-13-01'), false)
  assert.equal(isValidIsoDate('2026-00-10'), false)
  assert.equal(isValidIsoDate('2026-01-00'), false)
  assert.equal(isValidIsoDate('2026-1-5'), false)
  assert.equal(isValidIsoDate('10-12-2026'), false)
  assert.equal(isValidIsoDate('not-a-date'), false)
})

test('getMonthDateRange computes exact first and last day for leap, non-leap, 30-day, and 31-day months', () => {
  assert.deepEqual(getMonthDateRange(2024, 2), {
    anno: 2024,
    mese: 2,
    from: '2024-02-01',
    to: '2024-02-29'
  })
  assert.deepEqual(getMonthDateRange(2026, 2), {
    anno: 2026,
    mese: 2,
    from: '2026-02-01',
    to: '2026-02-28'
  })
  assert.deepEqual(getMonthDateRange(2026, 4), {
    anno: 2026,
    mese: 4,
    from: '2026-04-01',
    to: '2026-04-30'
  })
  assert.deepEqual(getMonthDateRange(2026, 1), {
    anno: 2026,
    mese: 1,
    from: '2026-01-01',
    to: '2026-01-31'
  })
  assert.deepEqual(getMonthDateRange(2026, 12), {
    anno: 2026,
    mese: 12,
    from: '2026-12-01',
    to: '2026-12-31'
  })
})

test('isFutureMonth compares target year and month against current year and month', () => {
  const today = { year: 2026, month: 4 }

  assert.equal(isFutureMonth(2026, 4, today), false)
  assert.equal(isFutureMonth(2026, 3, today), false)
  assert.equal(isFutureMonth(2025, 12, today), false)

  assert.equal(isFutureMonth(2026, 5, today), true)
  assert.equal(isFutureMonth(2027, 1, today), true)
})
