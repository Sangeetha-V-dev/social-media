import "server-only";

import type { z } from "zod";

import type { QueryValue, SocialRequest } from "../http";
import { metaGraphVersion, metaRequest } from "../meta-shared/graph";
import type { Secret } from "../types";

import { FACEBOOK_GRAPH_HOST } from "./constants";

/** Raw Graph API calls for Facebook Pages. */

export function facebookGraphUrl(path: string, host: string = FACEBOOK_GRAPH_HOST): string {
  return `${host}/${metaGraphVersion()}${path}`;
}

export type FacebookCall = {
  method: SocialRequest["method"];
  /** Real path below the version, for example `/123/feed`. */
  path: string;
  /** The same path with ids replaced, for logs: `/{page-id}/feed`. */
  pathTemplate: string;
  accessToken?: Secret;
  query?: Readonly<Record<string, QueryValue>>;
  /** Sent as a form body, as the Graph API documents for POST parameters. */
  form?: Readonly<Record<string, string>>;
  host?: string;
  commit?: boolean;
  timeoutMs?: number;
  now?: () => Date;
};

export async function facebookCall<Schema extends z.ZodType>(
  call: FacebookCall,
  schema: Schema,
): Promise<z.output<Schema>> {
  const { data } = await metaRequest(
    {
      platform: "facebook",
      method: call.method,
      url: facebookGraphUrl(call.path, call.host),
      pathTemplate: call.pathTemplate,
      query: call.query,
      accessToken: call.accessToken,
      body: call.form ? { type: "form", value: call.form } : undefined,
      commit: call.commit,
      timeoutMs: call.timeoutMs,
      now: call.now,
    },
    schema,
  );
  return data;
}
