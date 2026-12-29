// Envägssynk av familjens bokningar till den konfigurerade kalendern.
const { initializeApp, cert, getApps } = require("firebase-admin/app");
const { getFirestore } = require("firebase-admin/firestore");
const { GoogleAuth } = require("google-auth-library");
const { createHash } = require("node:crypto");

function dayAfter(day) {
  const d = new Date(day + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

function eventFor(doc, marker) {
  const { start, end, resource, displayName } = doc.data();
  const title = String(resource || "Bokning").trim();
  const icons = new Map([["bäcköra", "🏡"], ["bil", "🚗"], ["gotland", "☀️"],
    ["resa", "✈️"], ["resor", "✈️"]]);
  const icon = icons.get(title.toLocaleLowerCase("sv-SE")) || "📅";
  const first = String(displayName || "").trim().split(/\s+/)[0];
  const name = !first || first.includes("@") ? "Familjemedlem" :
    first.toLowerCase() === "marialundqvist" ? "Maria" :
    first.charAt(0).toLocaleUpperCase("sv-SE") + first.slice(1);
  if (![start, end].every(d => /^\d{4}-\d{2}-\d{2}$/.test(d)) || start > end)
    throw new Error("Ogiltigt datum");
  return {
    id: "fb" + createHash("sha256").update(marker + ":" + doc.id).digest("hex"),
    summary: `${icon} ${title} – ${name}`,
    start: { date: start }, end: { date: dayAfter(end) },
    extendedProperties: { private: { familySync: marker } },
    reminders: { useDefault: false }
  };
}

async function sync(db, client, uid, calendar, account, today, progress) {
  const counts = { aktuella: 0, skapade: 0, ändrade: 0, borttagna: 0, konflikter: 0 };
  progress.step = "läsa Google Kalender";
  const marker = createHash("sha256").update(account + ":" + uid).digest("hex");
  const url = "https://www.googleapis.com/calendar/v3/calendars/" +
    encodeURIComponent(calendar) + "/events";
  const existing = new Map();
  let pageToken;
  do {
    const { data } = await client.request({ url, params: {
      privateExtendedProperty: "familySync=" + marker, pageToken,
      fields: "nextPageToken,items(id,creator(email),extendedProperties,summary,start,end,etag,status)"
    }});
    for (const e of data.items || []) {
      if (e.creator?.email === account && e.extendedProperties?.private?.familySync === marker &&
          /^fb[a-f0-9]{64}$/.test(e.id) && e.status !== "cancelled" && e.end?.date > today)
        existing.set(e.id, e);
    }
    pageToken = data.nextPageToken;
  } while (pageToken);

  progress.step = "läsa Firebase";
  const snap = await db.collection("bookings").where("end", ">=", today).get();
  const wanted = new Map();
  for (const doc of snap.docs) {
    const b = doc.data();
    if (!b.userId || b.end < today) continue;
    const event = eventFor(doc, marker);
    wanted.set(event.id, event);
  }
  counts.aktuella = wanted.size;
  for (const [id, old] of existing) {
    const next = wanted.get(id);
    const target = { url: url + "/" + id, headers: { "If-Match": old.etag } };
    if (!next) {
      progress.step = "ta bort avbokning";
      await client.request({ ...target, method: "DELETE" });
      counts.borttagna++;
    } else if (old.summary !== next.summary || old.start.date !== next.start.date ||
               old.end.date !== next.end.date) {
      progress.step = "uppdatera händelse";
      await client.request({ ...target, method: "PATCH",
        data: { summary: next.summary, start: next.start, end: next.end } });
      counts.ändrade++;
    }
  }
  for (const [id, data] of wanted) {
    if (existing.has(id)) continue;
    progress.step = "skapa händelse";
    try { await client.request({ url, method: "POST", data }); counts.skapade++; }
    catch (err) { if (err.response?.status !== 409) throw err; counts.konflikter++; }
  }
  return counts;
}

exports.handler = async () => {
  const { CALENDAR_OWNER_UID: uid, GOOGLE_CALENDAR_ID: calendar } = process.env;
  const missing = ["CALENDAR_OWNER_UID", "GOOGLE_CALENDAR_ID", "FIREBASE_SERVICE_ACCOUNT"]
    .filter(key => !process.env[key]?.trim());
  if (missing.length) {
    console.error("Kalendersynk stoppad. Saknas:", missing.join(", "));
    return { statusCode: 204 };
  }
  const progress = {step:"starta anslutning"};
  try {
    const credentials = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT);
    const app = getApps()[0] || initializeApp({ credential: cert(credentials) });
    const auth = new GoogleAuth({ credentials, scopes: ["https://www.googleapis.com/auth/calendar.events"] });
    const today = new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Stockholm" });
    const counts = await sync(getFirestore(app), await auth.getClient(), uid.trim(), calendar.trim(), credentials.client_email, today, progress);
    console.log("Kalendersynk klar", JSON.stringify(counts));
    return { statusCode: 204 };
  } catch (err) {
    console.error("Kalendersynk misslyckades", progress.step, err.response?.status || "internt fel");
    throw new Error("Kontrollera kalenderinställningarna");
  }
};
