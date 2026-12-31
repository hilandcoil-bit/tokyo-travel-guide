// רץ ב-Vercel ושומר הזמנות לטיול באחסון של האתר, כדי שהקישור יהיה קצר.
// נשמרים רק הפרטים שמופיעים בהזמנה. בלי שמות, בלי תקציב ובלי מה שנכתב בטופס.

const crypto = require("crypto");

const LETTERS = "abcdefghjkmnpqrstuvwxyz23456789"; // בלי תווים שקל לבלבל ביניהם
const CODE = /^[a-hjkmnp-z2-9]{6}$/;
const MAX_SIZE = 12000;
const HOUR = 60 * 60 * 1000;
const LIMITS = { save: 30, read: 200 }; // לכל מבקר בשעה, כדי לשמור על המכסה החינמית

const visits = new Map(); // בזיכרון של השרת, ולכן מתאפס כש-Vercel מפעיל אותו מחדש

function overLimit(req, kind) {
  const ip = String(req.headers["x-real-ip"] || req.headers["x-forwarded-for"] || "unknown").split(",")[0].trim();
  const now = Date.now();
  if (visits.size > 5000) visits.clear();
  const key = kind + ip;
  let visit = visits.get(key);
  if (!visit || now - visit.since >= HOUR) {
    visit = { since: now, count: 0 };
    visits.set(key, visit);
  }
  visit.count += 1;
  return visit.count > LIMITS[kind];
}

function isSameSite(req) {
  try { return new URL(req.headers.origin).host === req.headers.host; } catch (e) { return false; }
}

// ההרשאה לאחסון מגיעה מ-Vercel, ולא נשלחת לדפדפן
function storage(req) {
  const fixed = (process.env.BLOB_READ_WRITE_TOKEN || "").trim();
  const store = (process.env.BLOB_STORE_ID || fixed.split("_")[3] || "").trim().replace(/^store_/, "");
  const token = fixed || req.headers["x-vercel-oidc-token"] || process.env.VERCEL_OIDC_TOKEN || "";
  return store && token ? { store: store, token: token } : null;
}

// בדיקה כללית. העמוד בודק כל שדה לפני שהוא מציג אותו
function isTrip(trip) {
  return Array.isArray(trip) && trip.length === 3 && /^\d{4}-\d{2}-\d{2}$/.test(trip[0]) &&
    Array.isArray(trip[1]) && trip[1].length >= 1 && trip[1].length <= 3 && trip[1].every(Array.isArray) &&
    Array.isArray(trip[2]) && trip[2].length >= 1 && trip[2].length <= 3 &&
    trip[2].every(function (stops) { return Array.isArray(stops) && stops.length >= 1 && stops.length <= 4 && stops.every(Array.isArray); });
}

async function saveTrip(req, res, blob) {
  if (!isSameSite(req)) return res.status(400).json({ error: "origin" });
  let trip;
  try { trip = req.body; } catch (e) { trip = null; }
  if (!isTrip(trip)) return res.status(400).json({ error: "trip" });
  const body = JSON.stringify(trip);
  if (body.length > MAX_SIZE) return res.status(413).json({ error: "size" });
  if (overLimit(req, "save")) return res.status(429).json({ error: "visitor-limit" });

  const code = Array.from({ length: 6 }, function () { return LETTERS[crypto.randomInt(LETTERS.length)]; }).join("");
  // בלי הרשאה לדרוס: אם הקוד כבר תפוס, השמירה נכשלת והעמוד משתמש בקישור הרגיל
  const response = await fetch("https://vercel.com/api/blob/?" + new URLSearchParams({ pathname: "trips/" + code + ".json" }), {
    method: "PUT",
    headers: {
      authorization: "Bearer " + blob.token,
      "x-vercel-blob-store-id": blob.store,
      "x-api-version": "13",
      "x-vercel-blob-access": "private",
      "x-content-type": "application/json"
    },
    body: body,
    signal: AbortSignal.timeout(8000)
  });
  if (!response.ok) {
    console.error("Trip save", response.status, (await response.text()).slice(0, 300));
    return res.status(502).json({ error: "storage" });
  }
  return res.status(200).json({ code: code });
}

async function sendTrip(req, res, blob, code) {
  if (!CODE.test(code)) return res.status(404).json({ error: "missing" });
  if (overLimit(req, "read")) return res.status(429).json({ error: "visitor-limit" });
  const response = await fetch("https://" + blob.store.toLowerCase() + ".private.blob.vercel-storage.com/trips/" + code + ".json", {
    headers: { authorization: "Bearer " + blob.token },
    signal: AbortSignal.timeout(8000)
  });
  if (response.status === 404) return res.status(404).json({ error: "missing" });
  if (!response.ok) {
    console.error("Trip read", response.status);
    return res.status(502).json({ error: "storage" });
  }
  const trip = JSON.parse(await response.text());
  res.setHeader("Cache-Control", "public, max-age=3600, s-maxage=604800"); // הזמנה לא משתנה אחרי שנשמרה
  return res.status(200).json(trip);
}

module.exports = async function (req, res) {
  res.setHeader("Cache-Control", "no-store");
  const blob = storage(req);
  if (!blob) return res.status(500).json({ error: "not-configured" });
  try {
    if (req.method === "POST") return await saveTrip(req, res, blob);
    if (req.method === "GET") return await sendTrip(req, res, blob, new URL(req.url, "http://localhost").searchParams.get("code") || "");
    return res.status(405).json({ error: "method" });
  } catch (error) {
    console.error("Trip", error.name);
    return res.status(502).json({ error: "storage" });
  }
};
