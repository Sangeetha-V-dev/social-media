import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";

import { buttonVariants } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { AuthCard } from "@/features/auth/components/auth-card";
import { ResendVerificationForm } from "@/features/auth/components/resend-verification-form";
import { routes } from "@/lib/constants/routes";
import { emailSchema } from "@/lib/validations/common";

export const metadata: Metadata = { title: "Check your inbox" };

type VerifyEmailSearchParams = PageProps<"/verify-email">["searchParams"];

/**
 * Reads the query string, so it renders at request time inside the Suspense boundary.
 * The text is the same whether or not the address already had an account.
 */
async function VerifyEmailContent({ searchParams }: { searchParams: VerifyEmailSearchParams }) {
  const params = await searchParams;
  const parsed = emailSchema.safeParse(params.email);
  const email = parsed.success ? parsed.data : null;

  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm text-text">
        {email ? (
          <>
            We have sent a confirmation link to{" "}
            <span className="font-medium wrap-anywhere">{email}</span>.
          </>
        ) : (
          "We have sent a confirmation link to your email address."
        )}{" "}
        Open the link to finish creating your account.
      </p>
      <p className="text-sm text-muted">
        Nothing after a few minutes? Check the spam folder. If you already have an account with
        this address, sign in or reset your password instead.
      </p>
      {email ? <ResendVerificationForm email={email} /> : null}
    </div>
  );
}

export default function VerifyEmailPage({ searchParams }: PageProps<"/verify-email">) {
  return (
    <AuthCard
      title="Check your inbox"
      footer={
        <>
          Already confirmed?{" "}
          <Link href={routes.login()} className={buttonVariants({ variant: "link" })}>
            Sign in
          </Link>
        </>
      }
    >
      <Suspense
        fallback={
          <div aria-busy="true" className="flex flex-col gap-2">
            <span className="sr-only">Loading</span>
            <Skeleton />
            <Skeleton className="w-3/4" />
          </div>
        }
      >
        <VerifyEmailContent searchParams={searchParams} />
      </Suspense>
    </AuthCard>
  );
}
