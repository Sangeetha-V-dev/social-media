import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

import { getBestTimes, getModelQuality, listRecentPredictions } from "../queries";
import type { PredictionAccountDto } from "../types";

import { BestTimePanel } from "./best-time-panel";
import { ModelQualityPanel, notEnoughDataText } from "./model-quality-panel";
import { PredictDraftPanel } from "./predict-draft-panel";
import { RecentPredictions } from "./recent-predictions";

export type PredictionsContentProps = {
  workspaceSlug: string;
  timeZone: string;
  account: PredictionAccountDto;
};

/**
 * Everything the page shows for one account. Reads stored models and stored estimates
 * only. Without an active model every part says "Not enough data yet" and shows no number.
 */
export async function PredictionsContent({ workspaceSlug, timeZone, account }: PredictionsContentProps) {
  const [quality, bestTimes, recent] = await Promise.all([
    getModelQuality(workspaceSlug, account.id),
    getBestTimes(workspaceSlug, account.id),
    listRecentPredictions(workspaceSlug, account.id),
  ]);

  return (
    <div className="flex flex-col gap-6">
      <div className="grid items-start gap-6 xl:grid-cols-2">
        <ModelQualityPanel quality={quality} timeZone={timeZone} />
        {quality.status === "ready" ? (
          <PredictDraftPanel
            workspaceSlug={workspaceSlug}
            account={{ id: account.id, displayName: account.displayName }}
            timeZone={timeZone}
          />
        ) : (
          <Card data-predict-draft="unavailable">
            <CardHeader>
              <CardTitle as="h2" className="text-base font-semibold">
                Predict a draft
              </CardTitle>
            </CardHeader>
            <CardContent className="flex flex-col gap-2">
              <p className="text-sm font-medium text-text">{notEnoughDataText(quality)}</p>
              <p className="text-sm text-muted">
                A draft can be estimated once this account has enough measured posts. Nothing is estimated from
                other accounts.
              </p>
            </CardContent>
          </Card>
        )}
      </div>
      <BestTimePanel bestTimes={quality.status === "ready" ? bestTimes : null} />
      <RecentPredictions predictions={recent.predictions} liveError={recent.liveError} timeZone={timeZone} />
    </div>
  );
}
