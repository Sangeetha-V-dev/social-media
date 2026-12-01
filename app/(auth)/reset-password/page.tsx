import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";

import { buttonVariants } from "@/components/ui/button";
import { AuthCard, AuthFormSkeleton } from "@/features/auth/components/auth-card";
import { ResetPasswordForm } from "@/features/auth/components/reset-password-form";
import { AUTH_MESSAGES } from "@/features/auth/types";
import { routes } from "@/lib/constants/routes";
import { getSession } from "@/lib/dal/session";

export const metadata: Metadata = { title: "Choose a new password" };

/**
 * Reads the session cookie, so it renders at request time inside the Suspense
 * boundary. The reset link signs the person in (recovery session) before this page.
 */
async function ResetPasswordContent() {
  const session = await getSession();

  if (!session) {
    return (
      <div className="flex flex-col gap-4">
        <p
          role="alert"
          className="rounded-control border border-danger bg-danger-soft px-3 py-2 text-sm text-danger"
        >
          {AUTH_MESSAGES.resetSessionMissing}
        </p>
        <Link
          href={routes.forgotPassword()}
          className={buttonVariants({ variant: "primary", className: "w-full" })}
        >
          Request a new link
        </Link>
      </div>
    );
  }

  return <ResetPasswordForm />;
}

export default function ResetPasswordPage() {
  return (
    <AuthCard
      title="Choose a new password"
      description="Saving a new password signs you out on your other devices."
      footer={
        <Link href={routes.login()} className={buttonVariants({ variant: "link" })}>
          Back to sign in
        </Link>
      }
    >
      <Suspense fallback={<AuthFormSkeleton fields={1} />}>
        <ResetPasswordContent />
      </Suspense>
    </AuthCard>
  );
}
