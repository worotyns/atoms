export interface ScheduledJob {
  stop(): void;
  /** Run immediately, outside the schedule. */
  runNow(): Promise<void>;
}

export interface ScheduleOptions {
  /** Run once immediately when the job is created. */
  immediate?: boolean;
  /** Background errors are logged/ignored if omitted, never thrown globally. */
  onError?: (error: unknown) => void;
}

export interface CronFields {
  minute: Set<number>;
  hour: Set<number>;
  dayOfMonth: Set<number>;
  month: Set<number>;
  dayOfWeek: Set<number>;
  dayOfMonthWildcard: boolean;
  dayOfWeekWildcard: boolean;
}

function parseField(
  value: string,
  min: number,
  max: number,
  field: string,
): Set<number> {
  const result = new Set<number>();

  for (const part of value.split(',')) {
    const [range, stepText] = part.split('/');
    const step = stepText === undefined ? 1 : Number(stepText);

    if (!Number.isInteger(step) || step <= 0) {
      throw new Error(`Invalid cron step in ${field}: "${part}"`);
    }

    let start: number;
    let end: number;

    if (range === '*') {
      start = min;
      end = max;
    } else if (range.includes('-')) {
      const [from, to] = range.split('-').map(Number);
      start = from;
      end = to;
    } else {
      start = Number(range);
      end = start;
    }

    if (
      !Number.isInteger(start) || !Number.isInteger(end) ||
      start < min || end > max || start > end
    ) {
      throw new Error(
        `Invalid cron range in ${field}: "${part}" (expected ${min}-${max})`,
      );
    }

    for (let current = start; current <= end; current += step) {
      result.add(current);
    }
  }

  return result;
}

/**
 * Parses a standard five-field cron expression:
 *
 *   minute hour day-of-month month day-of-week
 *
 * Supports `*`, `a`, `a-b`, `a-b/n`, `* /n` and comma lists. Day-of-week uses
 * 0 = Sunday. Times are interpreted in UTC by the scheduler.
 */
export function parseCron(expression: string): CronFields {
  const parts = expression.trim().split(/\s+/);

  if (parts.length !== 5) {
    throw new Error(
      `Expected 5 cron fields, got ${parts.length}: "${expression}"`,
    );
  }

  const [minute, hour, dayOfMonth, month, dayOfWeek] = parts;

  return {
    minute: parseField(minute, 0, 59, 'minute'),
    hour: parseField(hour, 0, 23, 'hour'),
    dayOfMonth: parseField(dayOfMonth, 1, 31, 'day-of-month'),
    month: parseField(month, 1, 12, 'month'),
    dayOfWeek: parseField(dayOfWeek, 0, 6, 'day-of-week'),
    dayOfMonthWildcard: dayOfMonth === '*',
    dayOfWeekWildcard: dayOfWeek === '*',
  };
}

export function matchesCron(
  fields: CronFields,
  date: Date,
): boolean {
  if (!fields.minute.has(date.getUTCMinutes())) return false;
  if (!fields.hour.has(date.getUTCHours())) return false;
  if (!fields.month.has(date.getUTCMonth() + 1)) return false;

  const dayOfMonth = fields.dayOfMonth.has(date.getUTCDate());
  const dayOfWeek = fields.dayOfWeek.has(date.getUTCDay());

  if (fields.dayOfMonthWildcard && fields.dayOfWeekWildcard) return true;
  if (fields.dayOfMonthWildcard) return dayOfWeek;
  if (fields.dayOfWeekWildcard) return dayOfMonth;

  // Standard cron: when both are restricted, either one may match.
  return dayOfMonth || dayOfWeek;
}

export function nextCronDate(
  fields: CronFields,
  from: Date = new Date(),
): Date {
  const candidate = new Date(from.getTime());
  candidate.setUTCSeconds(0, 0);
  candidate.setUTCMinutes(candidate.getUTCMinutes() + 1);

  // Four years is enough to find Feb 29 and other rare combinations.
  const limit = 366 * 4 * 24 * 60;

  for (let index = 0; index < limit; index++) {
    if (matchesCron(fields, candidate)) return candidate;
    candidate.setUTCMinutes(candidate.getUTCMinutes() + 1);
  }

  throw new Error('Cron expression never matches in the next four years');
}

function report(
  error: unknown,
  onError?: (error: unknown) => void,
): void {
  if (onError) {
    onError(error);
    return;
  }

  console.error('Scheduled job failed', error);
}

export function every(
  intervalMs: number,
  handler: () => void | Promise<void>,
  options: ScheduleOptions = {},
): ScheduledJob {
  if (!Number.isFinite(intervalMs) || intervalMs <= 0) {
    throw new Error('every() needs a positive interval in milliseconds');
  }

  let stopped = false;
  let running = false;

  const run = async () => {
    if (stopped || running) return;
    running = true;

    try {
      await handler();
    } catch (error) {
      report(error, options.onError);
    } finally {
      running = false;
    }
  };

  const timer = setInterval(() => {
    void run();
  }, intervalMs);

  if (options.immediate) void run();

  return {
    stop() {
      stopped = true;
      clearInterval(timer);
    },
    runNow: run,
  };
}

export function cron(
  expression: string,
  handler: () => void | Promise<void>,
  options: ScheduleOptions = {},
): ScheduledJob {
  const fields = parseCron(expression);
  let stopped = false;
  let running = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const run = async () => {
    if (stopped || running) return;
    running = true;

    try {
      await handler();
    } catch (error) {
      report(error, options.onError);
    } finally {
      running = false;
    }
  };

  const scheduleNext = () => {
    if (stopped) return;

    const next = nextCronDate(fields);
    const delay = Math.max(0, next.getTime() - Date.now());

    timer = setTimeout(() => {
      void run().finally(scheduleNext);
    }, delay);
  };

  scheduleNext();
  if (options.immediate) void run();

  return {
    stop() {
      stopped = true;
      if (timer !== undefined) clearTimeout(timer);
    },
    runNow: run,
  };
}

export function dailyAt(
  hour: number,
  minute: number,
  handler: () => void | Promise<void>,
  options: ScheduleOptions = {},
): ScheduledJob {
  if (
    !Number.isInteger(hour) || hour < 0 || hour > 23 ||
    !Number.isInteger(minute) || minute < 0 || minute > 59
  ) {
    throw new Error('dailyAt() expects hour 0-23 and minute 0-59');
  }

  return cron(`${minute} ${hour} * * *`, handler, options);
}
