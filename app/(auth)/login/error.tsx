"use client";

import { AuthRouteError, type AuthRouteErrorProps } from "@/features/auth/components/auth-route-error";

export default function LoginError(props: AuthRouteErrorProps) {
  return <AuthRouteError {...props} />;
}
