import type { AutomationCondition, ConditionType } from "./definition";
import type { Sentiment } from "./types";

/**
 * Pure condition evaluator. All conditions must match (AND). A fact that is not known makes
 * its condition fail with a reason; nothing is guessed.
 */

export type ConditionFacts = {
  platform: string | null;
  accountId: string | null;
  /** Comment or message text. Untrusted; only compared, never executed or rendered here. */
  text: string | null;
  /** Null when the comment has not been classified. */
  sentiment: Sentiment | null;
  /** Null when it could not be worked out. */
  authorIsNew: boolean | null;
  /** `HH:mm` in the workspace timezone at the time of the event. */
  localTime: string | null;
};

export type ConditionResult = {
  type: ConditionType;
  matched: boolean;
  /** One plain sentence, shown in the run history and the test run. */
  reason: string;
};

export type ConditionsOutcome = {
  matched: boolean;
  results: ConditionResult[];
  /** The reason of the first condition that did not match. */
  firstFailure: string | null;
};

function minutes(time: string): number | null {
  const match = /^(\d{2}):(\d{2})$/.exec(time);
  if (!match) return null;
  return Number(match[1]) * 60 + Number(match[2]);
}

/** True when `time` is inside `[from, to)`. `from` later than `to` spans midnight; equal means the whole day. */
export function isWithinTimeWindow(time: string, from: string, to: string): boolean {
  const now = minutes(time);
  const start = minutes(from);
  const end = minutes(to);
  if (now === null || start === null || end === null) return false;
  if (start === end) return true;
  return start < end ? now >= start && now < end : now >= start || now < end;
}

export function evaluateCondition(condition: AutomationCondition, facts: ConditionFacts): ConditionResult {
  const result = (matched: boolean, reason: string): ConditionResult => ({ type: condition.type, matched, reason });

  switch (condition.type) {
    case "platform": {
      if (facts.platform === null) return result(false, "The event has no platform.");
      const matched = (condition.platforms as readonly string[]).includes(facts.platform);
      return result(matched, matched ? `The platform is ${facts.platform}.` : `The platform is ${facts.platform}, which is not in the list.`);
    }
    case "account": {
      if (facts.accountId === null) return result(false, "The event has no account.");
      const matched = condition.accountIds.includes(facts.accountId);
      return result(matched, matched ? "The account is in the list." : "The account is not in the list.");
    }
    case "keyword": {
      if (facts.text === null || facts.text.trim() === "") return result(false, "There is no text to search.");
      const haystack = facts.text.toLocaleLowerCase();
      const found = condition.keywords.find((keyword) => haystack.includes(keyword.trim().toLocaleLowerCase()));
      return result(found !== undefined, found !== undefined ? `The text contains "${found}".` : "The text contains none of the keywords.");
    }
    case "sentiment": {
      if (facts.sentiment === null) return result(false, "The sentiment of this comment is not known yet.");
      const matched = condition.sentiments.includes(facts.sentiment);
      return result(matched, matched ? `The sentiment is ${facts.sentiment}.` : `The sentiment is ${facts.sentiment}, which is not in the list.`);
    }
    case "author_is_new": {
      if (facts.authorIsNew === null) return result(false, "It is not known whether the author wrote before.");
      const matched = facts.authorIsNew === condition.value;
      return result(matched, facts.authorIsNew ? "The author has not written before." : "The author has written before.");
    }
    case "time_of_day": {
      if (facts.localTime === null) return result(false, "The time of the event is not known.");
      const matched = isWithinTimeWindow(facts.localTime, condition.from, condition.to);
      return result(
        matched,
        matched
          ? `${facts.localTime} is between ${condition.from} and ${condition.to}.`
          : `${facts.localTime} is outside ${condition.from} to ${condition.to}.`,
      );
    }
  }
}

export function evaluateConditions(conditions: readonly AutomationCondition[], facts: ConditionFacts): ConditionsOutcome {
  const results = conditions.map((condition) => evaluateCondition(condition, facts));
  const failure = results.find((item) => !item.matched);
  return { matched: failure === undefined, results, firstFailure: failure?.reason ?? null };
}
