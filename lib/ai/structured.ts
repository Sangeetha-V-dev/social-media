import "server-only";

import { z, type ZodType } from "zod";

/**
 * Helpers for structured (JSON) model output, shared by the providers.
 * Model output is untrusted: it is parsed defensively and always validated with Zod.
 */

export type StructuredParseResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly issues: readonly string[] };

const MAX_REPORTED_ISSUES = 8;

/**
 * Finds the JSON value in a model reply. Accepts a bare JSON document, one wrapped in a
 * Markdown code fence, or one with stray text before or after it. Returns `undefined`
 * when nothing parses (for example truncated output).
 */
export function extractJson(text: string): unknown {
  const trimmed = text.trim();
  if (trimmed === "") return undefined;

  const candidates: string[] = [trimmed];
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
  if (fenced?.[1] !== undefined) candidates.push(fenced[1].trim());
  for (const [open, close] of [
    ["{", "}"],
    ["[", "]"],
  ] as const) {
    const start = trimmed.indexOf(open);
    const end = trimmed.lastIndexOf(close);
    if (start !== -1 && end > start) candidates.push(trimmed.slice(start, end + 1));
  }

  for (const candidate of candidates) {
    try {
      return JSON.parse(candidate) as unknown;
    } catch {
      // Try the next candidate.
    }
  }
  return undefined;
}

/**
 * Parses and validates a model reply. Issues name paths and rules only, never the
 * offending values, so they are safe to log and to send back in a repair request.
 */
export function parseStructuredOutput<T>(text: string, schema: ZodType<T>): StructuredParseResult<T> {
  const json = extractJson(text);
  if (json === undefined) {
    return { ok: false, issues: ["The reply is not a complete, valid JSON document."] };
  }
  const parsed = schema.safeParse(json);
  if (parsed.success) return { ok: true, value: parsed.data };
  const issues = parsed.error.issues.slice(0, MAX_REPORTED_ISSUES).map((issue) => {
    const path = issue.path.length > 0 ? issue.path.map(String).join(".") : "(root)";
    return `${path}: ${issue.code}`;
  });
  return { ok: false, issues };
}

/** JSON Schema as a plain object. */
export type JsonSchemaObject = { readonly [key: string]: unknown };

// Keywords the provider's structured-output mode does not accept. They are removed from the
// schema that is sent and still enforced locally by the Zod schema.
const UNSUPPORTED_KEYWORDS = new Set([
  "$schema",
  "minLength",
  "maxLength",
  "pattern",
  "minimum",
  "maximum",
  "exclusiveMinimum",
  "exclusiveMaximum",
  "multipleOf",
  "minItems",
  "maxItems",
  "uniqueItems",
  "minProperties",
  "maxProperties",
  "default",
]);

const SUPPORTED_STRING_FORMATS = new Set([
  "date-time",
  "time",
  "date",
  "duration",
  "email",
  "hostname",
  "uri",
  "ipv4",
  "ipv6",
  "uuid",
]);

// Keys whose value is a map of name -> schema: the names are data, not keywords.
const SCHEMA_MAP_KEYS = new Set(["properties", "$defs", "definitions"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sanitizeSchemaNode(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(sanitizeSchemaNode);
  if (!isRecord(node)) return node;

  const output: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(node)) {
    if (UNSUPPORTED_KEYWORDS.has(key)) continue;
    if (key === "format" && !(typeof value === "string" && SUPPORTED_STRING_FORMATS.has(value))) {
      continue;
    }
    if (key === "enum" || key === "const" || key === "required") {
      output[key] = value;
      continue;
    }
    if (SCHEMA_MAP_KEYS.has(key) && isRecord(value)) {
      output[key] = Object.fromEntries(
        Object.entries(value).map(([name, child]) => [name, sanitizeSchemaNode(child)]),
      );
      continue;
    }
    output[key] = sanitizeSchemaNode(value);
  }
  if (output.type === "object") output.additionalProperties = false;
  return output;
}

/** The full JSON Schema of a Zod schema, including length and range constraints. */
export function toJsonSchema(schema: ZodType): JsonSchemaObject {
  return z.toJSONSchema(schema) as JsonSchemaObject;
}

/**
 * The JSON Schema sent to the provider's structured-output mode: unsupported constraints
 * removed and `additionalProperties: false` on every object.
 */
export function toProviderJsonSchema(schema: ZodType): JsonSchemaObject {
  return sanitizeSchemaNode(toJsonSchema(schema)) as JsonSchemaObject;
}
