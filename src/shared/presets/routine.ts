import type { RoleRoutineSlot } from './schema.js'

const WEEKDAY_INDEX: Record<string, number> = {
    Sun: 0,
    Mon: 1,
    Tue: 2,
    Wed: 3,
    Thu: 4,
    Fri: 5,
    Sat: 6
}

function toMinutes(clock: string): number {
    const [hours, minutes] = clock.split(':').map(Number)
    return hours * 60 + minutes
}

function isWeekend(weekday: number): boolean {
    return weekday === 0 || weekday === 6
}

function matchesDay(days: RoleRoutineSlot['days'], weekday: number): boolean {
    if (days === 'daily') return true
    return days === 'weekend' ? isWeekend(weekday) : !isWeekend(weekday)
}

function localClock(now: number, timeZone: string) {
    const parts = new Intl.DateTimeFormat('en-US', {
        timeZone,
        weekday: 'short',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false
    }).formatToParts(new Date(now))
    const lookup = new Map(parts.map((part) => [part.type, part.value]))
    return {
        weekday: WEEKDAY_INDEX[lookup.get('weekday') ?? 'Sun'],
        minutes:
            (Number(lookup.get('hour')) % 24) * 60 +
            Number(lookup.get('minute'))
    }
}

/**
 * Returns the state of the first slot covering the local time. A slot whose
 * end is earlier than its start runs past midnight; its `days` refers to the
 * day on which the slot starts.
 */
export function resolveRoutineState(
    routine: readonly RoleRoutineSlot[] | undefined,
    timeZone: string,
    now = Date.now()
): string | null {
    if (!routine?.length) return null
    const { weekday, minutes } = localClock(now, timeZone)
    const previousWeekday = (weekday + 6) % 7

    for (const slot of routine) {
        const start = toMinutes(slot.start)
        const end = toMinutes(slot.end)
        if (start < end) {
            if (minutes >= start && minutes < end && matchesDay(slot.days, weekday)) {
                return slot.state
            }
            continue
        }
        if (minutes >= start && matchesDay(slot.days, weekday)) return slot.state
        if (minutes < end && matchesDay(slot.days, previousWeekday)) return slot.state
    }
    return null
}
