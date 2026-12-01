"use client";

import { AuthRouteError, type AuthRouteErrorProps } from "@/features/auth/components/auth-route-error";

export default function ResetPasswordError(props: AuthRouteErrorProps) {
  return <AuthRouteError {...props} />;
}
