// @vitest-environment node
import { describe, expect, it } from "vitest";

import { evaluateCondition, evaluateConditions, isWithinTimeWindow, type ConditionFacts } from "./conditions";
import type { AutomationCondition } from "./definition";
import { findDueSlot } from "./schedule";

const ACCOUNT = "aaaaaaaa-0000-4000-8000-0000000000a1";
const OTHER = "aaaaaaaa-0000-4000-8000-0000000000a2";

const facts: ConditionFacts = {
  platform: "instagram",
  accountId: ACCOUNT,
  text: "My order arrived BROKEN, I want a Refund",
  sentiment: "negative",
  authorIsNew: true,
  localTime: "09:30",
};

const cases: Array<[string, AutomationCondition, Partial<ConditionFacts>, boolean]> = [
  ["platform in the list", { type: "platform", platforms: ["facebook", "instagram"] }, {}, true],
  ["platform not in the list", { type: "platform", platforms: ["youtube"] }, {}, false],
  ["platform unknown", { type: "platform", platforms: ["instagram"] }, { platform: null }, false],
  ["account in the list", { type: "account", accountIds: [ACCOUNT] }, {}, true],
  ["account not in the list", { type: "account", accountIds: [OTHER] }, {}, false],
  ["account unknown", { type: "account", accountIds: [ACCOUNT] }, { accountId: null }, false],
  ["keyword, different case", { type: "keyword", keywords: ["refund"] }, {}, true],
  ["keyword in upper case", { type: "keyword", keywords: ["BROKEN"] }, { text: "it is broken" }, true],
  ["any keyword of several", { type: "keyword", keywords: ["late", "broken"] }, {}, true],
  ["no keyword present", { type: "keyword", keywords: ["late", "missing"] }, {}, false],
  ["keyword with no text", { type: "keyword", keywords: ["refund"] }, { text: null }, false],
  ["keyword with empty text", { type: "keyword", keywords: ["refund"] }, { text: "   " }, false],
  ["sentiment in the list", { type: "sentiment", sentiments: ["negative", "neutral"] }, {}, true],
  ["sentiment not in the list", { type: "sentiment", sentiments: ["positive"] }, {}, false],
  ["sentiment not classified", { type: "sentiment", sentiments: ["negative"] }, { sentiment: null }, false],
  ["author is new, wanted new", { type: "author_is_new", value: true }, {}, true],
  ["author is new, wanted returning", { type: "author_is_new", value: false }, {}, false],
  ["author returning, wanted returning", { type: "author_is_new", value: false }, { authorIsNew: false }, true],
  ["author unknown", { type: "author_is_new", value: true }, { authorIsNew: null }, false],
  ["inside the window", { type: "time_of_day", from: "08:00", to: "18:00" }, {}, true],
  ["at the start of the window", { type: "time_of_day", from: "09:30", to: "18:00" }, {}, true],
  ["at the end of the window", { type: "time_of_day", from: "08:00", to: "09:30" }, {}, false],
  ["outside the window", { type: "time_of_day", from: "18:00", to: "23:00" }, {}, false],
  ["window over midnight, after midnight", { type: "time_of_day", from: "22:00", to: "10:00" }, {}, true],
  ["window over midnight, before it starts", { type: "time_of_day", from: "22:00", to: "06:00" }, {}, false],
  ["time unknown", { type: "time_of_day", from: "08:00", to: "18:00" }, { localTime: null }, false],
];

describe("evaluateCondition", () => {
  it.each(cases)("%s", (_label, condition, overrides, expected) => {
    const result = evaluateCondition(condition, { ...facts, ...overrides });
    expect(result.matched).toBe(expected);
    expect(result.reason.length).toBeGreaterThan(0);
  });

  it("never puts the comment text in a reason", () => {
    const result = evaluateCondition({ type: "keyword", keywords: ["refund"] }, { ...facts, text: "refund <script>alert(1)</script>" });
    expect(result.reason).toBe('The text contains "refund".');
  });
});

describe("evaluateConditions", () => {
  it("matches when there are no conditions", () => {
    expect(evaluateConditions([], facts)).toEqual({ matched: true, results: [], firstFailure: null });
  });

  it("needs every condition and reports the first that fails", () => {
    const outcome = evaluateConditions(
      [
        { type: "sentiment", sentiments: ["negative"] },
        { type: "platform", platforms: ["youtube"] },
        { type: "author_is_new", value: false },
      ],
      facts,
    );
    expect(outcome.matched).toBe(false);
    expect(outcome.results.map((result) => result.matched)).toEqual([true, false, false]);
    expect(outcome.firstFailure).toBe("The platform is instagram, which is not in the list.");
  });
});

describe("isWithinTimeWindow", () => {
  it("treats equal ends as the whole day", () => {
    expect(isWithinTimeWindow("03:00", "09:00", "09:00")).toBe(true);
  });
});

describe("findDueSlot", () => {
  const daily = { type: "schedule", frequency: "daily", time: "09:00" } as const;

  it("is due from the local time until the grace period ends", () => {
    // 09:00 in New York (UTC-5 in December) is 14:00 UTC.
    expect(findDueSlot(daily, "America/New_York", new Date("2026-12-01T13:59:00Z"), 30)).toBeNull();
    expect(findDueSlot(daily, "America/New_York", new Date("2026-12-01T14:00:00Z"), 30)).toEqual({
      dedupeKey: "schedule:2026-12-01T09:00",
      slotAt: new Date("2026-12-01T14:00:00Z"),
    });
    expect(findDueSlot(daily, "America/New_York", new Date("2026-12-01T14:30:00Z"), 30)?.dedupeKey).toBe("schedule:2026-12-01T09:00");
    expect(findDueSlot(daily, "America/New_York", new Date("2026-12-01T14:31:00Z"), 30)).toBeNull();
  });

  it("gives the same key for every call inside the slot", () => {
    const keys = ["14:00", "14:01", "14:17"].map((time) => findDueSlot(daily, "America/New_York", new Date(`2026-12-01T${time}:00Z`), 30)?.dedupeKey);
    expect(new Set(keys).size).toBe(1);
  });

  it("finds yesterday's slot just after local midnight", () => {
    const late = { type: "schedule", frequency: "daily", time: "23:50" } as const;
    expect(findDueSlot(late, "UTC", new Date("2026-12-02T00:05:00Z"), 30)?.dedupeKey).toBe("schedule:2026-12-01T23:50");
  });

  it("runs a weekly schedule only on its days", () => {
    // 2026-12-01 is a Tuesday (2).
    const weekly = (weekdays: number[]) => ({ type: "schedule", frequency: "weekly", time: "09:00", weekdays }) as const;
    expect(findDueSlot(weekly([2]), "UTC", new Date("2026-12-01T09:05:00Z"), 30)).not.toBeNull();
    expect(findDueSlot(weekly([1, 3]), "UTC", new Date("2026-12-01T09:05:00Z"), 30)).toBeNull();
  });

  it("returns nothing for a timezone that does not exist", () => {
    expect(findDueSlot(daily, "Mars/Olympus", new Date("2026-12-01T09:00:00Z"), 30)).toBeNull();
  });
});
