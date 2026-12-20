import type { RedactionRules } from "../utils/logger.js";

/*
 * Redaction rules configured on the request logger, remembered for the request
 * result and its Response so that assertion failures redact the same values
 * the logger would. Kept out of the result object so that results stay plain
 * data and hand-built results need no extra fields.
 */
const redactionRules = new WeakMap<object, RedactionRules>();

export function rememberRedactionRules(
  targets: readonly object[],
  rules: RedactionRules | undefined,
) {
  if (!rules || (!rules.redactKeys?.length && !rules.shouldRedact)) {
    return;
  }

  const stored: RedactionRules = {
    ...(rules.redactKeys ? { redactKeys: [...rules.redactKeys] } : {}),
    ...(rules.shouldRedact ? { shouldRedact: rules.shouldRedact } : {}),
  };

  for (const target of targets) {
    redactionRules.set(target, stored);
  }
}

export function getRedactionRules(
  ...targets: readonly unknown[]
): RedactionRules | undefined {
  for (const target of targets) {
    if (
      (typeof target === "object" || typeof target === "function") &&
      target !== null
    ) {
      const rules = redactionRules.get(target);
      if (rules) {
        return rules;
      }
    }
  }

  return undefined;
}
