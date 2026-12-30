import { buildPushPayload } from "@block65/webcrypto-web-push";

const PRIORITIES = new Set(["Critical", "High", "Medium", "Low"]);
const MONTHLY_SEARCH_CAP = 900;

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }
  });
}
function clean(value) { return String(value ?? "").replace(/\s+/g, " ").trim(); }
function splitLines(value) { return String(value || "").split(/[,\n]/).map(x => x.trim()).filter(Boolean); }
async function hashText(value) {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, "0")).join("");
}
function topicView(t) {
  return { id: t.id, name: t.name, query: t.query, languages: t.languages, domains: t.domains, exclusions: t.exclusions, priority: t.priority, active: !!t.active };
}
function auth(request, env) {
  const expected = env.IIM_ACCESS_TOKEN || "";
  const actual = request.headers.get("X-IIM-Token") || "";
  return !!expected && actual.length === expected.length && actual === expected;
}
function requireAuth(request, env) {
  if (!auth(request, env)) return json({ error: "Unauthorized" }, 401);
  return null;
}
async function parseBody(request) {
  try { return await request.json(); } catch { return null; }
}
function validTopic(body) {
  return body && typeof body.name === "string" && body.name.trim().length >= 2 &&
    typeof body.query === "string" && body.query.trim().length >= 3;
}
async function getTopics(env, activeOnly = false) {
  const sql = activeOnly
    ? "SELECT * FROM topics WHERE active = 1 ORDER BY id"
    : "SELECT * FROM topics ORDER BY created_at DESC";
  const result = await env.DB.prepare(sql).all();
  return result.results || [];
}
function terms(text) {
  const stop = new Set(["about","after","before","from","with","that","this","into","over","under","для","при","как","или","это","что","the","and","for","are","was","were","на","по","из","все","новый","новая","новые","search","find","news","recent","information"]);
  return [...new Set((String(text).toLowerCase().match(/[\p{L}\p{N}-]{3,}/gu) || []).filter(w => !stop.has(w)))];
}
function matchesTopic(topic, result) {
  const title = clean(result.title);
  const content = clean(result.content);
  const url = String(result.url || "");
  const hay = (title + " " + content + " " + url).toLowerCase();
  const words = terms(topic.query);
  if (!words.length) return null;
  const matched = words.filter(w => hay.includes(w));
  const ratio = matched.length / words.length;
  const providerScore = Number(result.score || 0);
  if (!matched.length || (words.length >= 4 && ratio < 0.15)) return null;
  let host = "";
  try { host = new URL(url).hostname.toLowerCase(); } catch { return null; }
  const include = splitLines(topic.domains).map(x => x.toLowerCase().replace(/^https?:\/\//, ""));
  if (include.length && !include.some(d => host === d || host.endsWith("." + d))) return null;
  const excludes = splitLines(topic.exclusions).map(x => x.toLowerCase());
  if (excludes.some(x => (hay + " " + url.toLowerCase()).includes(x))) return null;
  const score = Math.max(0, Math.min(1, providerScore * 0.65 + ratio * 0.35));
  if (score < 0.25) return null;
  const urgent = /urgent|critical|emergency|recall|ban|accident|incident|обязательн|срочн|авари|запрет|отзыв/i.test(title + " " + content);
  const severity = urgent ? (topic.priority === "Critical" ? "Critical" : "High") : topic.priority;
  return { host, score, severity, summary: content.slice(0, 700) || "Найдена публикация, совпадающая с поисковым профилем." };
}
async function sendPush(env, payload) {
  const publicKey = env.VAPID_PUBLIC_KEY;
  const privateKey = env.VAPID_PRIVATE_KEY;
  if (!publicKey || !privateKey) return 0;
  const rows = await env.DB.prepare("SELECT endpoint, subscription_json FROM push_subscriptions LIMIT 1").all();
  let sent = 0;
  for (const row of rows.results || []) {
    try {
      const subscription = JSON.parse(row.subscription_json);
      const pushRequest = await buildPushPayload(
        { data: JSON.stringify(payload), options: { ttl: 3600 } },
        subscription,
        { subject: env.VAPID_SUBJECT || "mailto:admin@example.com", publicKey, privateKey }
      );
      const response = await fetch(subscription.endpoint, pushRequest);
      if (response.ok) sent++;
      else if (response.status === 404 || response.status === 410) {
        await env.DB.prepare("DELETE FROM push_subscriptions WHERE endpoint = ?").bind(row.endpoint).run();
      }
    } catch (error) {
      console.error("Push delivery failed", error?.message || error);
    }
  }
  return sent;
}
async function doSearch(env) {
  const topics = await getTopics(env, true);
  if (!topics.length) return { added: 0, skipped: "no_active_topics" };
  if (topics.length > 20) return { added: 0, skipped: "free_mode_limit_20_active_topics" };
  if (!env.TAVILY_API_KEY) throw new Error("TAVILY_API_KEY is not configured");
  const state = await env.DB.prepare("SELECT next_topic_offset FROM monitor_state WHERE id=1").first();
  const start = Number(state?.next_topic_offset || 0) % topics.length;
  const batchSize = Math.min(5, topics.length - start);
  const batch = topics.slice(start, start + batchSize);
  const nextOffset = start + batchSize >= topics.length ? 0 : start + batchSize;
  const month = new Date().toISOString().slice(0, 7);
  const usage = await env.DB.prepare("SELECT search_calls FROM monthly_usage WHERE month_key = ?").bind(month).first();
  if ((usage?.search_calls || 0) >= MONTHLY_SEARCH_CAP) return { added: 0, skipped: "monthly_free_quota_guard" };

  const queryParts = batch.map(t => "(" + clean(t.query).slice(0, 45) + ")");
  const languages = [...new Set(batch.flatMap(t => splitLines(t.languages)))].slice(0, 4);
  const query = "Find recent public web pages about: " + queryParts.join(" OR ") +
    (languages.length ? ". Languages: " + languages.join(", ") : "");
  const response = await fetch("https://api.tavily.com/search", {
    method: "POST",
    headers: { "Authorization": "Bearer " + env.TAVILY_API_KEY, "Content-Type": "application/json" },
    body: JSON.stringify({ query, search_depth: "basic", topic: "general", time_range: "day", max_results: 20, include_answer: false, include_raw_content: false, include_usage: true })
  });
  if (!response.ok) throw new Error("Tavily search failed: HTTP " + response.status);
  const data = await response.json();
  const credits = Number(data.usage?.credits ?? 1);
  if (credits < 1 || credits > 5) throw new Error("Unexpected Tavily credit usage: " + credits);
  await env.DB.prepare("INSERT INTO monthly_usage (month_key, search_calls) VALUES (?, ?) ON CONFLICT(month_key) DO UPDATE SET search_calls = search_calls + excluded.search_calls").bind(month, credits).run();

  let added = 0;
  const notifications = [];
  for (const result of (data.results || [])) {
    for (const topic of batch) {
      const match = matchesTopic(topic, result);
      if (!match) continue;
      const url = String(result.url || "").split("#")[0].replace(/\/$/, "");
      const title = clean(result.title) || "Untitled publication";
      const eventText = title + " " + clean(result.content);
      const maritime = classifyMaritime(eventText);
      const digest = await hashText(url);
      const eventDate = extractEventDate(eventText) || String(result.published_date || "").slice(0, 10);
      const eventWords = terms(eventText).filter(w => !terms(topic.query).includes(w)).slice(0, 24).sort();
      const eventKey = await hashText([maritime.category, eventDate, ...eventWords.slice(0, 12)].join("|").slice(0, 600));
      const summary = clean(result.content).slice(0, 4000) || "Провайдер не вернул текстовый фрагмент.";
      const inserted = await env.DB.prepare(
        "INSERT OR IGNORE INTO items (topic_id,title,url,source,summary,language,relevance,severity,url_hash,event_key,incident_type) VALUES (?,?,?,?,?,?,?,?,?,?,?)"
      ).bind(topic.id, title, url, match.host, summary, "", match.score, match.severity, digest, eventKey, maritime.category).run();
      if (inserted.meta?.changes) {
        added++;
        notifications.push({ title, topic: topic.name, severity: match.severity, url, category: maritime.category });
      }
    }
  }
  await env.DB.prepare("UPDATE monitor_state SET next_topic_offset=? WHERE id=1").bind(nextOffset).run();
  if (notifications.length) {
    const first = notifications[0];
    await sendPush(env, {
      title: "IIM: новые морские события — " + notifications.length,
      body: first.topic + " · " + (first.category || "maritime") + ": " + first.title.slice(0, 100),
      url: first.url
    });
  }
  return { added, active_topics: topics.length, topics_scanned: batch.map(t => t.name), next_batch_offset: nextOffset, results: (data.results || []).length, credits };
}

const MARITIME_TYPES = [
  ["collision", /collision|allision|столкнов|наезд на судно/i],
  ["grounding", /grounding|grounded|ran aground|посадк[аи] на мель|сел[оа]? на мель/i],
  ["fire", /\bfire\b|engine.?room fire|пожар|возгорание/i],
  ["explosion", /explosion|взрыв/i],
  ["sinking", /sank|sinking|capsiz|founder|затонул|опрокинул/i],
  ["flooding", /flooding|water ingress|затоплен|поступление воды/i],
  ["machinery_failure", /engine failure|blackout|loss of propulsion|steering failure|отказ двигател|потеря хода|отказ рул/i],
  ["cargo_loss", /container loss|lost containers|cargo overboard|потеря контейнер|груз за борт/i],
  ["pollution", /oil spill|pollution|chemical leak|разлив нефти|загрязнен|утечка хим/i],
  ["person_overboard", /man overboard|person overboard|человек за борт/i],
  ["injury_fatality", /fatalit|killed|dead|injur|casualt|погиб|смерт|пострада|травм/i],
  ["security_attack", /drone attack|missile attack|mine attack|armed attack|piracy|seizure|атака беспилот|ракетн.*атак|минн.*атак|захват судна|пиратств/i],
  ["investigation", /investigation|safety bulletin|расследован|отч[её]т.*авари/i]
];
const MARITIME_INCIDENT_RE = /collision|allision|grounding|aground|fire|explosion|sinking|capsiz|flooding|machinery|blackout|propulsion|container loss|oil spill|pollution|overboard|injur|fatalit|столкнов|мель|пожар|взрыв|затон|опрокин|затоплен|отказ двигател|потеря хода|потеря контейнер|разлив|загрязнен|за борт|погиб|пострада|травм/i;
const MARITIME_SECURITY_RE = /drone|missile|mine|armed attack|piracy|seizure|military|беспилот|ракета|мина|военн|пират|захват/i;
function classifyMaritime(text) {
  const types = MARITIME_TYPES.filter(([, re]) => re.test(text)).map(([type]) => type);
  const security = types.includes("security_attack");
  const accident = MARITIME_INCIDENT_RE.test(text);
  const category = security && accident ? "mixed" : security ? "security" : accident ? "accident" : types.includes("investigation") ? "investigation" : "other";
  return { category, types };
}
function extractEventDate(text) {
  const iso = text.match(/\b(20\d{2})[-/](0?[1-9]|1[0-2])[-/](0?[1-9]|[12]\d|3[01])\b/);
  if (iso) return iso[0];
  const dmy = text.match(/\b(0?[1-9]|[12]\d|3[01])[./-](0?[1-9]|1[0-2])[./-](20\d{2})\b/);
  return dmy ? dmy[0] : null;
}
function extractVessel(text) {
  const patterns = [/\b(MV|M\/V|MT|M\/T|MS|M\/S|FV)\s+([A-Z0-9][A-Z0-9 .'-]{2,45})/i, /\b(the vessel|ship)\s+([A-Z0-9][A-Z0-9 .'-]{2,35})/i];
  for (const re of patterns) { const m = text.match(re); if (m) return clean(m[0]).slice(0, 65); }
  return null;
}
function extractLocation(text) {
  const m = text.match(/\b(?:off|near|at|in|outside|approaching|у берегов|в районе|около|в порту)\s+([A-ZА-ЯЁ][\p{L}\p{M}' -]{2,45})/u);
  return m ? clean(m[1]).split(/[,.!?;:]/)[0].slice(0, 55) : null;
}

function analyzeItem(item) {
  const title = clean(item.title || "");
  const text = clean(item.summary || "");
  const full = title + ". " + text;
  const maritime = classifyMaritime(full);
  const queryWords = terms(item.topic_query || "");
  const sentences = text.split(/(?<=[.!?])\s+/u).map(clean).filter(x => x.length > 25);
  const ranked = sentences.map((sentence, index) => {
    const lower = sentence.toLowerCase();
    const hits = queryWords.filter(w => lower.includes(w)).length;
    const marineSignal = MARITIME_INCIDENT_RE.test(sentence) || MARITIME_SECURITY_RE.test(sentence) || /vessel|ship|tanker|cargo|судн|танкер|контейнеровоз/i.test(sentence);
    return { sentence, index, score: hits * 2 + (marineSignal ? 4 : 0) - index * 0.01, marineSignal };
  }).sort((a, b) => b.score - a.score);
  const chosen = ranked.filter(x => x.marineSignal).slice(0, 3).sort((a, b) => a.index - b.index);
  let brief = chosen.map(x => x.sentence).join(" ");
  if (!brief) brief = text.slice(0, 560) || "Недостаточно текста из поисковой выдачи для содержательной справки. Откройте первоисточник.";
  if (brief.length > 560) brief = brief.slice(0, 557).replace(/\s+\S*$/, "") + "…";
  const articleSentences = text.split(/(?<=[.!?])\s+/u).map(clean).filter(x => x.length > 35);
  const articleSummary = articleSentences.slice(0, 7).join(" ").slice(0, 1500);
  const numericFacts = articleSentences.filter(x => /\d|\b(one|two|three|four|five|six|seven|eight|nine|ten|hundred|thousand|million)\b/i.test(x)).slice(0, 6).map(x => x.slice(0, 260));
  const relevance = Number(item.relevance || 0);
  // A keyword-only class must not override a low topic relevance score.
  const incidentSignal = maritime.category === "accident" || maritime.category === "security" || maritime.category === "mixed";
  const recommendation = relevance >= 0.62 && incidentSignal
    ? "Изучить"
    : relevance >= 0.25 || incidentSignal || maritime.category === "investigation"
      ? "Проверить"
      : "Наблюдать";
  const reasons = ["Совпадение с профилем " + Math.round(relevance * 100) + "%", "класс: " + maritime.category];
  const typeNames = { collision:"столкновение", grounding:"посадка на мель", fire:"пожар", explosion:"взрыв", sinking:"затопление / гибель судна", flooding:"затопление", machinery_failure:"отказ механизмов", cargo_loss:"потеря груза", pollution:"загрязнение", person_overboard:"человек за бортом", injury_fatality:"пострадавшие / погибшие", security_attack:"атака / угроза безопасности", investigation:"расследование" };
  if (maritime.types.length) reasons.push("признаки: " + maritime.types.map(t => typeNames[t] || t).join(", "));
  reasons.push("оценка выполнена по заголовку и фрагменту выдачи");
  return {
    brief, article_summary: articleSummary, numeric_facts: numericFacts,
    recommendation, decision: recommendation === "Изучить" ? "review" : recommendation === "Проверить" ? "check" : "monitor",
    reason: reasons.join("; ") + ".", relevance: Math.round(relevance * 100), topic_priority: item.severity || "Low",
    maritime: { category: maritime.category, incident_types: maritime.types, event_date: extractEventDate(full), vessel: extractVessel(full), location: extractLocation(full) },
    confidence: chosen.length && maritime.category !== "other" ? "medium" : "low",
    confidence_note: "Классификация основана только на заголовке и фрагменте поисковой выдачи; первоисточник автоматически не проверялся.",
    assessment_type: "extractive_rule_based"
  };
}

function safeArticleUrl(value) {
  let u;
  try { u = new URL(value); } catch { return null; }
  if (!["http:", "https:"].includes(u.protocol) || u.username || u.password) return null;
  const host = u.hostname.toLowerCase();
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") ||
      /^127\./.test(host) || /^10\./.test(host) || /^192\.168\./.test(host) ||
      /^169\.254\./.test(host) || /^\[?(::1|fc|fd|fe80):?/i.test(host) ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host)) return null;
  return u;
}
async function extractArticle(url) {
  const target = safeArticleUrl(url);
  if (!target) throw new Error("Недопустимый адрес первоисточника.");
  let current = target;
  let response;
  for (let hop = 0; hop < 4; hop++) {
    response = await fetch(current.toString(), {
      headers: {
        "User-Agent": "Mozilla/5.0 (compatible; IIM-ArticleReader/1.0; +https://search.g5syzd8vwg.workers.dev)",
        "Accept": "text/html,application/xhtml+xml"
      },
      redirect: "manual",
      signal: AbortSignal.timeout(10000)
    });
    if (![301, 302, 303, 307, 308].includes(response.status)) break;
    const location = response.headers.get("location");
    if (!location || hop === 3) throw new Error("Слишком много перенаправлений первоисточника.");
    current = safeArticleUrl(new URL(location, current).toString());
    if (!current) throw new Error("Перенаправление ведёт на недопустимый адрес.");
  }
  if (!response || !response.ok) throw new Error("Первоисточник вернул HTTP " + (response?.status || "неизвестно") + ".");
  const contentType = response.headers.get("content-type") || "";
  if (!/text\/html|application\/xhtml\+xml/i.test(contentType)) throw new Error("Первоисточник не отдаёт HTML-статью.");
  const length = Number(response.headers.get("content-length") || 0);
  if (length > 2_500_000) throw new Error("Статья слишком большая для автоматического извлечения.");
  let title = "", description = "", articleText = "", bodyText = "";
  let depth = 0;
  const capture = {
    element(element) {
      depth++;
      element.onEndTag(() => { depth = Math.max(0, depth - 1); });
    },
    text(text) {
      if (depth > 0 && articleText.length < 50000) articleText += text.text + " ";
    }
  };
  const metadata = new HTMLRewriter()
    .on("title", { text(t) { title += t.text; } })
    .on('meta[property="og:title"], meta[name="twitter:title"]', { element(e) { title ||= e.getAttribute("content") || ""; } })
    .on('meta[name="description"], meta[property="og:description"]', { element(e) { description ||= e.getAttribute("content") || ""; } })
    .on("script,style,noscript,svg,nav,footer,header,aside,form,iframe", { element(e) { e.remove(); } })
    .on("article, [itemprop='articleBody'], main, .article-body, .article-content, .post-content, .entry-content", capture)
    .on("body", { text(t) { if (bodyText.length < 50000) bodyText += t.text + " "; } });
  await metadata.transform(response).text();
  const normalize = value => clean(value.replace(/[\u00a0\u200b]/g, " ").replace(/\s+([,.!?;:])/g, "$1"));
  const sanitizeArticleText = value => {
    const stripped = value
      .replace(/<script\\b[^>]*>[\\s\\S]*?<\\/script>/gi, " ")
      .replace(/<style\\b[^>]*>[\\s\\S]*?<\\/style>/gi, " ")
      .replace(/(?:window\\.)?dfpSlots\\b[\\s\\S]{0,3000}?(?=\\s{2,}|$)/gi, " ")
      .replace(/(?:_tmr\\.push|tnsCounter|liveInternetCounter|top100\\.js|counter\\.js|adfox_[\\w-]*|ym\\(\\d+|gtag\\(|google-analytics|googletag\\.|yaCounter|vplayer|site_id|primis player|NoVideo|ibmedia_device)[\\s\\S]{0,1200}?(?=\\s{2,}|$)/gi, " ")
      .replace(/(?:https?:)?\\/\\/(?:top-fwz1\\.mail\\.ru|www\\.tns-counter\\.ru|mc\\.yandex\\.ru|st\\.top100\\.ru)\\/[\\w./?=&%-]*/gi, " ");
    const codeMarkers = /(?:\\b(?:function|var|let|const)\\s+[\\w$]*\\s*\\(?|document\\.|window\\.|navigator\\.|getElementById|createElement|addEventListener|insertBefore|\.push\\(|=>|\\$\\(\\s*['"]|type\\s*:\\s*['"]pageView|start:\\s*\\(new Date\\(\\)\\))/i;
    return stripped
      .split(/(?<=[.!?])\\s+|(?<=;)\\s+|\\s{2,}/u)
      .map(part => part.trim())
      .filter(part => {
        if (part.length < 35 || codeMarkers.test(part)) return false;
        const symbols = (part.match(/[{}=<>;\\[\\]$]/g) || []).length;
        const words = part.match(/[\\p{L}\\p{N}]{2,}/gu) || [];
        if (symbols / Math.max(1, part.length) > 0.025 || words.length < 6) return false;
        if (/^(?:поделиться|продолжить|читать далее|реклама|войти|регистрация)\\b/i.test(part)) return false;
        return true;
      })
      .join(" ")
      .replace(/\\s+/g, " ")
      .trim();
  };
  articleText = sanitizeArticleText(normalize(articleText));
  bodyText = sanitizeArticleText(normalize(bodyText));
  const text = (articleText.length >= 350 ? articleText : bodyText).slice(0, 18000);
  if (text.length < 180) throw new Error("Не удалось извлечь текст статьи: сайт может блокировать автоматическое чтение или отдавать только краткий фрагмент.");
  return { title: clean(title).slice(0, 300), description: clean(description).slice(0, 700), text, source_url: current.toString() };
}

async function handleApi(request, env) {
  const url = new URL(request.url);
  const path = url.pathname;
  if (path === "/api/health" && request.method === "GET") {
    const state = await env.DB.prepare("SELECT last_scan_at,last_status,last_message FROM monitor_state WHERE id=1").first();
    return json({ status: "ok", service: "IIM", version: "0.3.1-article-summary", last_scan_at: state?.last_scan_at || null, scan_status: state?.last_status || "not_started" });
  }
  const denied = requireAuth(request, env);
  if (denied) return denied;
  if (path === "/api/config" && request.method === "GET") return json({ vapid_public_key: env.VAPID_PUBLIC_KEY || "", search_interval_minutes: 60, ai_enabled: false, monthly_search_cap: MONTHLY_SEARCH_CAP });
  if (path === "/api/topics" && request.method === "GET") return json((await getTopics(env)).map(topicView));
  if (path === "/api/topics" && request.method === "POST") {
    const body = await parseBody(request);
    if (!validTopic(body)) return json({ error: "Invalid topic data" }, 400);
    if (body.active !== false) {
      const count = await env.DB.prepare("SELECT COUNT(*) AS n FROM topics WHERE active=1").first();
      if ((count?.n || 0) >= 20) return json({ error: "Free edition supports up to 20 active topics" }, 400);
    }
    const priority = PRIORITIES.has(body.priority) ? body.priority : "Medium";
    const result = await env.DB.prepare("INSERT INTO topics (name,query,languages,domains,exclusions,priority,active) VALUES (?,?,?,?,?,?,?)")
      .bind(body.name.trim(), body.query.trim(), body.languages || "en,ru", body.domains || "", body.exclusions || "", priority, body.active === false ? 0 : 1).run();
    const row = await env.DB.prepare("SELECT * FROM topics WHERE id=?").bind(result.meta.last_row_id).first();
    return json(topicView(row), 201);
  }
  const topicMatch = path.match(/^\/api\/topics\/(\d+)$/);
  if (topicMatch && request.method === "PUT") {
    const id = Number(topicMatch[1]), body = await parseBody(request);
    if (!validTopic(body)) return json({ error: "Invalid topic data" }, 400);
    if (body.active !== false) {
      const count = await env.DB.prepare("SELECT COUNT(*) AS n FROM topics WHERE active=1 AND id<>?").bind(id).first();
      if ((count?.n || 0) >= 20) return json({ error: "Free edition supports up to 20 active topics" }, 400);
    }
    const priority = PRIORITIES.has(body.priority) ? body.priority : "Medium";
    await env.DB.prepare("UPDATE topics SET name=?,query=?,languages=?,domains=?,exclusions=?,priority=?,active=? WHERE id=?")
      .bind(body.name.trim(), body.query.trim(), body.languages || "en,ru", body.domains || "", body.exclusions || "", priority, body.active === false ? 0 : 1, id).run();
    const row = await env.DB.prepare("SELECT * FROM topics WHERE id=?").bind(id).first();
    return row ? json(topicView(row)) : json({ error: "Topic not found" }, 404);
  }
  if (topicMatch && request.method === "DELETE") {
    await env.DB.prepare("DELETE FROM topics WHERE id=?").bind(Number(topicMatch[1])).run();
    return json({ ok: true });
  }
  if (path === "/api/items" && request.method === "GET") {
    const limit = Math.min(300, Math.max(1, Number(url.searchParams.get("limit") || 100)));
    const topicId = Number(url.searchParams.get("topic_id") || 0);
    const query = topicId
      ? env.DB.prepare("SELECT i.*,t.name AS topic,t.query AS topic_query FROM items i JOIN topics t ON t.id=i.topic_id WHERE i.topic_id=? ORDER BY i.discovered_at DESC LIMIT ?").bind(topicId, limit)
      : env.DB.prepare("SELECT i.*,t.name AS topic,t.query AS topic_query FROM items i JOIN topics t ON t.id=i.topic_id ORDER BY i.discovered_at DESC LIMIT ?").bind(limit);
    const rows = await query.all();
    return json((rows.results || []).map(i => ({ ...i, discovered_at: i.discovered_at, analysis: analyzeItem(i) })));
  }
  const articleMatch = path.match(/^\/api\/items\/(\d+)\/article$/);
  if (articleMatch && request.method === "GET") {
    const item = await env.DB.prepare(
      "SELECT i.*,t.query AS topic_query FROM items i JOIN topics t ON t.id=i.topic_id WHERE i.id=?"
    ).bind(Number(articleMatch[1])).first();
    if (!item) return json({ error: "Материал не найден." }, 404);
    try {
      const article = await extractArticle(item.url);
      const analysis = analyzeItem({ ...item, title: article.title || item.title, summary: article.text });
      return json({
        title: article.title || item.title,
        description: article.description,
        summary: analysis.article_summary || analysis.brief,
        numeric_facts: analysis.numeric_facts || [],
        extracted_text: article.text,
        analysis: {
          relevance: analysis.relevance,
          recommendation: analysis.recommendation,
          maritime: analysis.maritime,
          confidence: "medium",
          confidence_note: "Сводка сформирована по тексту, извлечённому с первоисточника. Числовые факты приведены как цитируемые фрагменты статьи."
        },
        source_url: article.source_url
      });
    } catch (error) {
      return json({ error: error?.message || "Не удалось прочитать статью." }, 422);
    }
  }
  if (path === "/api/push/subscribe" && request.method === "POST") {
    const body = await parseBody(request);
    if (!body?.endpoint || !body?.keys?.p256dh || !body?.keys?.auth || !String(body.endpoint).startsWith("https://")) return json({ error: "Invalid push subscription" }, 400);
    await env.DB.prepare("INSERT INTO push_subscriptions (endpoint,subscription_json) VALUES (?,?) ON CONFLICT(endpoint) DO UPDATE SET subscription_json=excluded.subscription_json")
      .bind(body.endpoint, JSON.stringify(body)).run();
    return json({ ok: true });
  }
  if (path === "/api/push/test" && request.method === "POST") {
    const sent = await sendPush(env, { title: "IIM: тестовое уведомление", body: "Push-уведомления настроены.", url: "/" });
    return json({ sent });
  }
  if (path === "/api/export" && request.method === "GET") {
    const topics = (await getTopics(env)).map(topicView);
    const items = await env.DB.prepare("SELECT topic_id,title,url,summary,severity,discovered_at,event_key,incident_type FROM items ORDER BY discovered_at DESC").all();
    return json({ exported_at: new Date().toISOString(), topics, items: items.results || [] });
  }
  return json({ error: "Not found" }, 404);
}
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/")) {
      try { return await handleApi(request, env); }
      catch (error) { console.error("IIM API error", error?.stack || error); return json({ error: "Internal server error" }, 500); }
    }
    return env.ASSETS.fetch(request);
  },
  async scheduled(controller, env, ctx) {
    ctx.waitUntil((async () => {
      const at = new Date().toISOString();
      try {
        const result = await doSearch(env);
        await env.DB.prepare("UPDATE monitor_state SET last_scan_at=?,last_status=?,last_message=? WHERE id=1")
          .bind(at, result.skipped ? "skipped" : "ok", JSON.stringify(result)).run();
        console.log("IIM scheduled scan", result);
      } catch (error) {
        await env.DB.prepare("UPDATE monitor_state SET last_scan_at=?,last_status=?,last_message=? WHERE id=1")
          .bind(at, "error", String(error?.message || error).slice(0, 500)).run();
        console.error("IIM scheduled scan failed", error?.stack || error);
      }
    })());
  }
};
