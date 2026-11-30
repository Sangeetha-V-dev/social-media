import { CircleAlert, CircleCheck, Info } from "lucide-react";
import Link from "next/link";

import { getPlatform, isPlatformId } from "@/config/platforms";
import { routes } from "@/lib/constants/routes";
import { cn } from "@/lib/utils/cn";

import { CONNECT_ERROR_MESSAGES, isConnectErrorCode } from "../types";

export type ConnectResultNoticeProps = {
  workspaceSlug: string;
  /** `?connected=<platform>` from the callback redirect. Untrusted: only known ids are shown. */
  connected?: string;
  /** `?error=<code>` from the callback redirect. Untrusted: only known codes are shown. */
  error?: string;
};

/**
 * Result of the connect flow, shown on the accounts page after the platform sent the person
 * back. The text comes from a fixed table keyed by a short code; nothing from the URL is
 * rendered.
 */
export function ConnectResultNotice({ workspaceSlug, connected, error }: ConnectResultNoticeProps) {
  let tone: "success" | "info" | "danger";
  let title: string;
  let description: string;

  if (isConnectErrorCode(error)) {
    tone = error === "cancelled" ? "info" : "danger";
    ({ title, description } = CONNECT_ERROR_MESSAGES[error]);
  } else if (isPlatformId(connected)) {
    tone = "success";
    title = `${getPlatform(connected).displayName} connected`;
    description = "The account is ready. Its saved login is stored encrypted and is never shown.";
  } else {
    return null;
  }

  const Icon = tone === "success" ? CircleCheck : tone === "info" ? Info : CircleAlert;

  return (
    <div
      role={tone === "danger" ? "alert" : "status"}
      className={cn(
        "flex items-start gap-3 rounded-card border px-4 py-3 text-sm text-text",
        tone === "success" && "border-success bg-success-soft",
        tone === "info" && "border-info bg-info-soft",
        tone === "danger" && "border-danger bg-danger-soft",
      )}
    >
      <Icon
        aria-hidden="true"
        className={cn(
          "mt-0.5 size-5 shrink-0",
          tone === "success" && "text-success",
          tone === "info" && "text-info",
          tone === "danger" && "text-danger",
        )}
      />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <p className="font-medium">{title}</p>
        <p className="text-muted">{description}</p>
      </div>
      <Link
        href={routes.workspace(workspaceSlug).accounts()}
        className="shrink-0 rounded-control text-sm font-medium text-primary underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
      >
        Dismiss
      </Link>
    </div>
  );
}
