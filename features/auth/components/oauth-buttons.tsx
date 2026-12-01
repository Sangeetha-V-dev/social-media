import { SubmitButton } from "@/components/forms/submit-button";
import { clientEnv } from "@/config/env.client";

import { signInWithOAuthAction } from "../actions";
import { oauthProviderSchema, type OAuthProvider } from "../schemas";
import { OAUTH_PROVIDER_LABELS } from "../types";

/** Providers that are both configured (`NEXT_PUBLIC_AUTH_PROVIDERS`) and supported here. */
export function getEnabledOAuthProviders(configured: readonly string[]): OAuthProvider[] {
  const enabled: OAuthProvider[] = [];
  for (const entry of configured) {
    const parsed = oauthProviderSchema.safeParse(entry);
    if (parsed.success && !enabled.includes(parsed.data)) enabled.push(parsed.data);
  }
  return enabled;
}

export type OAuthButtonsProps = {
  /** Raw `next` query value. The Server Action validates it. */
  next?: string;
  /** Override for tests. Defaults to `NEXT_PUBLIC_AUTH_PROVIDERS`. */
  providers?: readonly string[];
};

/** One button per configured OAuth login provider. Renders nothing when none is configured. */
export function OAuthButtons({ next, providers }: OAuthButtonsProps) {
  const enabled = getEnabledOAuthProviders(providers ?? clientEnv.NEXT_PUBLIC_AUTH_PROVIDERS);
  if (enabled.length === 0) return null;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center gap-3" role="separator" aria-label="or">
        <span aria-hidden="true" className="h-px flex-1 bg-border" />
        <span aria-hidden="true" className="text-xs text-muted">
          or
        </span>
        <span aria-hidden="true" className="h-px flex-1 bg-border" />
      </div>
      <ul className="flex flex-col gap-2">
        {enabled.map((provider) => (
          <li key={provider}>
            <form action={signInWithOAuthAction}>
              <input type="hidden" name="provider" value={provider} />
              {next ? <input type="hidden" name="next" value={next} /> : null}
              <SubmitButton variant="secondary" className="w-full">
                Continue with {OAUTH_PROVIDER_LABELS[provider]}
              </SubmitButton>
            </form>
          </li>
        ))}
      </ul>
    </div>
  );
}
