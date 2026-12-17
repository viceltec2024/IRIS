/**
 * Límites de entrada para rutas de IRIS. No autorizan nada: solo rechazan
 * identificadores y payloads que no caben en el contrato de la API.
 */

const RECORD_ID = /^[A-Za-z0-9_-]{1,80}$/;

export function boundedRecordId(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const id = value.trim();
  return RECORD_ID.test(id) ? id : null;
}

export function requireRecordId(value: unknown, language: "es" | "en" = "es"): string {
  const id = boundedRecordId(value);
  if (!id) {
    throw new Error(language === "es" ? "Identificador no válido." : "Invalid identifier.");
  }
  return id;
}

export function optionalRevision(value: unknown): number | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  const revision = typeof value === "number" ? value : Number(value);
  if (!Number.isInteger(revision) || revision < 0 || revision > 1_000_000_000) {
    throw new Error("invalid_revision");
  }
  return revision;
}

export function boundedObjectPayload(value: unknown, maxChars = 8_000, language: "es" | "en" = "es"): Record<string, unknown> {
  const invalid = language === "es" ? "El payload no es válido." : "Invalid payload.";
  const tooLarge = language === "es" ? "El payload es demasiado grande." : "Payload is too large.";
  if (value == null) return {};
  if (typeof value !== "object" || Array.isArray(value)) throw new Error(invalid);
  let encoded = "";
  try {
    encoded = JSON.stringify(value);
  } catch {
    throw new Error(invalid);
  }
  if (encoded.length > maxChars) throw new Error(tooLarge);
  return value as Record<string, unknown>;
}
