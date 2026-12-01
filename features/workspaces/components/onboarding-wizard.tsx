"use client";

import { Check } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition, type FormEvent } from "react";

import { FormError } from "@/components/forms/form-error";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardFooter } from "@/components/ui/card";
import { Combobox } from "@/components/ui/combobox";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { routes } from "@/lib/constants/routes";
import { cn } from "@/lib/utils/cn";
import { workspaceSlugSchema } from "@/lib/validations/common";

import { completeOnboardingAction, createWorkspaceAction } from "../actions";
import { workspaceNameSchema } from "../schemas";
import { suggestWorkspaceSlug } from "../slug";
import { detectTimeZone } from "../time-zones";

const STEPS = ["Create workspace", "Choose time zone", "Connect an account"] as const;

type Step = 0 | 1 | 2;
type FieldErrors = { name?: string; slug?: string; timezone?: string };

export type OnboardingWizardProps = {
  /** IANA time zone names, built on the server. */
  timeZones: readonly string[];
};

/**
 * First-run flow in three steps: name the workspace, choose its time zone, connect a first
 * social account (which can be skipped). The workspace is created at the end of step 2, in
 * one database call, so an abandoned wizard leaves nothing behind.
 */
export function OnboardingWizard({ timeZones }: OnboardingWizardProps) {
  const router = useRouter();
  const [step, setStep] = useState<Step>(0);
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [slugEdited, setSlugEdited] = useState(false);
  const [timezone, setTimezone] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [createdSlug, setCreatedSlug] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  const headingRef = useRef<HTMLHeadingElement>(null);
  const errorRef = useRef<HTMLDivElement>(null);
  const isFirstRender = useRef(true);

  // Moving to another step moves focus to its heading, so keyboard and screen reader
  // users land at the start of the new content.
  useEffect(() => {
    if (isFirstRender.current) {
      isFirstRender.current = false;
      return;
    }
    headingRef.current?.focus();
  }, [step]);

  useEffect(() => {
    if (formError) errorRef.current?.focus();
  }, [formError]);

  const timeZoneOptions = timeZones.map((zone) => ({ value: zone, label: zone.replaceAll("_", " ") }));

  function handleNameChange(value: string) {
    setName(value);
    if (!slugEdited) setSlug(value.trim() ? suggestWorkspaceSlug(value) : "");
  }

  function handleDetailsSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError(null);

    const parsedName = workspaceNameSchema.safeParse(name);
    const parsedSlug = workspaceSlugSchema.safeParse(slug);
    const errors: FieldErrors = {
      name: parsedName.success ? undefined : parsedName.error.issues[0]?.message,
      slug: parsedSlug.success ? undefined : parsedSlug.error.issues[0]?.message,
    };
    setFieldErrors(errors);
    if (errors.name || errors.slug) return;

    if (timezone === null) {
      const detected = detectTimeZone();
      setTimezone(timeZones.includes(detected) ? detected : "UTC");
    }
    setStep(1);
  }

  function handleCreate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError(null);
    if (!timezone) {
      setFieldErrors({ timezone: "Choose a time zone" });
      return;
    }

    startTransition(async () => {
      const result = await createWorkspaceAction({ name, slug, timezone });
      if (result.ok) {
        setFieldErrors({});
        setCreatedSlug(result.data.slug);
        setStep(2);
        return;
      }

      const errors = result.error.fieldErrors ?? {};
      const next: FieldErrors = {
        name: errors.name?.[0],
        slug: errors.slug?.[0],
        timezone: errors.timezone?.[0],
      };
      setFieldErrors(next);
      if (next.name || next.slug) {
        // The problem is on the first step: go back to it and show the message there.
        setStep(0);
      } else if (!next.timezone) {
        setFormError(result.error.message);
      }
    });
  }

  function finish(target: "accounts" | "dashboard") {
    if (!createdSlug) return;
    const workspace = routes.workspace(createdSlug);
    startTransition(async () => {
      // Finishing is recorded on the profile. A failure here must not trap the user in
      // the wizard, so the navigation happens either way.
      await completeOnboardingAction();
      router.push(target === "accounts" ? workspace.accounts() : workspace.dashboard());
    });
  }

  return (
    <div className="flex flex-col gap-6">
      <ol aria-label="Setup steps" className="flex flex-wrap gap-x-6 gap-y-2">
        {STEPS.map((label, index) => {
          const done = index < step;
          const current = index === step;
          return (
            <li
              key={label}
              aria-current={current ? "step" : undefined}
              className={cn(
                "flex items-center gap-2 text-sm",
                current ? "font-medium text-text" : "text-muted",
              )}
            >
              <span
                aria-hidden="true"
                className={cn(
                  "flex size-6 shrink-0 items-center justify-center rounded-full border text-xs",
                  done && "border-transparent bg-success-soft text-success",
                  current && "border-primary bg-primary text-primary-fg",
                  !done && !current && "border-border-strong",
                )}
              >
                {done ? <Check className="size-3.5" /> : index + 1}
              </span>
              <span>
                <span className="sr-only">
                  Step {index + 1} of {STEPS.length}
                  {done ? ", completed" : ""}:{" "}
                </span>
                {label}
              </span>
            </li>
          );
        })}
      </ol>

      {step === 0 ? (
        <Card>
          <form onSubmit={handleDetailsSubmit} noValidate>
            <CardContent className="flex flex-col gap-5">
              <div className="flex flex-col gap-1">
                <h2 ref={headingRef} tabIndex={-1} className="text-lg font-semibold outline-hidden">
                  Name your workspace
                </h2>
                <p className="text-sm text-muted">
                  A workspace holds the social accounts, posts and team of one brand or client.
                </p>
              </div>
              <Field label="Workspace name" required error={fieldErrors.name}>
                <Input
                  name="name"
                  autoComplete="organization"
                  maxLength={80}
                  value={name}
                  onChange={(event) => handleNameChange(event.target.value)}
                />
              </Field>
              <Field
                label="Web address"
                required
                error={fieldErrors.slug}
                hint={
                  <>
                    Your workspace will open at{" "}
                    <span className="font-mono wrap-anywhere">/w/{slug || "your-workspace"}</span>.
                    Lower-case letters, numbers and hyphens.
                  </>
                }
              >
                <Input
                  name="slug"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  maxLength={40}
                  value={slug}
                  onChange={(event) => {
                    setSlugEdited(true);
                    setSlug(event.target.value.toLowerCase());
                  }}
                />
              </Field>
            </CardContent>
            <CardFooter>
              <Button type="submit" variant="primary">
                Continue
              </Button>
            </CardFooter>
          </form>
        </Card>
      ) : null}

      {step === 1 ? (
        <Card>
          <form onSubmit={handleCreate} noValidate>
            <CardContent className="flex flex-col gap-5">
              <div className="flex flex-col gap-1">
                <h2 ref={headingRef} tabIndex={-1} className="text-lg font-semibold outline-hidden">
                  Choose the time zone
                </h2>
                <p className="text-sm text-muted">
                  Scheduled posts, the calendar and reports of this workspace use this time zone.
                  We picked the one your browser reports. You can change it later in the settings.
                </p>
              </div>
              <FormError ref={errorRef} message={formError} />
              <Field label="Time zone" required error={fieldErrors.timezone}>
                <Combobox
                  name="timezone"
                  options={timeZoneOptions}
                  value={timezone}
                  onChange={(value) => {
                    setTimezone(value);
                    setFieldErrors((current) => ({ ...current, timezone: undefined }));
                  }}
                  placeholder="Search a city or region"
                  emptyMessage="No time zone matches"
                  disabled={isPending}
                />
              </Field>
            </CardContent>
            <CardFooter>
              <Button onClick={() => setStep(0)} disabled={isPending}>
                Back
              </Button>
              <Button type="submit" variant="primary" loading={isPending}>
                Create workspace
              </Button>
            </CardFooter>
          </form>
        </Card>
      ) : null}

      {step === 2 ? (
        <Card>
          <CardContent className="flex flex-col gap-5">
            <div className="flex flex-col gap-1">
              <h2 ref={headingRef} tabIndex={-1} className="text-lg font-semibold outline-hidden">
                Connect your first account
              </h2>
              <p className="text-sm text-muted">
                <span className="font-medium text-text">{name.trim()}</span> is ready. Connect a
                social account to start scheduling posts. Each platform shows what it needs
                before you are sent to it. You can also do this later from the Accounts page.
              </p>
            </div>
          </CardContent>
          <CardFooter>
            <Button onClick={() => finish("dashboard")} disabled={isPending}>
              Skip for now
            </Button>
            <Button variant="primary" onClick={() => finish("accounts")} loading={isPending}>
              Connect an account
            </Button>
          </CardFooter>
        </Card>
      ) : null}
    </div>
  );
}
