const WORKSPACE = /\b(dispositivos?|devices?|alertas?|alerts?|incidentes?|incidents?|agente|orquest|wallet|metamask|iris chain|telemetr|enrol|passkey|amenaza|threat|malware|hallazgos?|operaciones de seguridad|security operations|estado del sistema|system status|estado de seguridad|security overview|get_security_overview|overview de seguridad|macos|macbook|\bmac\b|firewall|filevault|gatekeeper|xprotect|online|offline)\b/i;
const GREETING = /^(?:hola|hello|hi|buenas|hey|qué tal|que tal|buenos d[ií]as|buenas tardes)(?:\s+iris)?[!.?]*$/i;
const IDENTITY = /\b(qui[eé]n eres|who are you|qu[eé] eres|qu[eé] puedes|what can you|c[oó]mo te llamas)\b/i;
const CONVERSATION = /\b(quiero hablar|hablemos|conversemos|h[áa]blame|platiquemos|podemos hablar|talk with you|let'?s talk)\b/i;
const STOP_LINE = /^(?:(?:oye|hey|ok|okay|hola|escucha)\s+)?(?:iris\s+)?(?:stop|para|p[aá]rate|detente|silencio|c[aá]llate|callate|quiet|cancel)(?:\s+(?:iris|ya|ahora|por favor|please|de hablar|talking|speaking))?$/i;
const STOP_PHRASE = /^(?:deja de hablar|stop talking|stop speaking|no hables|shut up|iris para|iris stop|para ya|stop para|para stop)$/i;
const SOC = /\b(c[oó]mo est[aá](?:n)?(?:\s+(?:mi|el|la|los|las))?\s+(?:mac|iris|sistema|dispositivo|equipo|agente)|cu[aá]l es el estado|dime (?:el )?estado|estado de iris|estado del mac|estado de seguridad|security overview|get_security_overview|overview de seguridad|revisa(?:r)?(?:\s+(?:el|este|mi))?\s+(?:sistema|overview)|qu[eé] ves|qu[eé] hay en (?:el |este )?sistema|qu[eé] alertas|salud del|en l[ií]nea|fuera de l[ií]nea|mi equipo|mi computadora|este incidente|esta alerta|el incidente(?: seleccionado)?)\b/i;
const GENERIC_SYSTEM = /\b(?:el |este |mi )sistema\b/i;
const NOT_SOC_SYSTEM = /\bsistema (?:solar|nervioso|digestivo|inmun|m[eé]trico|electoral|pol[ií]tico|binario|decimal|circulatorio|respiratorio|endocrino|filos[oó]fico)\b/i;
const EXPLAINER = /\b(para qu[eé] sirve|qu[eé] es(?: un| una| el| la)?|qu[eé] significa|c[oó]mo funciona|what is|what does|how does)\b/i;
const LIVE_STATUS_OVERRIDE = /\b(mi mac|mi dispositivo|mi equipo|c[oó]mo est[aá]|est[aá] (?:el |la )?(?:firewall|filevault)|estado (?:de|del) (?:mi |el )?(?:mac|sistema|iris))\b/i;
const FOLLOW_UP = /^(?:(?:y|ok|okay|vale|bueno|bien)\s+)?(?:ahora\s+)?(?:qu[eé] hago(?: ahora)?|qu[eé] sigue|siguiente(?: paso)?|y ahora|contin[uú]a|sigue|y eso|qu[eé] recomiendas)[?.!\s]*$/i;

export function isStopRequest(question: string) {
  const normalized = question.toLocaleLowerCase().replace(/[.,!?¿¡;:]/g, " ").replace(/\s+/g, " ").trim();
  if (!normalized) return false;
  return STOP_LINE.test(normalized) || STOP_PHRASE.test(normalized);
}

export function isAmbiguousStopPrefix(question: string) {
  const normalized = question.toLocaleLowerCase().replace(/[.,!?¿¡;:]/g, " ").replace(/\s+/g, " ").trim();
  return /^(?:(?:oye|hey|ok|okay|hola|escucha)\s+)?(?:iris\s+)?(?:para|stop)$/i.test(normalized);
}

export function isBargeInStop(question: string) {
  if (isAmbiguousStopPrefix(question)) return false;
  return isStopRequest(question);
}

export function isWorkspaceQuestion(question: string) {
  return WORKSPACE.test(question);
}

export function isConceptExplainer(question: string) {
  const text = question.trim();
  if (!EXPLAINER.test(text)) return false;
  if (LIVE_STATUS_OVERRIDE.test(text)) return false;
  return true;
}

export function isSocFollowUp(question: string) {
  return FOLLOW_UP.test(question.trim());
}

export function isSocQuestion(question: string) {
  const text = question.trim();
  if (isConceptExplainer(text)) return false;
  if (isWorkspaceQuestion(text)) return true;
  if (SOC.test(text)) return true;
  if (GENERIC_SYSTEM.test(text) && !NOT_SOC_SYSTEM.test(text)) return true;
  return false;
}

export function isGreetingQuestion(question: string) {
  return GREETING.test(question.trim());
}

export function isIdentityQuestion(question: string) {
  return IDENTITY.test(question);
}

const TOPIC_AFTER_TALK = /\b(?:h[áa]blame|hablame|plat[ií]came|platicame|cu[eé]ntame|cuentame)\s+(?:un poco\s+)?(?:de|del|sobre|acerca de)\s+(?!ti\b|t[uú]\b|usted\b|ustedes\b|vos\b|iris\b|contigo\b)\S+/i;

export function isConversationStart(question: string) {
  const trimmed = question.trim();
  // "háblame de la luna" asks about a topic; it is not a request to chat.
  if (TOPIC_AFTER_TALK.test(trimmed)) return false;
  if (CONVERSATION.test(trimmed)) return true;
  if (!/^(?:hola|hello|hi|buenas|hey)\b/i.test(trimmed)) return false;
  return !/\b(qu[eé]|c[oó]mo|who|what|where|why|cu[aá]nto|expl[ií]ca)\b/i.test(trimmed);
}

const LEAD_IN_PATTERNS: RegExp[] = [
  /^(?:oye|hey|ok|okay|hola|escucha|buenas)\s+iris\b\s*/i,
  /^iris\b\s*/i,
  /^(?:por favor|please)\s+/i,
  /^(?:me\s+)?(?:puedes|podr[ií]as|podrias|puede)\s+(?:decir(?:me)?|explicar(?:me)?|contar(?:me)?|hablar(?:me)?|buscar(?:me)?)\s+/i,
  /^(?:can|could|would)\s+you\s+(?:please\s+)?(?:tell|explain|talk\s+to)\s+(?:me\s+)?/i,
  /^(?:quiero|quisiera|me gustar[ií]a|necesito)\s+(?:saber|que me (?:hables|cuentes|expliques|digas))\s+/i,
  /^(?:i\s+want\s+to\s+know|i'?d\s+like\s+to\s+know)\s+/i,
  /^(?:h[áa]blame|hablame|plat[ií]came|platicame)\s+/i,
  /^(?:talk\s+to\s+me|tell\s+me)\s+/i,
  /^(?:qu[eé]\s+sabes|que\s+sabes|qu[eé]\s+conoces|sabes\s+algo)\s+/i,
  /^(?:what\s+do\s+you\s+know)\s+/i,
  /^(?:busca(?:r|me)?|b[úu]scame|investiga|search(?:\s+for)?|look\s+up)\s+/i,
  /^(?:informaci[oó]n|info|datos|detalles)\s+/i,
  /^(?:information|details)\s+/i,
  /^(?:dime|expl[ií]came|expl[ií]ca|explica|cu[eé]ntame|cuentame|explain)\s+/i,
  /^(?:para\s+qu[eé]\s+sirve(?:n)?)\s+/i,
  /^(?:qu[eé]\s+significa|qu[eé]\s+son|qu[eé]\s+es|qu[eé]\s+fue|cu[aá]les\s+son|cu[aá]l\s+es|qui[eé]nes\s+son|qui[eé]n\s+fue|qui[eé]n\s+es|c[oó]mo\s+funciona(?:n)?|c[oó]mo\s+se|d[oó]nde\s+est[aá](?:n)?|cu[aá]ndo\s+(?:fue|naci[oó]|se)|por\s+qu[eé]|what\s+are|what\s+is|what's|who\s+was|who\s+are|who\s+is|how\s+does|how\s+do|how\s+to|where\s+is|why\s+is|why\s+are|why\s+do|why\s+does|qu[eé])\s+/i,
  /^(?:about|of)\s+/i,
];
const CONNECTOR = /^(?:acerca\s+de|sobre|de|del|el|la|los|las|un|una|unos|unas|the|a|an)\s+/i;
const TRAILING_POLITE = /\s+(?:por\s+favor|please|gracias|thanks|thank\s+you)$/i;

export function extractSearchTopic(question: string) {
  const original = question.trim().replace(/[¿?¡!.,;:"“”]/g, " ").replace(/\s+/g, " ").trim();
  let topic = original;
  for (let pass = 0; pass < 4; pass += 1) {
    const before = topic;
    topic = topic.replace(TRAILING_POLITE, "").trim();
    for (const pattern of LEAD_IN_PATTERNS) topic = topic.replace(pattern, "").trim();
    // Drop leading articles/connectors only while a topic remains.
    let next = topic.replace(CONNECTOR, "").trim();
    while (next && next !== topic) {
      topic = next;
      next = topic.replace(CONNECTOR, "").trim();
    }
    if (topic === before) break;
  }
  topic = topic.replace(/^(?:algo|something)\s+(?:de|del|sobre|acerca de|about)\s+(?=\S)/i, "").trim() || topic;
  if (!topic) topic = original;
  return topic.replace(/\s+/g, " ").trim().slice(0, 140);
}

export function isWhyQuestion(question: string) {
  return /^\s*¿?\s*(?:(?:oye|hey|iris|ok)\s+)*(?:por\s*qu[eé]|why)(?![\p{L}])/iu.test(question);
}

const GENERIC_ADDRESS = /^(?:owner|admin|administrator|administrador|user|usuario|local|test|guest|invitado|root|iris|operador|operator|me|yo)$/i;

/** Name IRIS may address the person by, or "" when it is only a role or an email local-part such as "owner". */
export function addressName(value: string) {
  const raw = (value || "").trim();
  if (!raw) return "";
  const first = raw.split(/[\s@]/)[0] || "";
  if (!first || GENERIC_ADDRESS.test(first)) return "";
  if (/\d/.test(first)) return "";
  return first;
}

function applyMath(left: number, op: string, right: number) {
  if (op === "+") return left + right;
  if (op === "-") return left - right;
  if (op === "*") return left * right;
  if (op === "/") return right === 0 ? Number.NaN : left / right;
  if (op === "%") return right === 0 ? Number.NaN : left % right;
  return Number.NaN;
}

export function tryEvaluateMath(question: string, language: "es" | "en") {
  const cleaned = question
    .toLocaleLowerCase()
    .replace(/[¿?¡!]/g, " ")
    .replace(/(cu[aá]nto es|cuanto es|calcula|calculate|what is|what's)\s+/g, "")
    .replace(/×/g, "*")
    .replace(/÷/g, "/")
    .replace(/\s+/g, "");
  const match = cleaned.match(/^(-?\d+(?:\.\d+)?)([+\-*/%])(-?\d+(?:\.\d+)?)$/);
  if (!match) return "";
  const value = applyMath(Number(match[1]), match[2], Number(match[3]));
  if (!Number.isFinite(value)) return "";
  return language === "es" ? `El resultado es ${value}.` : `The result is ${value}.`;
}
