import type { Metadata } from "next";
import Link from "next/link";

import { buttonVariants } from "@/components/ui/button";
import { AuthCard } from "@/features/auth/components/auth-card";
import { OAuthButtons } from "@/features/auth/components/oauth-buttons";
import { RegisterForm } from "@/features/auth/components/register-form";
import { routes } from "@/lib/constants/routes";

export const metadata: Metadata = { title: "Create account" };

export default function RegisterPage() {
  return (
    <AuthCard
      title="Create your account"
      description="We will send a link to confirm your email address."
      footer={
        <>
          Already have an account?{" "}
          <Link href={routes.login()} className={buttonVariants({ variant: "link" })}>
            Sign in
          </Link>
        </>
      }
    >
      <RegisterForm />
      <OAuthButtons />
    </AuthCard>
  );
}
