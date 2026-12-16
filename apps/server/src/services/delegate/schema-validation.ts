import { DELEGATE_SCHEMA_MAX_CHARS } from "@codeden/contracts";
import Ajv from "ajv";
import { badRequest, errorMessage } from "../errors";

export interface SchemaCheck {
  valid: boolean;
  errors: string[];
}

type Validator = ((value: unknown) => boolean) & { errors?: unknown };

/** Compiled validators by schema text, so a group sharing a schema compiles it once. */
const compiled = new Map<string, Validator>();

/**
 * Compile a caller-supplied JSON Schema (#88). The schema is agent-supplied, so it is
 * size-bounded, compiled without loading external references (a `$ref` to a URL must never
 * fetch), and a schema that does not compile is refused at spawn instead of being silently
 * ignored when the child reports.
 */
export function compileDelegateSchema(schema: unknown): Validator {
  const key = JSON.stringify(schema) ?? "";
  if (key.length > DELEGATE_SCHEMA_MAX_CHARS) {
    throw badRequest(
      `outputSchema is ${key.length} characters; the limit is ${DELEGATE_SCHEMA_MAX_CHARS}. Shorten it.`,
      "delegate_schema_too_large",
    );
  }
  const cached = compiled.get(key);
  if (cached) return cached;
  let validator: Validator;
  try {
    validator = new Ajv({ allErrors: true, strict: false }).compile(schema as never) as Validator;
  } catch (error) {
    throw badRequest(
      `outputSchema is not a valid JSON Schema: ${errorMessage(error)}`,
      "delegate_schema_invalid",
    );
  }
  compiled.set(key, validator);
  return validator;
}

/** Refuse an unusable `outputSchema` before anything is spawned. */
export function assertDelegateSchema(schema: unknown): void {
  compileDelegateSchema(schema);
}

/** Check `text` (which must parse as JSON first) against a compiled delegate schema. */
export function checkDelegateResult(validator: Validator, text: string): SchemaCheck {
  let value: unknown;
  try {
    value = JSON.parse(text.trim());
  } catch {
    return { valid: false, errors: ["result is not valid JSON"] };
  }
  if (validator(value)) return { valid: true, errors: [] };
  const errors =
    (validator.errors as Array<{ instancePath?: string; message?: string }> | null | undefined) ??
    [];
  return {
    valid: false,
    errors: errors
      .slice(0, 10)
      .map((e) => `${e.instancePath || "(root)"} ${e.message ?? "is invalid"}`.trim()),
  };
}
