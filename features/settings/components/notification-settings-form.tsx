"use client";

import { useEffect, useRef, useState, useTransition, type FormEvent } from "react";

import { FormError } from "@/components/forms/form-error";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/components/ui/toast";

import { updateNotificationSettingsAction } from "../actions";
import {
  NOTIFICATION_CATEGORIES,
  type NotificationCategoryId,
  type NotificationChannel,
  type NotificationSettings,
} from "../schemas";

export type NotificationSettingsFormProps = {
  /** Saved preferences of the signed-in user. */
  settings: NotificationSettings;
};

const CHANNELS: ReadonlyArray<{ id: NotificationChannel; label: string }> = [
  { id: "inApp", label: "In the app" },
  { id: "email", label: "By email" },
];

/** Per-type switches for in-app and email notifications. Saved to the user's own profile. */
export function NotificationSettingsForm({ settings }: NotificationSettingsFormProps) {
  const toast = useToast();
  const [values, setValues] = useState<NotificationSettings>(settings);
  const [formError, setFormError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const errorRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (formError) errorRef.current?.focus();
  }, [formError]);

  function toggle(category: NotificationCategoryId, channel: NotificationChannel, checked: boolean) {
    setValues((current) => ({
      ...current,
      [category]: { ...current[category], [channel]: checked },
    }));
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError(null);

    startTransition(async () => {
      const result = await updateNotificationSettingsAction({ settings: values });
      if (result.ok) {
        setValues(result.data);
        toast.success("Notification preferences saved");
        return;
      }
      setFormError(result.error.message);
    });
  }

  return (
    <Card>
      <form onSubmit={handleSubmit} noValidate>
        <CardHeader>
          <CardTitle as="h2">What to be told about</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-5">
          <FormError ref={errorRef} message={formError} />
          <ul className="flex flex-col divide-y divide-border">
            {NOTIFICATION_CATEGORIES.map((category) => (
              <li key={category.id} className="py-4 first:pt-0 last:pb-0">
                <fieldset
                  disabled={isPending}
                  className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3"
                >
                  <legend className="sr-only">{category.label}</legend>
                  <div aria-hidden="true" className="flex min-w-0 flex-1 basis-56 flex-col gap-0.5">
                    <span className="text-sm font-medium text-text">{category.label}</span>
                    <span className="text-sm text-muted">{category.description}</span>
                  </div>
                  <div className="flex shrink-0 flex-wrap items-center gap-x-5 gap-y-2">
                    {CHANNELS.map((channel) => (
                      <Switch
                        key={channel.id}
                        name={`${category.id}.${channel.id}`}
                        label={channel.label}
                        aria-label={`${category.label}: ${channel.label.toLowerCase()}`}
                        aria-describedby={`notification-${category.id}-description`}
                        checked={values[category.id][channel.id]}
                        onChange={(event) => toggle(category.id, channel.id, event.target.checked)}
                      />
                    ))}
                  </div>
                  <span id={`notification-${category.id}-description`} className="sr-only">
                    {category.description}
                  </span>
                </fieldset>
              </li>
            ))}
          </ul>
          <p className="text-xs text-muted">
            Emails about your account (email confirmation, password reset and workspace invitations) are
            always sent and cannot be switched off here.
          </p>
        </CardContent>
        <CardFooter>
          <Button type="submit" variant="primary" loading={isPending}>
            Save preferences
          </Button>
        </CardFooter>
      </form>
    </Card>
  );
}
