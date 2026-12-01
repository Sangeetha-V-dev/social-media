import type { ReactNode } from "react";

import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";

export type AuthCardProps = {
  /** Page heading (the one `<h1>`). */
  title: string;
  description?: ReactNode;
  children: ReactNode;
  /** Link to the sibling page, shown under the form. */
  footer?: ReactNode;
};

/** The card every auth page uses: heading, one form, sibling link below. */
export function AuthCard({ title, description, children, footer }: AuthCardProps) {
  return (
    <>
      <Card raised>
        <CardContent className="flex flex-col gap-6">
          <div className="flex flex-col gap-1.5">
            <h1 className="text-xl font-semibold tracking-tight text-text">{title}</h1>
            {description ? <p className="text-sm text-muted">{description}</p> : null}
          </div>
          {children}
        </CardContent>
      </Card>
      {footer ? <p className="mt-4 text-center text-sm text-muted">{footer}</p> : null}
    </>
  );
}

/** Placeholder with the shape of an auth form: `fields` labelled inputs and a button. */
export function AuthFormSkeleton({ fields = 2 }: { fields?: number }) {
  return (
    <div aria-busy="true" className="flex flex-col gap-4">
      <span className="sr-only">Loading</span>
      {Array.from({ length: fields }, (_, index) => (
        <div key={index} className="flex flex-col gap-1.5">
          <Skeleton className="h-4 w-24" />
          <Skeleton className="h-9" />
        </div>
      ))}
      <Skeleton className="h-9" />
    </div>
  );
}

/** `loading.tsx` content of an auth segment: the card with a form-shaped skeleton. */
export function AuthPageSkeleton({ fields = 2 }: { fields?: number }) {
  return (
    <Card raised>
      <CardContent className="flex flex-col gap-6">
        <div className="flex flex-col gap-1.5">
          <Skeleton className="h-7 w-32" />
          <Skeleton className="h-4 w-56" />
        </div>
        <AuthFormSkeleton fields={fields} />
      </CardContent>
    </Card>
  );
}
