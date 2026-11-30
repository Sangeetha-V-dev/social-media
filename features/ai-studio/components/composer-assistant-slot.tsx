import { Suspense } from "react";

import { Skeleton } from "@/components/ui/skeleton";

import { getAiStatusOrNull, listAiPlatforms } from "../queries";
import { ComposerAssistant } from "./composer-assistant";

async function LoadedAssistant({ workspaceSlug }: { workspaceSlug: string }) {
  const status = await getAiStatusOrNull(workspaceSlug);
  // The member's role may not use AI: the composer simply has no assistant.
  if (!status) return null;
  return <ComposerAssistant workspaceSlug={workspaceSlug} status={status} platforms={listAiPlatforms()} />;
}

/**
 * What a page passes as the composer's `assistantSlot`:
 *
 *   <PostComposer ... assistantSlot={<ComposerAssistantSlot workspaceSlug={ctx.workspace.slug} />} />
 *
 * A Server Component: it reads the AI status with the member's session and renders nothing
 * for a role without `ai.use`.
 */
export function ComposerAssistantSlot({ workspaceSlug }: { workspaceSlug: string }) {
  return (
    <Suspense fallback={<Skeleton className="h-40 w-full" />}>
      <LoadedAssistant workspaceSlug={workspaceSlug} />
    </Suspense>
  );
}
