"use client";

import { useState } from "react";

import { Button } from "@/components/ui/button";
import { DateTimePicker, type DateTimeValue } from "@/components/ui/date-time-picker";
import { Dialog } from "@/components/ui/dialog";
import type { ActionResult } from "@/lib/utils/result";
import { formatUtcOffset, getUtcOffsetMinutes, utcToZonedDateTime } from "@/lib/utils/timezone";

import type { ScheduledDto } from "../types";

export type ScheduleDialogProps = {
  open: boolean;
  onClose: () => void;
  mode: "schedule" | "reschedule";
  /** The workspace time zone: the chosen time is meant in it and it is always shown. */
  timeZone: string;
  /** Value the picker starts with each time the dialog opens. */
  initial: DateTimeValue;
  /** Short name of the post, for the description. */
  postName?: string;
  /** Runs the Server Action with the chosen wall-clock time (`YYYY-MM-DDTHH:mm`). */
  onSubmit: (localDateTime: string) => Promise<ActionResult<ScheduledDto> | null>;
  onDone: (result: ScheduledDto) => void;
};

/**
 * A default for the picker: the next full hour in `timeZone`, at least `leadMinutes` away.
 * Reads the clock, so call it from an event handler, never while rendering.
 */
export function defaultScheduleValue(timeZone: string, leadMinutes = 60): DateTimeValue {
  const HOUR_MS = 60 * 60_000;
  const target = new Date(Math.ceil((Date.now() + leadMinutes * 60_000) / HOUR_MS) * HOUR_MS);
  const local = utcToZonedDateTime(target, timeZone);
  return { date: local.date, time: local.time };
}

/** Today's date in `timeZone`. Reads the clock: call it from an event handler. */
export function todayIn(timeZone: string): string {
  return utcToZonedDateTime(new Date(), timeZone).date;
}

function ScheduleForm({
  mode,
  timeZone,
  initial,
  onSubmit,
  onDone,
  onClose,
}: Omit<ScheduleDialogProps, "open" | "postName">) {
  const [value, setValue] = useState<DateTimeValue>(initial);
  // Captured once when the dialog opens (it is mounted by a click, not during hydration).
  const [today] = useState(() => todayIn(timeZone));
  const [offsetHint] = useState(() => formatUtcOffset(getUtcOffsetMinutes(new Date(), timeZone)));
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function submit() {
    if (!value.date || !value.time) {
      setError("Choose a date and a time.");
      return;
    }
    setPending(true);
    setError(null);
    try {
      const result = await onSubmit(`${value.date}T${value.time}`);
      if (result === null) return; // The caller already explained (for example the save failed).
      if (!result.ok) {
        setError(result.error.fieldErrors?.localDateTime?.[0] ?? result.error.message);
        return;
      }
      onDone(result.data);
    } catch {
      setError("The request did not reach the server. Check your connection and try again.");
    } finally {
      setPending(false);
    }
  }

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <DateTimePicker
        value={value}
        onChange={(next) => {
          setValue(next);
          setError(null);
        }}
        timeZone={timeZone}
        timeZoneHint={`now ${offsetHint}`}
        today={today}
        minDate={today}
        disabled={pending}
        error={error}
        label={mode === "schedule" ? "Date and time to publish" : "New date and time"}
        className="max-w-none"
      />
      <p className="text-xs text-muted">
        The time is in the workspace time zone. It must be at least 2 minutes from now. If the clocks change on that
        day, you will see the exact UTC offset that was used.
      </p>
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" onClick={onClose} disabled={pending}>
          Cancel
        </Button>
        <Button type="submit" variant="primary" loading={pending}>
          {mode === "schedule" ? "Schedule post" : "Move post"}
        </Button>
      </div>
    </form>
  );
}

/** Dialog with the date, the time and the (always visible) time zone. Used to schedule and to move a post. */
export function ScheduleDialog({ open, onClose, postName, ...form }: ScheduleDialogProps) {
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={form.mode === "schedule" ? "Schedule post" : "Reschedule post"}
      description={
        postName
          ? `${postName} will be published to its accounts at the time you choose.`
          : "The post will be published to its accounts at the time you choose."
      }
      size="md"
      closeOnBackdropClick={false}
    >
      <ScheduleForm {...form} onClose={onClose} />
    </Dialog>
  );
}

/** One line for the toast after scheduling: the time with zone and exact offset. */
export function scheduledMessage(result: ScheduledDto): string {
  return result.ambiguous
    ? `${result.confirmation}. The clocks go back at that time, so the first occurrence (${result.offsetLabel}) was used.`
    : result.confirmation;
}
