"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";

import { FormError } from "@/components/forms/form-error";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardFooter } from "@/components/ui/card";
import { routes } from "@/lib/constants/routes";

import { acceptInvitationAction } from "../actions";

export type AcceptInvitationCardProps = {
  /** Raw token from the link. It is only passed back to the server action. */
  token: string;
  /** Email of the signed-in account, so the user can see which account will join. */
  email: string | null;
};

/**
 * Accepts an invitation with an explicit click (never on page load, so link scanners and
 * prefetching cannot use the single-use link up). The server decides everything; this
 * card shows its answer: joined, wrong account, expired, revoked or already used.
 */
export function AcceptInvitationCard({ token, email }: AcceptInvitationCardProps) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  // False after an answer that will not change (wrong account, expired, revoked, used).
  const [canRetry, setCanRetry] = useState(true);
  const [isPending, startTransition] = useTransition();
  const errorRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (error) errorRef.current?.focus();
  }, [error]);

  function accept() {
    setError(null);
    startTransition(async () => {
      const result = await acceptInvitationAction({ token });
      if (result.ok) {
        router.push(routes.workspace(result.data.slug).dashboard());
        return;
      }
      setCanRetry(result.error.code !== "NOT_FOUND" && result.error.code !== "CONFLICT");
      setError(result.error.message);
    });
  }

  return (
    <Card>
      <CardContent className="flex flex-col gap-4">
        <p className="text-sm text-muted">
          You have been invited to join a workspace. Accepting adds the workspace to your
          account with the role that was chosen for you.
        </p>
        <p className="text-sm text-text">
          Signed in as{" "}
          <span className="font-medium wrap-anywhere">{email ?? "an account without an email address"}</span>.
          The invitation only works for the address it was sent to.
        </p>
        <FormError ref={errorRef} message={error} />
      </CardContent>
      <CardFooter>
        <Link href={routes.workspaces()} className={buttonVariants({ variant: "secondary" })}>
          {canRetry ? "Not now" : "Go to your workspaces"}
        </Link>
        {canRetry ? (
          <Button variant="primary" loading={isPending} onClick={accept}>
            {error ? "Try again" : "Accept invitation"}
          </Button>
        ) : null}
      </CardFooter>
    </Card>
  );
}
