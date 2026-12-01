import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";

import { buttonVariants } from "@/components/ui/button";
import { AuthCard, AuthFormSkeleton } from "@/features/auth/components/auth-card";
import { LoginForm } from "@/features/auth/components/login-form";
import { OAuthButtons } from "@/features/auth/components/oauth-buttons";
import { LOGIN_ERROR_MESSAGES, LOGIN_NOTICE_MESSAGES } from "@/features/auth/types";
import { routes } from "@/lib/constants/routes";
import { isSafeRedirectPath } from "@/lib/security/safe-redirect";

export const metadata: Metadata = { title: "Sign in" };

type LoginSearchParams = PageProps<"/login">["searchParams"];

function single(value: string | string[] | undefined): string | undefined {
  return typeof value === "string" ? value : undefined;
}

/** Reads the query string, so it renders at request time inside the Suspense boundary. */
async function LoginContent({ searchParams }: { searchParams: LoginSearchParams }) {
  const params = await searchParams;
  const rawNext = single(params.next);
  // Only a safe relative path is put into the form. The Server Action checks it again.
  const next = isSafeRedirectPath(rawNext) ? rawNext : undefined;
  const errorCode = single(params.error);
  const messageCode = single(params.message);

  return (
    <>
      <LoginForm
        next={next}
        initialError={errorCode ? LOGIN_ERROR_MESSAGES[errorCode] : undefined}
        notice={messageCode ? LOGIN_NOTICE_MESSAGES[messageCode] : undefined}
      />
      <OAuthButtons next={next} />
    </>
  );
}

export default function LoginPage({ searchParams }: PageProps<"/login">) {
  return (
    <AuthCard
      title="Sign in"
      description="Use the email and password of your account."
      footer={
        <>
          No account yet?{" "}
          <Link href={routes.register()} className={buttonVariants({ variant: "link" })}>
            Create one
          </Link>
        </>
      }
    >
      <Suspense fallback={<AuthFormSkeleton fields={2} />}>
        <LoginContent searchParams={searchParams} />
      </Suspense>
    </AuthCard>
  );
}
