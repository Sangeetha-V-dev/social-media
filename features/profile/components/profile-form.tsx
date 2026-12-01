"use client";

import { useEffect, useRef, useState, useTransition, type FormEvent } from "react";

import { FormError } from "@/components/forms/form-error";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Combobox } from "@/components/ui/combobox";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { useToast } from "@/components/ui/toast";
import { applyTheme, THEMES, type Theme } from "@/lib/utils/theme";

import { updateProfileAction } from "../actions";
import type { ProfileDto } from "../types";

export type ProfileFormProps = {
  profile: ProfileDto;
  /** IANA time zone names, built on the server. */
  timeZones: readonly string[];
};

type FieldErrors = { fullName?: string; timezone?: string; theme?: string };

const THEME_LABELS: Record<Theme, string> = {
  light: "Light",
  dark: "Dark",
  system: "Same as my device",
};

/** Name, time zone and theme of the signed-in user. The same in every workspace. */
export function ProfileForm({ profile, timeZones }: ProfileFormProps) {
  const toast = useToast();
  const [fullName, setFullName] = useState(profile.fullName ?? "");
  const [timezone, setTimezone] = useState(profile.timezone);
  const [theme, setTheme] = useState<Theme>(profile.theme);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const errorRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (formError) errorRef.current?.focus();
  }, [formError]);

  // The saved zone stays selectable even if this server does not list it.
  const zones = timeZones.includes(profile.timezone) ? timeZones : [profile.timezone, ...timeZones];
  const timeZoneOptions = zones.map((zone) => ({ value: zone, label: zone.replaceAll("_", " ") }));

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError(null);

    startTransition(async () => {
      const result = await updateProfileAction({ fullName, timezone, theme });
      if (result.ok) {
        setFieldErrors({});
        setFullName(result.data.fullName ?? "");
        // The server set the cookie; this switches the page without a reload.
        applyTheme(result.data.theme);
        toast.success("Profile saved");
        return;
      }
      const errors = result.error.fieldErrors ?? {};
      const next: FieldErrors = {
        fullName: errors.fullName?.[0],
        timezone: errors.timezone?.[0],
        theme: errors.theme?.[0],
      };
      setFieldErrors(next);
      if (!next.fullName && !next.timezone && !next.theme) setFormError(result.error.message);
    });
  }

  return (
    <Card>
      <form onSubmit={handleSubmit} noValidate>
        <CardHeader>
          <CardTitle as="h2">Your details</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-5">
          <FormError ref={errorRef} message={formError} />
          <Field label="Full name" required error={fieldErrors.fullName}>
            <Input
              name="fullName"
              autoComplete="name"
              maxLength={120}
              value={fullName}
              onChange={(event) => setFullName(event.target.value)}
              disabled={isPending}
            />
          </Field>
          <Field label="Email address" hint="You sign in with this address. It cannot be changed here.">
            <Input name="email" type="email" value={profile.email ?? ""} readOnly disabled />
          </Field>
          <Field
            label="Time zone"
            required
            error={fieldErrors.timezone}
            hint="Your personal time zone. Schedules always use the time zone of the workspace."
          >
            <Combobox
              name="timezone"
              options={timeZoneOptions}
              value={timezone}
              onChange={setTimezone}
              emptyMessage="No time zone matches"
              disabled={isPending}
            />
          </Field>
          <Field label="Theme" error={fieldErrors.theme} hint="Saved to your account and used on every device.">
            <Select
              name="theme"
              value={theme}
              onChange={(event) => {
                const next = THEMES.find((item) => item === event.target.value);
                if (next) setTheme(next);
              }}
              disabled={isPending}
            >
              {THEMES.map((item) => (
                <option key={item} value={item}>
                  {THEME_LABELS[item]}
                </option>
              ))}
            </Select>
          </Field>
        </CardContent>
        <CardFooter>
          <Button type="submit" variant="primary" loading={isPending}>
            Save profile
          </Button>
        </CardFooter>
      </form>
    </Card>
  );
}
