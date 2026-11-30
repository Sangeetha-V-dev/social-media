// @vitest-environment node
import { describe, expect, it } from "vitest";

import {
  countHashtags,
  extractFeatures,
  hasLink,
  hashtagBucket,
  hourBucket,
  textLengthBucket,
  weekdayAndHourInTimeZone,
} from "./features";
import { postFeaturesSchema } from "./types";

describe("feature extraction", () => {
  it("reads weekday and hour in the workspace time zone, not UTC", () => {
    // Tuesday 2026-03-03 23:30 UTC is Wednesday 05:00 in Kolkata and Tuesday 18:30 in New York.
    const instant = new Date("2026-03-03T23:30:00Z");
    expect(weekdayAndHourInTimeZone(instant, "UTC")).toEqual({ weekday: "tue", hour: 23 });
    expect(weekdayAndHourInTimeZone(instant, "Asia/Kolkata")).toEqual({ weekday: "wed", hour: 5 });
    expect(weekdayAndHourInTimeZone(instant, "America/New_York")).toEqual({
      weekday: "tue",
      hour: 18,
    });
  });

  it("maps Sunday and Monday to the right ends of the week", () => {
    expect(weekdayAndHourInTimeZone(new Date("2026-03-01T12:00:00Z"), "UTC").weekday).toBe("sun");
    expect(weekdayAndHourInTimeZone(new Date("2026-03-02T12:00:00Z"), "UTC").weekday).toBe("mon");
  });

  it("buckets hours in three-hour steps", () => {
    expect(hourBucket(0)).toBe("00-02");
    expect(hourBucket(2)).toBe("00-02");
    expect(hourBucket(3)).toBe("03-05");
    expect(hourBucket(19)).toBe("18-20");
    expect(hourBucket(23)).toBe("21-23");
  });

  it("buckets text length by characters", () => {
    expect(textLengthBucket("   ")).toBe("none");
    expect(textLengthBucket("a".repeat(80))).toBe("short");
    expect(textLengthBucket("a".repeat(81))).toBe("medium");
    expect(textLengthBucket("a".repeat(280))).toBe("medium");
    expect(textLengthBucket("a".repeat(281))).toBe("long");
  });

  it("counts hashtags and buckets them", () => {
    expect(countHashtags("New drop #sale #Summer2026 and email#notatag, C# too")).toBe(2);
    expect(countHashtags("#début at the start")).toBe(1);
    expect(hashtagBucket(0)).toBe("0");
    expect(hashtagBucket(3)).toBe("1-3");
    expect(hashtagBucket(4)).toBe("4-10");
    expect(hashtagBucket(11)).toBe("11+");
  });

  it("detects links", () => {
    expect(hasLink("Read more: https://example.com/post")).toBe(true);
    expect(hasLink("No link here, just http and words")).toBe(false);
  });

  it("extracts every model feature and lets explicit values override the text", () => {
    const features = extractFeatures(
      {
        publishedAt: "2026-03-03T23:30:00Z",
        platform: "linkedin",
        text: "Launch day #launch https://example.com",
        mediaType: "video",
      },
      "America/New_York",
    );
    expect(features).toEqual({
      weekday: "tue",
      hour: 18,
      hour_bucket: "18-20",
      media_type: "video",
      text_length: "short",
      has_link: "yes",
      hashtags: "1-3",
      platform: "linkedin",
    });
    expect(postFeaturesSchema.safeParse(features).success).toBe(true);

    const overridden = extractFeatures(
      {
        publishedAt: new Date("2026-03-03T23:30:00Z"),
        platform: "linkedin",
        text: "",
        mediaType: "none",
        hasLink: true,
        hashtagCount: 12,
      },
      "UTC",
    );
    expect(overridden.has_link).toBe("yes");
    expect(overridden.hashtags).toBe("11+");
    expect(overridden.text_length).toBe("none");
  });

  it("throws for an unknown time zone instead of guessing", () => {
    expect(() =>
      extractFeatures(
        { publishedAt: "2026-03-03T23:30:00Z", platform: "x", text: "", mediaType: "none" },
        "Mars/Olympus",
      ),
    ).toThrow();
  });
});
