export const DEFAULT_TIMEZONE = 'Europe/Rome'

export interface TodayParts {
  year: number
  month: number
  day: number
  isoDate: string
}

export interface MonthDateRange {
  anno: number
  mese: number
  from: string
  to: string
}

export function resolveAppTimezone (explicit?: string): string {
  const candidate = explicit ?? process.env.APP_TIMEZONE
  if (candidate && candidate.trim().length > 0) {
    return candidate.trim()
  }
  return DEFAULT_TIMEZONE
}

export function getTodayParts (nowMs: number, timeZone?: string): TodayParts {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: resolveAppTimezone(timeZone),
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  })

  const parts = formatter.formatToParts(new Date(nowMs))
  const yearStr = parts.find((p) => p.type === 'year')?.value
  const monthStr = parts.find((p) => p.type === 'month')?.value
  const dayStr = parts.find((p) => p.type === 'day')?.value

  if (!yearStr || !monthStr || !dayStr) {
    throw new Error('Impossibile determinare la data corrente')
  }

  return {
    year: Number(yearStr),
    month: Number(monthStr),
    day: Number(dayStr),
    isoDate: `${yearStr}-${monthStr}-${dayStr}`
  }
}

export function isValidIsoDate (value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false
  }

  const [yearStr, monthStr, dayStr] = value.split('-')
  const year = Number(yearStr)
  const month = Number(monthStr)
  const day = Number(dayStr)

  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return false
  }

  const date = new Date(Date.UTC(year, month - 1, day))
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  )
}

export function getMonthDateRange (year: number, month: number): MonthDateRange {
  if (!Number.isInteger(year) || year < 1 || year > 9999) {
    throw new Error(`Anno non valido: ${year}`)
  }
  if (!Number.isInteger(month) || month < 1 || month > 12) {
    throw new Error(`Mese non valido: ${month}`)
  }

  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate()
  const yearStr = String(year).padStart(4, '0')
  const monthStr = String(month).padStart(2, '0')
  const dayStr = String(lastDay).padStart(2, '0')

  return {
    anno: year,
    mese: month,
    from: `${yearStr}-${monthStr}-01`,
    to: `${yearStr}-${monthStr}-${dayStr}`
  }
}

export function isFutureMonth (
  year: number,
  month: number,
  today: Pick<TodayParts, 'year' | 'month'>
): boolean {
  return year > today.year || (year === today.year && month > today.month)
}
