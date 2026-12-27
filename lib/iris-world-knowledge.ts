import { addressName, extractSearchTopic, isWhyQuestion } from "./iris-query.ts";

const WIKI_UA = "IRIS-Secure-Access/1.1 (https://github.com/viceltec2024/iris-secure-access; Ask IRIS)";
const WIKI_HOST = /^https:\/\/(es|en)\.wikipedia\.org\//i;
const DISAMBIGUATION = /\b(puede referirse a|may refer to|desambiguaci[oó]n|disambiguation)\b/i;

type WikiPage = {
  title?: string;
  extract?: string;
  index?: number;
  fullurl?: string;
  missing?: boolean;
  pageprops?: { disambiguation?: string };
};

type WikiQuery = { query?: { pages?: WikiPage[] | Record<string, WikiPage> } };

export type WikipediaHit = {
  title: string;
  extract: string;
  url: string;
  language: "es" | "en";
};

async function fetchWiki(url: string, signal: AbortSignal) {
  if (!WIKI_HOST.test(url)) return null;
  try {
    return await fetch(url, {
      headers: { Accept: "application/json", "User-Agent": WIKI_UA },
      signal,
    });
  } catch {
    return null;
  }
}

function wikiPages(data: WikiQuery): WikiPage[] {
  const pages = data.query?.pages;
  if (!pages) return [];
  const list = Array.isArray(pages) ? pages : Object.values(pages);
  return list
    .filter(page => page && typeof page === "object")
    .sort((left, right) => (left.index || 99) - (right.index || 99));
}

function isDisambiguation(page: WikiPage) {
  if (page.pageprops && "disambiguation" in page.pageprops) return true;
  return DISAMBIGUATION.test(String(page.extract || ""));
}

function foldText(value: string) {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const IGNORED_WORDS = new Set([
  "el", "la", "los", "las", "un", "una", "unos", "unas", "de", "del", "the", "a", "an", "of",
  "es", "son", "era", "fue", "is", "are", "was", "were", "y", "o", "and", "or", "en", "in", "que", "that",
]);

function contentWords(value: string) {
  return foldText(value).split(" ").filter(word => word && !IGNORED_WORDS.has(word));
}

function baseTitle(title: string) {
  return foldText(title.replace(/\([^)]*\)/g, " "));
}

/**
 * How well a page title matches the topic. Higher is better; 0 means no title match.
 * 100: the title (ignoring a parenthetical) is the topic.
 * 80: the topic is a whole word or phrase inside a longer title ("einstein" -> "Albert Einstein").
 * 61-70: the title is one of the topic words ("cielo es azul" -> "Cielo").
 */
export function titleMatchScore(title: string, topic: string) {
  const base = baseTitle(title);
  const topicWords = contentWords(topic);
  const topicKey = topicWords.join(" ");
  if (!base || !topicKey) return 0;
  const baseWords = base.split(" ").filter(Boolean);
  const baseKey = baseWords.filter(word => !IGNORED_WORDS.has(word)).join(" ");
  if (base === foldText(topic) || baseKey === topicKey) return 100;
  // "einstein" -> "Albert Einstein": only for one-word topics. A multi-word topic found inside a
  // longer title is usually a different subject ("cielo azul" inside an international-day title).
  if (topicWords.length === 1 && (" " + base + " ").includes(" " + topicKey + " ")) return 80;
  if (baseWords.length === 1 && baseWords[0].length >= 3) {
    const position = topicWords.indexOf(baseWords[0]);
    if (position >= 0) return 70 - Math.min(position, 9);
  }
  return 0;
}

function pageUrl(page: WikiPage, lang: "es" | "en", title: string) {
  return page.fullurl && WIKI_HOST.test(page.fullurl)
    ? page.fullurl
    : "https://" + lang + ".wikipedia.org/wiki/" + encodeURIComponent(title.replace(/ /g, "_"));
}

function toHit(page: WikiPage | undefined, lang: "es" | "en"): WikipediaHit | null {
  const extract = page?.extract?.replace(/\s+/g, " ").trim();
  const title = page?.title?.trim();
  if (!page || !extract || !title || isDisambiguation(page)) return null;
  return { title, extract, url: pageUrl(page, lang, title), language: lang };
}

async function readPages(url: URL, signal: AbortSignal) {
  const response = await fetchWiki(url.toString(), signal);
  if (!response?.ok) return [];
  const data = await response.json().catch(() => ({})) as WikiQuery;
  return wikiPages(data);
}

function pageParams(url: URL, extra: Record<string, string>) {
  url.search = new URLSearchParams({
    action: "query",
    prop: "extracts|pageprops|info",
    explaintext: "1",
    redirects: "1",
    inprop: "url",
    format: "json",
    formatversion: "2",
    ...extra,
  }).toString();
}

/** Look the topic up as a page title (following redirects) before falling back to full-text search. */
async function exactWikipediaPage(lang: "es" | "en", topic: string, signal: AbortSignal) {
  const url = new URL("https://" + lang + ".wikipedia.org/w/api.php");
  pageParams(url, { titles: topic, exintro: "1" });
  const pages = await readPages(url, signal);
  const page = pages.find(item => !item.missing);
  return toHit(page, lang);
}

async function searchWikipedia(lang: "es" | "en", topic: string, signal: AbortSignal): Promise<WikipediaHit | null> {
  const url = new URL("https://" + lang + ".wikipedia.org/w/api.php");
  pageParams(url, { generator: "search", gsrsearch: topic, gsrlimit: "8", exintro: "1" });
  const pages = await readPages(url, signal);
  const usable = pages.filter(item => item.extract?.trim() && !isDisambiguation(item));
  let best: WikiPage | undefined;
  let bestScore = 0;
  for (const page of usable) {
    const score = titleMatchScore(page.title || "", topic);
    if (score > bestScore) {
      best = page;
      bestScore = score;
    }
  }
  const page = best || usable[0] || pages.find(item => item.extract?.trim());
  return toHit(page, lang);
}

async function queryWikipedia(lang: "es" | "en", topic: string, signal: AbortSignal): Promise<WikipediaHit | null> {
  const exact = await exactWikipediaPage(lang, topic, signal);
  if (exact) return exact;
  if (signal.aborted) return null;
  return searchWikipedia(lang, topic, signal);
}

async function lookupWithSignal(query: string, language: "es" | "en", signal: AbortSignal) {
  const order: Array<"es" | "en"> = language === "es" ? ["es", "en"] : ["en", "es"];
  for (const lang of order) {
    if (signal.aborted) return null;
    const hit = await queryWikipedia(lang, query, signal);
    if (hit) return hit;
  }
  return null;
}

export async function lookupWikipedia(topic: string, language: "es" | "en"): Promise<WikipediaHit | null> {
  const query = topic.replace(/\s+/g, " ").trim().slice(0, 140);
  if (query.length < 2) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4000);
  try {
    return await lookupWithSignal(query, language, controller.signal);
  } finally {
    clearTimeout(timer);
  }
}

function splitSentences(text: string) {
  return text
    .replace(/[\u200B-\u200D\uFEFF]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .split(/(?<=[.!?])\s+/)
    .map(sentence => sentence.trim())
    .filter(Boolean);
}

/**
 * For "why" questions, quote the sentence from the same Wikipedia article that gives the cause,
 * when the intro does not already contain one. Returns "" when no such sentence exists.
 */
export function pickCauseSentence(fullExtract: string, topic: string, language: "es" | "en") {
  const cause = language === "es"
    ? /\b(porque|debido a|se debe a|a causa de|ya que)\b/i
    : /\b(because|due to|caused by|since)\b/i;
  const words = contentWords(topic).filter(word => word.length >= 3);
  if (!words.length) return "";
  const body = fullExtract.split(/\n==\s*(?:Referencias|References|Bibliograf[ií]a|Bibliography|Enlaces externos|External links|V[eé]ase tambi[eé]n|See also)\s*==/i)[0];
  const sentences = splitSentences(body.replace(/\n=+[^=\n]+=+\n/g, ". ").replace(/\s*\.\s*\./g, "."));
  let best = "";
  let bestScore = 0;
  for (const sentence of sentences) {
    if (sentence.length < 30 || sentence.length > 420) continue;
    if (!cause.test(sentence)) continue;
    if (/\b(archivado|retrieved|isbn|doi)\b/i.test(sentence)) continue;
    const folded = " " + foldText(sentence) + " ";
    const matched = words.filter(word => folded.includes(" " + word + " ")).length;
    if (matched < Math.min(words.length, 2)) continue;
    // Prefer a direct "porque" explanation over historical claims ("X sugirió que ... se debe a").
    const direct = /\b(porque|because)\b/i.test(sentence) ? 6 : 0;
    const historical = /\b(sugiri[oó]|pensaba|cre[ií]a|seg[uú]n|suggested|thought|believed)\b/i.test(sentence) ? 8 : 0;
    const score = matched * 10 + direct - historical - Math.min(sentence.length, 400) / 100;
    if (score > bestScore) {
      best = sentence;
      bestScore = score;
    }
  }
  return best;
}

async function fullExtract(hit: WikipediaHit, signal: AbortSignal) {
  const url = new URL("https://" + hit.language + ".wikipedia.org/w/api.php");
  pageParams(url, { titles: hit.title, exlimit: "1" });
  const pages = await readPages(url, signal);
  return pages[0]?.extract || "";
}

function addressTail(language: "es" | "en", name: string) {
  const who = addressName(name);
  if (language === "es") return who ? who + ", si quieres lo vemos con un ejemplo." : "Si quieres, lo vemos con un ejemplo.";
  return who ? who + ", say if you want an example." : "Say if you want an example.";
}

export function composeWorldAnswer(extract: string, title: string, language: "es" | "en", name: string, maxSentences = 3) {
  const body = splitSentences(extract).slice(0, maxSentences).join(" ");
  const headed = title && !new RegExp(title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i").test(body)
    ? title + ". " + body
    : body;
  const source = language === "es" ? "Fuente: Wikipedia." : "Source: Wikipedia.";
  return (headed + " " + addressTail(language, name) + " " + source).replace(/\s+/g, " ").trim();
}

export async function irisWorldAnswer(question: string, language: "es" | "en", name: string) {
  const topic = extractSearchTopic(question);
  const query = topic.replace(/\s+/g, " ").trim().slice(0, 140);
  if (query.length < 2) return "";
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4000);
  try {
    const hit = await lookupWithSignal(query, language, controller.signal);
    if (!hit) return "";
    if (isWhyQuestion(question)) {
      // Answer the "why" first with the article sentence that states the cause,
      // instead of opening with the general definition of the subject.
      const cause = language === "es" ? /\b(porque|debido a|se debe a|a causa de|ya que)\b/i : /\b(because|due to|caused by|since)\b/i;
      const introSentences = splitSentences(hit.extract);
      const introCause = introSentences.find(sentence => cause.test(sentence) && sentence.length <= 420);
      let sentence = introCause || "";
      if (!sentence && !controller.signal.aborted) {
        const full = await fullExtract(hit, controller.signal);
        sentence = full ? pickCauseSentence(full, topic, language) : "";
      }
      if (sentence) {
        const context = introSentences.find(item => item !== sentence);
        return composeWorldAnswer(context ? sentence + " " + context : sentence, hit.title, language, name, 2);
      }
    }
    return composeWorldAnswer(hit.extract, hit.title, language, name);
  } finally {
    clearTimeout(timer);
  }
}
