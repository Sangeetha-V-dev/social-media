"use client";

import { useEffect, useRef, useState, useTransition, type FormEvent } from "react";

import { FormError } from "@/components/forms/form-error";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Combobox } from "@/components/ui/combobox";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/components/ui/toast";

import { updateWorkspaceAction } from "../actions";
import type { WorkspaceDto } from "../types";

export type WorkspaceSettingsFormProps = {
  workspace: WorkspaceDto;
  /** False for roles without `workspace.update`: the form is shown read-only. */
  canUpdate: boolean;
  /** IANA time zone names, built on the server. */
  timeZones: readonly string[];
};

type FieldErrors = { name?: string; timezone?: string; approvalRequired?: string };

export function WorkspaceSettingsForm({ workspace, canUpdate, timeZones }: WorkspaceSettingsFormProps) {
  const toast = useToast();
  const [name, setName] = useState(workspace.name);
  const [timezone, setTimezone] = useState(workspace.timezone);
  const [approvalRequired, setApprovalRequired] = useState(workspace.approvalRequired);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const errorRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (formError) errorRef.current?.focus();
  }, [formError]);

  // The saved zone stays selectable even if this server does not list it.
  const zones = timeZones.includes(workspace.timezone) ? timeZones : [workspace.timezone, ...timeZones];
  const timeZoneOptions = zones.map((zone) => ({ value: zone, label: zone.replaceAll("_", " ") }));

  const disabled = !canUpdate || isPending;

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canUpdate) return;
    setFormError(null);

    startTransition(async () => {
      const result = await updateWorkspaceAction({
        workspaceSlug: workspace.slug,
        name,
        timezone,
        approvalRequired,
      });
      if (result.ok) {
        setFieldErrors({});
        setName(result.data.name);
        toast.success("Workspace settings saved");
        return;
      }
      const errors = result.error.fieldErrors ?? {};
      const next: FieldErrors = {
        name: errors.name?.[0],
        timezone: errors.timezone?.[0],
        approvalRequired: errors.approvalRequired?.[0],
      };
      setFieldErrors(next);
      if (!next.name && !next.timezone && !next.approvalRequired) setFormError(result.error.message);
    });
  }

  return (
    <Card>
      <form onSubmit={handleSubmit} noValidate>
        <CardHeader>
          <CardTitle as="h2">Workspace details</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-5">
          {canUpdate ? null : (
            <p className="rounded-control border border-border bg-surface-2 px-3 py-2 text-sm text-muted">
              You can view these settings. Only an owner or admin can change them.
            </p>
          )}
          <FormError ref={errorRef} message={formError} />
          <Field label="Workspace name" required error={fieldErrors.name}>
            <Input
              name="name"
              maxLength={80}
              value={name}
              onChange={(event) => setName(event.target.value)}
              disabled={disabled}
            />
          </Field>
          <Field
            label="Web address"
            hint="The web address of a workspace cannot be changed, so links to it keep working."
          >
            <Input name="slug" value={`/w/${workspace.slug}`} readOnly disabled className="font-mono" />
          </Field>
          <Field
            label="Time zone"
            required
            error={fieldErrors.timezone}
            hint="Used for scheduling, the calendar and reports. Posts that are already scheduled keep their exact publish time."
          >
            <Combobox
              name="timezone"
              options={timeZoneOptions}
              value={timezone}
              onChange={setTimezone}
              emptyMessage="No time zone matches"
              disabled={disabled}
            />
          </Field>
          <div className="flex flex-col gap-1.5">
            <Switch
              name="approvalRequired"
              label="Require approval before posts are scheduled or published"
              checked={approvalRequired}
              onChange={(event) => setApprovalRequired(event.target.checked)}
              disabled={disabled}
              aria-describedby="approval-required-hint"
            />
            <p id="approval-required-hint" className="text-xs text-muted">
              When this is on, posts wait for an owner, admin or editor to approve them.
              Contributors always submit their posts for approval.
            </p>
            {fieldErrors.approvalRequired ? (
              <p className="text-xs text-danger">{fieldErrors.approvalRequired}</p>
            ) : null}
          </div>
        </CardContent>
        {canUpdate ? (
          <CardFooter>
            <Button type="submit" variant="primary" loading={isPending}>
              Save changes
            </Button>
          </CardFooter>
        ) : null}
      </form>
    </Card>
  );
}
