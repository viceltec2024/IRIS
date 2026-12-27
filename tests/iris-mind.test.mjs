import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { irisMindAnswer } from "../lib/iris-mind.ts";
import { composeWorldAnswer, irisWorldAnswer, titleMatchScore } from "../lib/iris-world-knowledge.ts";
import { addressName, extractSearchTopic, isConversationStart, isIdentityQuestion, isSocQuestion, tryEvaluateMath } from "../lib/iris-query.ts";

const base = {
  language: "es",
  userName: "Ezephian",
  section: "operations",
  devices: [],
  alerts: [],
  agents: [],
  wallet: { connected: false, address: "" },
};

test("Ask IRIS uses the local mind when OpenAI is not configured", () => {
  const ask = readFileSync(new URL("../lib/iris-ask.ts", import.meta.url), "utf8");
  const agent = readFileSync(new URL("../app/api/agent/run/route.ts", import.meta.url), "utf8");
  assert.match(ask, /irisMindAnswer/);
  assert.doesNotMatch(ask, /localIrisAnswer\(/);
  assert.match(agent, /resolveIrisAsk/);
});

test("Ask IRIS names itself instead of dumping SOC status", async () => {
  assert.equal(isIdentityQuestion("quién eres"), true);
  const result = await irisMindAnswer({ ...base, question: "quién eres" });
  assert.equal(result.source, "local");
  assert.match(result.answer, /Soy IRIS/);
  assert.doesNotMatch(result.answer, /0 dispositivo/);
});

test("Ask IRIS talks when the user wants a conversation", async () => {
  assert.equal(isConversationStart("hola, quiero hablar contigo"), true);
  const result = await irisMindAnswer({ ...base, question: "hola, quiero hablar contigo" });
  assert.equal(result.source, "local");
  assert.match(result.answer, /Hola, Ezephian|Estoy conectada/i);
  assert.doesNotMatch(result.answer, /Karol|canci[oó]n|Contigo/i);
});

test("Ask IRIS evaluates simple math locally", async () => {
  assert.equal(tryEvaluateMath("cuánto es 12*8", "es"), "El resultado es 96.");
  const result = await irisMindAnswer({ ...base, question: "cuánto es 12*8" });
  assert.equal(result.source, "local");
  assert.match(result.answer, /96/);
});

test("Ask IRIS extracts a world-knowledge topic", () => {
  assert.equal(extractSearchTopic("¿qué es la fotosíntesis?"), "fotosíntesis");
  assert.equal(extractSearchTopic("para qué sirve el firewall"), "firewall");
  assert.equal(extractSearchTopic("cuentame de Einstein"), "Einstein");
  assert.match(composeWorldAnswer("Las plantas convierten luz en energía.", "Fotosíntesis", "es", "Ezephian"), /plantas/i);
  assert.match(composeWorldAnswer("Las plantas convierten luz en energía.", "Fotosíntesis", "es", "Ezephian"), /Wikipedia/i);
  assert.doesNotMatch(composeWorldAnswer("Las plantas convierten luz en energía.", "Fotosíntesis", "es", "Ezephian"), /Eso es lo esencial/i);
});

test("Ask IRIS answers general questions from public knowledge", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = String(input);
    assert.match(url, /^https:\/\/es\.wikipedia\.org\/w\/api\.php/);
    return new Response(JSON.stringify({
      query: {
        pages: [{
          title: "Fotosíntesis",
          extract: "La fotosíntesis es el proceso por el cual las plantas convierten luz en energía química.",
          index: 1,
          fullurl: "https://es.wikipedia.org/wiki/Fotos%C3%ADntesis",
        }],
      },
    }), { status: 200 });
  };
  try {
    const wiki = await irisWorldAnswer("qué es la fotosíntesis", "es", "Ezephian");
    assert.match(wiki, /fotosíntesis/i);
    const result = await irisMindAnswer({ ...base, question: "qué es la fotosíntesis" });
    assert.equal(result.source, "world");
    assert.match(result.answer, /plantas/i);
    assert.match(result.answer, /Wikipedia/i);
  } finally {
    globalThis.fetch = original;
  }
});

test("Ask IRIS skips Wikipedia disambiguation pages", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({
    query: {
      pages: [
        { title: "Marte", extract: "Marte puede referirse a: Marte (planeta).", index: 1, pageprops: { disambiguation: "" } },
        { title: "Marte (planeta)", extract: "Marte es el cuarto planeta del sistema solar.", index: 2, fullurl: "https://es.wikipedia.org/wiki/Marte_(planeta)" },
      ],
    },
  }), { status: 200 });
  try {
    const result = await irisMindAnswer({ ...base, question: "explícame Marte" });
    assert.equal(result.source, "world");
    assert.match(result.answer, /cuarto planeta/i);
    assert.doesNotMatch(result.answer, /puede referirse/i);
  } finally {
    globalThis.fetch = original;
  }
});

test("Ask IRIS stops waiting on hung world knowledge", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = (_input, init) => new Promise((_resolve, reject) => {
    init?.signal?.addEventListener("abort", () => reject(Object.assign(new Error("Aborted"), { name: "AbortError" })));
  });
  const started = Date.now();
  try {
    const result = await irisMindAnswer({ ...base, question: "cuéntame algo de marte" });
    assert.equal(result.source, "local");
    assert.match(result.answer, /Ezephian|marte/i);
    assert.ok(Date.now() - started < 5000);
  } finally {
    globalThis.fetch = original;
  }
});

test("Ask IRIS answers live Mac questions instead of Wikipedia", async () => {
  assert.equal(isSocQuestion("cómo está mi mac"), true);
  const original = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ title: "Mac", extract: "Karol G Contigo" }), { status: 200 });
  try {
    const result = await irisMindAnswer({
      ...base,
      question: "cómo está mi mac",
      devices: [{
        id: "mac-1",
        name: "My Mac",
        platform: "macOS",
        status: "ONLINE",
        risk: "LOW",
        lastSeenAt: new Date().toISOString(),
        telemetry: { hostname: "MacBookAir", firewallEnabled: true, fileVaultEnabled: true },
      }],
    });
    assert.equal(result.source, "local");
    assert.match(result.answer, /ONLINE/i);
    assert.match(result.answer, /My Mac|MacBookAir/);
    assert.doesNotMatch(result.answer, /Karol|Contigo/i);
  } finally {
    globalThis.fetch = original;
  }
});

test("Ask IRIS treats stop and para as halt, not Wikipedia", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ title: "Para", extract: "Para puede referirse a un prefijo." }), { status: 200 });
  try {
    const result = await irisMindAnswer({ ...base, question: "para" });
    assert.equal(result.source, "local");
    assert.match(result.answer, /Paré|seguir/i);
    assert.doesNotMatch(result.answer, /prefijo|Wikipedia|hidrocarburo/i);
    const stop = await irisMindAnswer({ ...base, question: "stop" });
    assert.match(stop.answer, /Paré|Stopped/i);
  } finally {
    globalThis.fetch = original;
  }
});

test("Ask IRIS routes alerts, system review, and follow-ups to the live stack", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ title: "Alerta tsunamis", extract: "Una alerta de tsunami." }), { status: 200 });
  const live = {
    ...base,
    devices: [{
      id: "mac-1",
      name: "My Mac",
      platform: "macOS",
      status: "ONLINE",
      risk: "MEDIUM",
      lastSeenAt: new Date().toISOString(),
      telemetry: { hostname: "MacBookAir", firewallEnabled: false, fileVaultEnabled: true },
    }],
    alerts: [{ deviceId: "mac-1", code: "FIREWALL_DISABLED", severity: "MEDIUM", status: "NEW" }],
  };
  try {
    assert.equal(isSocQuestion("qué alertas hay"), true);
    assert.equal(isSocQuestion("revisa el sistema"), true);
    assert.equal(isSocQuestion("dime el estado"), true);
    assert.equal(isSocQuestion("Usa la herramienta get_security_overview y dime el estado de seguridad de IRIS."), true);
    assert.equal(isSocQuestion("Revisa el overview de seguridad ahora."), true);
    assert.equal(isSocQuestion("el sistema solar"), false);
    assert.equal(isSocQuestion("para qué sirve el firewall"), false);
    assert.equal(isSocQuestion("está el firewall"), true);
    const alerts = await irisMindAnswer({ ...live, question: "qué alertas hay" });
    assert.equal(alerts.source, "local");
    assert.match(alerts.answer, /FIREWALL DISABLED|firewall/i);
    assert.doesNotMatch(alerts.answer, /tsunami/i);
    const review = await irisMindAnswer({ ...live, question: "revisa el sistema" });
    assert.equal(review.source, "local");
    assert.match(review.answer, /My Mac|MacBookAir|ONLINE/i);
    const status = await irisMindAnswer({ ...live, question: "dime el estado" });
    assert.equal(status.source, "local");
    assert.match(status.answer, /dispositivo|ONLINE|My Mac/i);
    const next = await irisMindAnswer({ ...live, question: "y ahora qué hago" });
    assert.equal(next.source, "local");
    assert.match(next.answer, /FIREWALL|firewall|aprueba/i);
    assert.doesNotMatch(next.answer, /tsunami|telenovela|Ahora qu[eé] hago/i);
  } finally {
    globalThis.fetch = original;
  }
});

test("Ask IRIS explains firewall instead of dumping live Mac status", async () => {
  const result = await irisMindAnswer({
    ...base,
    question: "para qué sirve el firewall",
    devices: [{
      id: "mac-1",
      name: "My Mac",
      platform: "macOS",
      status: "ONLINE",
      risk: "LOW",
      lastSeenAt: new Date().toISOString(),
      telemetry: { hostname: "MacBookAir", firewallEnabled: true },
    }],
  });
  assert.equal(result.source, "local");
  assert.match(result.answer, /barrera|conexiones/i);
  assert.doesNotMatch(result.answer, /ONLINE/);
});

test("Ask IRIS uses the selected incident when asked about it", async () => {
  const result = await irisMindAnswer({
    ...base,
    question: "este incidente",
    incident: {
      id: "IR-2001",
      title: "Firewall apagado",
      subject: "My Mac",
      severity: "Medium",
      status: "Open",
      source: "agent",
      evidence: ["firewallEnabled=false"],
      recommendation: "Aprueba ENABLE FIREWALL.",
    },
  });
  assert.equal(result.source, "local");
  assert.match(result.answer, /IR-2001/);
  assert.match(result.answer, /Aprueba ENABLE FIREWALL/);
});

test("Ask IRIS routes agent-creation requests to IRIS Creator", async () => {
  const result = await irisMindAnswer({
    ...base,
    question: "IRIS, crea una inteligencia artificial especializada en administrar mi tienda Pet Grooming Store",
  });
  assert.equal(result.source, "local");
  assert.match(result.answer, /IRIS Creator/);
  assert.match(result.answer, /Pet Grooming Store|Guardian|aprobaci[oó]n/i);
});

const wikipediaLeadIns = [
  "háblame de wikipedia",
  "hablame de wikipedia",
  "qué sabes de wikipedia",
  "busca wikipedia",
  "información de wikipedia",
  "wikipedia por favor",
];

test("Ask IRIS strips conversational lead-ins before searching Wikipedia", () => {
  for (const question of wikipediaLeadIns) assert.equal(extractSearchTopic(question), "wikipedia", question);
  assert.equal(extractSearchTopic("háblame de la luna"), "luna");
  assert.equal(extractSearchTopic("por qué el cielo es azul"), "cielo es azul");
  assert.equal(extractSearchTopic("qué es wikipedia"), "wikipedia");
  assert.equal(extractSearchTopic("de wikipedia"), "wikipedia");
  assert.equal(extractSearchTopic("IRIS, ¿puedes decirme qué es la gravedad?"), "gravedad");
  assert.equal(extractSearchTopic("tell me about the moon please"), "moon");
  assert.equal(extractSearchTopic("what do you know about mars"), "mars");
  assert.equal(isConversationStart("háblame de wikipedia"), false);
  assert.equal(isConversationStart("háblame de la luna"), false);
  assert.equal(isConversationStart("hola, quiero hablar contigo"), true);
  assert.equal(isConversationStart("háblame"), true);
});

test("Ask IRIS prefers the Wikipedia page whose title matches the topic", () => {
  assert.equal(titleMatchScore("Luna", "luna"), 100);
  assert.equal(titleMatchScore("Luna (álbum de Ana Gabriel)", "luna"), 100);
  assert.ok(titleMatchScore("Cielo", "cielo es azul") > titleMatchScore("Día Internacional del Aire Limpio por un cielo azul", "cielo es azul"));
  assert.ok(titleMatchScore("Albert Einstein", "einstein") > 0);
  assert.equal(titleMatchScore("Celeste (color)", "cielo es azul"), 0);
});

function wikiJson(pages) {
  return new Response(JSON.stringify({ query: { pages } }), { status: 200 });
}

test("Ask IRIS answers the bad Wikipedia phrasings with the matching article", async () => {
  const original = globalThis.fetch;
  const searches = [];
  globalThis.fetch = async (input) => {
    const url = new URL(String(input));
    assert.equal(url.hostname, "es.wikipedia.org");
    const titles = url.searchParams.get("titles");
    if (titles !== null) {
      const key = titles.toLocaleLowerCase();
      if (key === "wikipedia") return wikiJson([{ title: "Wikipedia", extract: "Wikipedia es una enciclopedia libre, políglota y editada de manera colaborativa.", index: 1 }]);
      if (key === "luna") return wikiJson([{ title: "Luna", extract: "La Luna es el único satélite natural de la Tierra.", index: 1 }]);
      if (key === "cielo") return wikiJson([{ title: "Cielo", extract: "Cielo se define a menudo como el espacio en el que se mueven los astros. El cielo diurno aparece azul porque las moléculas de aire dispersan longitudes de onda más cortas de luz solar.", index: 1 }]);
      return wikiJson([{ title: titles, missing: true }]);
    }
    const search = url.searchParams.get("gsrsearch") || "";
    searches.push(search);
    if (search === "cielo es azul") {
      return wikiJson([
        { title: "Celeste (color)", extract: "El celeste es un color azul-cian semiclaro.", index: 1 },
        { title: "Día Internacional del Aire Limpio por un cielo azul", extract: "El Día Internacional del Aire Limpio por un cielo azul es una jornada internacional.", index: 2 },
        { title: "Cielo", extract: "Cielo se define a menudo como el espacio en el que se mueven los astros.", index: 3 },
      ]);
    }
    return wikiJson([{ title: "Háblame de ti (película)", extract: "Háblame de ti es una película mexicana.", index: 1 }]);
  };
  try {
    for (const question of [...wikipediaLeadIns, "qué es wikipedia", "de wikipedia"]) {
      const result = await irisMindAnswer({ ...base, userName: "owner@iris.local", question });
      assert.equal(result.source, "world", question);
      assert.match(result.answer, /^Wikipedia es una enciclopedia libre/, question);
      assert.match(result.answer, /Fuente: Wikipedia\./, question);
      assert.doesNotMatch(result.answer, /película|owner/i, question);
    }
    const moon = await irisMindAnswer({ ...base, userName: "owner@iris.local", question: "háblame de la luna" });
    assert.equal(moon.source, "world");
    assert.match(moon.answer, /^La Luna es el único satélite natural de la Tierra\./);
    assert.doesNotMatch(moon.answer, /Ana Gabriel|Hola/);
    const sky = await irisMindAnswer({ ...base, userName: "owner@iris.local", question: "por qué el cielo es azul" });
    assert.equal(sky.source, "world");
    assert.match(sky.answer, /azul porque las moléculas de aire/);
    assert.doesNotMatch(sky.answer, /celeste es un color|jornada internacional/i);
    assert.ok(searches.includes("cielo es azul"));
  } finally {
    globalThis.fetch = original;
  }
});

test("Ask IRIS does not call the person owner when the name is a role or email local-part", () => {
  assert.equal(addressName("owner@iris.local"), "");
  assert.equal(addressName("owner"), "");
  assert.equal(addressName("Ezephian"), "Ezephian");
  const anonymous = composeWorldAnswer("Wikipedia es una enciclopedia libre.", "Wikipedia", "es", "owner");
  assert.doesNotMatch(anonymous, /owner/i);
  assert.match(anonymous, /Si quieres, lo vemos con un ejemplo\. Fuente: Wikipedia\./);
  assert.match(composeWorldAnswer("Wikipedia es una enciclopedia libre.", "Wikipedia", "en", "owner@iris.local"), /Say if you want an example\. Source: Wikipedia\./);
  assert.match(composeWorldAnswer("Wikipedia es una enciclopedia libre.", "Wikipedia", "es", "Ezephian"), /Ezephian, si quieres lo vemos con un ejemplo\./);
});
