/**
 * Synthetic posts for the prediction tests. Deterministic: every random draw
 * comes from a seeded generator, so a test sees the same data on every run.
 * Not used by application code.
 */
import { extractFeatures } from "./features";
import { MEDIA_TYPES, type PostFeatures, type TrainingPost } from "./types";

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

export type Random = () => number;

/** Small seeded generator (mulberry32), uniform in [0, 1). */
export function seededRandom(seed: number): Random {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Standard normal draw (Box–Muller). */
export function gaussian(random: Random): number {
  const u = Math.max(random(), Number.MIN_VALUE);
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * random());
}

export const SYNTHETIC_AS_OF = new Date("2026-06-30T00:00:00.000Z");

export type SyntheticOptions = {
  count: number;
  seed: number;
  /** Planted effect on the log scale for a post with these features. Default: none (pure noise). */
  logEffect?: (features: PostFeatures) => number;
  /** Standard deviation of the log-scale noise. Default 0.5. */
  noise?: number;
  /** Posts are spread evenly over this many days before `asOf`. Default 170. */
  days?: number;
  /** Share of posts moved to a Tuesday evening, so that cell has enough posts. Default 0. */
  tuesdayEveningShare?: number;
  asOf?: Date;
};

/**
 * Posts with log-normal impressions around 1,000 and an engagement rate around
 * 3%, both multiplied by `exp(logEffect)`. Weekday, hour and media type are random.
 */
export function makeSyntheticPosts({
  count,
  seed,
  logEffect = () => 0,
  noise = 0.5,
  days = 170,
  tuesdayEveningShare = 0,
  asOf = SYNTHETIC_AS_OF,
}: SyntheticOptions): TrainingPost[] {
  const random = seededRandom(seed);
  const firstDay = Math.floor(asOf.getTime() / DAY_MS) - days;
  const posts: TrainingPost[] = [];

  for (let index = 0; index < count; index += 1) {
    let day = firstDay + Math.floor((index * days) / count);
    let hour = Math.floor(random() * 24);
    if (random() < tuesdayEveningShare) {
      // 1970-01-01 was a Thursday: (day + 3) % 7 is 0 on Mondays, 1 on Tuesdays.
      day -= ((day + 3) % 7) - 1 + (((day + 3) % 7) < 1 ? 7 : 0);
      hour = 18 + Math.floor(random() * 3);
    }
    const publishedAt = new Date(day * DAY_MS + hour * HOUR_MS + index);
    const mediaType = MEDIA_TYPES[Math.floor(random() * MEDIA_TYPES.length)] ?? "none";
    const features = extractFeatures(
      {
        publishedAt,
        platform: "instagram",
        text: random() < 0.5 ? "Short caption #one" : `${"A longer caption. ".repeat(8)}#one #two`,
        mediaType,
      },
      "UTC",
    );
    const effect = logEffect(features);
    const impressions = Math.round(Math.exp(Math.log(1000) + effect + noise * gaussian(random)));
    const rate = 0.03 * Math.exp(0.5 * effect + noise * 0.6 * gaussian(random));
    const likes = Math.round(impressions * rate * 0.9);
    const comments = Math.round(impressions * rate * 0.1);
    posts.push({
      id: `post-${index}`,
      publishedAt: publishedAt.toISOString(),
      features,
      metrics: { impressions, likes, comments, engagement_rate: rate },
    });
  }
  return posts;
}

/** Planted pattern: videos do 3× better, and Tuesday evenings (18:00–20:59) 2× better again. */
export function plantedEffect(features: PostFeatures): number {
  let effect = 0;
  if (features.media_type === "video") effect += Math.log(3);
  if (features.weekday === "tue" && features.hour_bucket === "18-20") effect += Math.log(2);
  return effect;
}

export function featuresFor(overrides: Partial<PostFeatures> = {}): PostFeatures {
  return {
    weekday: "wed",
    hour: 10,
    hour_bucket: "09-11",
    media_type: "image",
    text_length: "short",
    has_link: "no",
    hashtags: "1-3",
    platform: "instagram",
    ...overrides,
  };
}
