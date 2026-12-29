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

module.exports = async function (req, res) {
  const key = (process.env.GEMINI_API_KEY || "").trim();
  res.setHeader("Cache-Control", "no-store");

  // העמוד בודק אם הצ'אט זמין בלי מפתח של המבקר
  if (req.method === "GET") return res.status(200).json({ ready: Boolean(key) });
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
