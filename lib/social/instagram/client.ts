import "server-only";

import type { z } from "zod";

import type { QueryValue, SocialRequest } from "../http";
import { metaGraphVersion, metaRequest } from "../meta-shared/graph";
import type { Secret } from "../types";

import { INSTAGRAM_GRAPH_HOST } from "./constants";

/** Raw calls to graph.instagram.com. Data endpoints are versioned; the token endpoints are not. */

export function instagramGraphBase(): string {
  return `${INSTAGRAM_GRAPH_HOST}/${metaGraphVersion()}`;
}

export type InstagramCall = {
  method: SocialRequest["method"];
  path: string;
  pathTemplate: string;
  accessToken?: Secret;
  query?: Readonly<Record<string, QueryValue>>;
  form?: Readonly<Record<string, string>>;
  /** False for `/access_token` and `/refresh_access_token`. Default true. */
  versioned?: boolean;
  commit?: boolean;
  now?: () => Date;
};

export async function instagramCall<Schema extends z.ZodType>(
  call: InstagramCall,
  schema: Schema,
): Promise<z.output<Schema>> {
  const base = call.versioned === false ? INSTAGRAM_GRAPH_HOST : instagramGraphBase();
  const { data } = await metaRequest(
    {
      platform: "instagram",
      method: call.method,
      url: `${base}${call.path}`,
      pathTemplate: call.pathTemplate,
      query: call.query,
      accessToken: call.accessToken,
      body: call.form ? { type: "form", value: call.form } : undefined,
      commit: call.commit,
      now: call.now,
    },
    schema,
  );
  return data;
}
