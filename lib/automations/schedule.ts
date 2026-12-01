import { utcToZonedDateTime, zonedDateTimeToUtc } from "@/lib/utils/timezone";

import type { AutomationTrigger } from "./definition";

/**
 * Time-based trigger: "daily at 09:00" or "weekly on Monday and Thursday at 09:00", in the
 * workspace timezone. Pure: the clock is passed in.
 */

export type ScheduleTrigger = Extract<AutomationTrigger, { type: "schedule" }>;

export type DueSlot = {
  /** Unique per local day and time, so a slot runs a workflow once however often the job runs. */
  dedupeKey: string;
  /** The UTC instant of the slot. */
  slotAt: Date;
};

const DAY_MS = 86_400_000;

function previousDate(date: string): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) - DAY_MS).toISOString().slice(0, 10);
}

function weekdayOf(date: string): number {
  return new Date(`${date}T00:00:00Z`).getUTCDay();
}

/**
 * The slot that is due now, or null. A slot is due from its time until `graceMinutes` later;
 * an older slot is not replayed (the job was down, or the workflow was not active then).
 * A local time that does not exist on a day (clocks go forward) has no slot that day.
 */
export function findDueSlot(trigger: ScheduleTrigger, timeZone: string, now: Date, graceMinutes: number): DueSlot | null {
  let today: string;
  try {
    today = utcToZonedDateTime(now, timeZone).date;
  } catch {
    return null;
  }

  // Yesterday's slot can still be inside the grace period just after midnight.
  for (const date of [today, previousDate(today)]) {
    if (trigger.frequency === "weekly" && !(trigger.weekdays ?? []).includes(weekdayOf(date))) continue;
    let slotAt: Date;
    try {
      slotAt = zonedDateTimeToUtc(date, trigger.time, timeZone).instant;
    } catch {
      continue;
    }
    const age = now.getTime() - slotAt.getTime();
    if (age >= 0 && age <= graceMinutes * 60_000) {
      return { dedupeKey: `schedule:${date}T${trigger.time}`, slotAt };
    }
  }
  return null;
}
