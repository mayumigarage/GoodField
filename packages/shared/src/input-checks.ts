/** Checks shared by the validators of untrusted deck and card input. */

/**
 * Control characters, lone surrogates that cannot be stored as UTF-8,
 * bidirectional controls that can disguise text, and line separators.
 */
const FORBIDDEN_TEXT_PATTERN =
  /[\p{Cc}\p{Cs}\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069\u2028\u2029]/u;
/** Spaces, zero-width characters and the blank braille pattern. */
const INVISIBLE_CHARACTERS_PATTERN =
  /[\p{White_Space}\p{Default_Ignorable_Code_Point}\p{Cf}\u2800]+/gu;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function ownValue(
  record: Record<string, unknown>,
  key: string
): unknown {
  return Object.hasOwn(record, key) ? record[key] : undefined;
}

export function hasUnknownKeys(
  record: Record<string, unknown>,
  allowed: readonly string[]
): boolean {
  return Reflect.ownKeys(record).some(
    (key) => typeof key !== "string" || !allowed.includes(key)
  );
}

/**
 * Refuses negative zero: JSON can carry it in but writes it back as 0, so a
 * stored copy would no longer equal the original.
 */
export function isIntegerBetween(
  value: unknown,
  minimum: number,
  maximum: number
): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    !Object.is(value, -0) &&
    value >= minimum &&
    value <= maximum
  );
}

/** Text of this many code points without disguising or control characters. */
export function isPlainText(
  value: unknown,
  minimum: number,
  maximum: number
): value is string {
  // A code point is at most two UTF-16 units; this skips counting huge input.
  if (typeof value !== "string" || value.length > maximum * 2) return false;
  const length = [...value].length;
  return (
    length >= minimum &&
    length <= maximum &&
    !FORBIDDEN_TEXT_PATTERN.test(value)
  );
}

function visibleCharacters(value: string): string {
  return value.replace(INVISIBLE_CHARACTERS_PATTERN, "");
}

/** A name with something visible in it and no surrounding spaces. */
export function isDisplayName(value: unknown, maximum: number): value is string {
  return (
    isPlainText(value, 1, maximum) &&
    value.trim() === value &&
    visibleCharacters(value) !== ""
  );
}

/** Names with equal keys cannot be told apart by reading them. */
export function displayNameKey(name: string): string {
  return visibleCharacters(name.normalize("NFKC"));
}
