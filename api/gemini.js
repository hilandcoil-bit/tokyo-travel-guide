// רץ ב-Vercel ומעביר שאלות ל-Gemini עם המפתח של בעל האתר.
// המפתח נשמר רק בהגדרות של Vercel, בשם GEMINI_API_KEY, ולעולם לא נשלח לדפדפן.

const API_BASE = "https://generativelanguage.googleapis.com/v1beta/models/";
const MODELS = ["gemini-3.8-flash", "gemini-3.5-flash-lite", "gemini-3.8-flash-tts"];
const DAILY_LIMIT = 40;          // בקשות לכל מבקר ביממה
const DAY = 24 * 60 * 60 * 1000;
const MAX_SIZE = 3 * 1024 * 1024;

// הספירה בזיכרון של השרת, ולכן היא מתאפסת כש-Vercel מפעיל אותו מחדש
const visitors = new Map();

function overLimit(ip) {
  const now = Date.now();
  if (visitors.size > 5000) {
    for (const [key, item] of visitors) if (now - item.since >= DAY) visitors.delete(key);
  }
  let visitor = visitors.get(ip);
  if (!visitor || now - visitor.since >= DAY) {
    visitor = { since: now, count: 0 };
    visitors.set(ip, visitor);
  }
  visitor.count += 1;
  return visitor.count > DAILY_LIMIT;
}

function isSameSite(req) {
  try { return new URL(req.headers.origin).host === req.headers.host; } catch (e) { return false; }
}

// מזג האוויר עובר דרך כאן ונשמר לשעה לכל המבקרים יחד, כי יש רק 100 בקשות ביום
async function sendWeather(res, key, lat, lng) {
  if (!key || !(Math.abs(lat) <= 85) || !(Math.abs(lng) <= 180)) return res.status(400).json({ error: "weather" });
  try {
    const response = await fetch("https://weather.googleapis.com/v1/currentConditions:lookup?" + new URLSearchParams({
      key: key, "location.latitude": lat.toFixed(3), "location.longitude": lng.toFixed(3), languageCode: "he"
    }), { signal: AbortSignal.timeout(7000) });
    if (!response.ok) {
      console.error("Weather", response.status);
      return res.status(502).json({ error: "weather" });
    }
    const data = await response.json();
    res.setHeader("Cache-Control", "public, max-age=0, s-maxage=3600");
    return res.status(200).json(data);
  } catch (error) {
    console.error("Weather", error.name);
    return res.status(502).json({ error: "weather" });
  }
}

module.exports = async function (req, res) {
  const key = (process.env.GEMINI_API_KEY || "").trim();
  const mapsKey = (process.env.MAPS_API_KEY || "").trim();
  res.setHeader("Cache-Control", "no-store");

  if (req.method === "GET") {
    const query = new URL(req.url, "http://localhost").searchParams;
    if (query.has("lat")) return sendWeather(res, mapsKey, parseFloat(query.get("lat")), parseFloat(query.get("lng")));
    // העמוד בודק מה זמין בלי מפתחות של המבקר. מפתח למפה תמיד גלוי לדפדפן, כך המפה של Google עובדת
    return res.status(200).json({ ready: Boolean(key), mapsKey: mapsKey });
  }
  if (req.method !== "POST") return res.status(405).json({ error: "method" });
  if (!key) return res.status(500).json({ error: "not-configured" });
  if (!isSameSite(req)) return res.status(400).json({ error: "origin" });

  let input;
  try { input = req.body; } catch (e) { input = null; }
  const request = input && input.request;
  if (!request || !MODELS.includes(input.model) || !Array.isArray(request.contents)) {
    return res.status(400).json({ error: "request" });
  }
  const body = JSON.stringify({
    systemInstruction: request.systemInstruction,
    contents: request.contents,
    generationConfig: request.generationConfig
  });
  if (body.length > MAX_SIZE) return res.status(413).json({ error: "size" });

  const ip = String(req.headers["x-real-ip"] || req.headers["x-forwarded-for"] || "unknown").split(",")[0].trim();
  if (overLimit(ip)) return res.status(429).json({ error: "visitor-limit" });

  try {
    const response = await fetch(API_BASE + input.model + ":generateContent", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": key },
      body: body,
      signal: AbortSignal.timeout(95000)
    });
    const text = await response.text();
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    return res.status(response.status).send(text);
  } catch (error) {
    console.error("Gemini", error.name);
    return res.status(503).json({ error: "upstream" });
  }
};
