/** Edición de texto local para Ask IRIS (borrador local, sin proveedor externo). */

const EDIT_INTENT =
  /\b(edita(?:r)?|reescrib(?:e|ir|í)|mejora(?:r)?|corrig(?:e|ir)|redacta(?:r)?|pulir|pul[ií]|acorta(?:r)?|ampl[ií]a(?:r)?|clarifica(?:r)?|simplifica(?:r)?|reformula(?:r)?|ajusta(?:r)?(?:\s+el)?\s+(?:tono|texto|mensaje|copy|redacci[oó]n)|cambia(?:r)?(?:\s+el)?\s+(?:tono|texto|mensaje)|haz(?:me)?\s+(?:m[aá]s\s+)?(?:corto|claro|formal|directo|profesional)|rewrite|rephrase|edit(?:ing)?|improve|proofread|polish|shorten|clarify|make\s+(?:it\s+)?(?:shorter|clearer|more\s+formal|more\s+direct))\b/i;

const EDIT_OBJECT =
  /\b(texto|mensaje|copy|redacci[oó]n|recomendaci[oó]n|resumen|alerta|incidente|asunto|t[ií]tulo|p[aá]rrafo|frase|correo|email|notificaci[oó]n|draft|wording|subject|title|paragraph|sentence)\b/i;

/** Pedidos de edición/reescritura de texto (no SOC ni chat general). */
export function isEditAssistRequest(question: string) {
  const text = question.trim();
  if (!text || text.length < 4) return false;
  if (EDIT_INTENT.test(text)) return true;
  if (EDIT_OBJECT.test(text) && /\b(mejor|claro|corto|formal|directo|en espa[nñ]ol|in english)\b/i.test(text)) {
    return true;
  }
  return false;
}

/** Extrae el texto a editar tras “:”, comillas o la frase completa. */
export function extractEditableDraft(question: string) {
  const trimmed = question.trim();
  const quoted = trimmed.match(/[«"“]([\s\S]+?)[»"”]/);
  if (quoted?.[1]?.trim()) return quoted[1].trim().slice(0, 2000);
  const colon = trimmed.match(/:\s*([\s\S]+)$/);
  if (colon?.[1]?.trim() && colon[1].trim().length >= 8) return colon[1].trim().slice(0, 2000);
  return "";
}

function lightPolish(draft: string, language: "es" | "en") {
  let text = draft.replace(/\s+/g, " ").trim();
  if (!text) return "";
  text = text.charAt(0).toLocaleUpperCase() + text.slice(1);
  if (!/[.!?…]$/.test(text)) text += ".";
  if (language === "es") {
    text = text
      .replace(/\bmac\b/gi, "Mac")
      .replace(/\bfirewall\b/gi, "firewall")
      .replace(/\bpor favor\b/gi, "por favor");
  }
  return text;
}

/**
 * Borrador local de edición.
 * Propone un pulido básico del texto; no llama a ningún proveedor externo.
 */
export function localEditDraft(question: string, language: "es" | "en") {
  const draft = extractEditableDraft(question);
  const polished = draft ? lightPolish(draft, language) : "";
  if (language === "es") {
    if (polished) {
      return `${polished}\n\n(Borrador local de IRIS. Revísalo antes de usarlo.)`;
    }
    return "Puedo preparar un borrador local. Pega el texto tras dos puntos o entre comillas, por ejemplo: Reescribe: activa el firewall y vuelve a reportar.";
  }
  if (polished) {
    return `${polished}\n\n(IRIS local draft. Review it before using it.)`;
  }
  return "I can prepare a local draft. Paste the text after a colon or in quotes, e.g. Rewrite: enable the firewall and report again.";
}

/** @deprecated Usa localEditDraft. */
export const localMuseEditFallback = localEditDraft;
