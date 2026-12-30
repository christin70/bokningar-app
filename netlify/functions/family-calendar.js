const {initializeApp, getApps, cert} = require("firebase-admin/app");
const {getAuth} = require("firebase-admin/auth");
const {getFirestore} = require("firebase-admin/firestore");
const {randomBytes, createHash} = require("node:crypto");

const members = new Set([
  "barabajen@gmail.com",
  "frelund94@live.se",
  "marialundqvist@outlook.com",
  "daniel.lundqvist98@gmail.com",
  "victoria.valentin01@gmail.com",
  "thomas@brainscan.se"
]);
const allowed = u => !u.disabled && members.has((u.email || "").toLowerCase());
const hash = s => createHash("sha256").update(s).digest("hex");
const headers = {"Cache-Control":"private, no-store", "X-Robots-Tag":"noindex", "Referrer-Policy":"no-referrer"};
const reply = (statusCode, body="") => ({statusCode,headers,body});
const valid = d => typeof d === "string" && /^\d{4}-\d\d-\d\d$/.test(d) &&
  Number.isFinite(Date.parse(d)) && new Date(d).toISOString().slice(0,10) === d;
const date = d => d.replaceAll("-","");
const escapeText = text => text.replace(/[\x00-\x1f\x7f]/g," ").replace(/[\\,;]/g,"\\$&");
function fold(line) {
  let n=0, out="";
  for (const ch of line) {
    const bytes=Buffer.byteLength(ch);
    if(n+bytes>75){out+="\r\n ";n=1;}
    out+=ch; n+=bytes;
  }
  return out;
}
function calendar(docs) {
  const lines=["BEGIN:VCALENDAR","VERSION:2.0","PRODID:-//Familjebokningar//SE",
    "CALSCALE:GREGORIAN","X-WR-CALNAME:Familjebokningar"];
  const icons=new Map([["bäcköra","🏡"],["bil","🚗"],["gotland","☀️"],["resor","✈️"],["resa","✈️"]]);
  for (const doc of docs) {
    const {start,end,resource,displayName,userId}=doc.data();
    if (!userId || !valid(start) || !valid(end) || end<start) continue;
    const until=new Date(Date.parse(end)+86400000).toISOString().slice(0,10);
    const title=String(resource || "Bokning").trim().slice(0,100);
    const icon=icons.get(title.toLowerCase()) || "📅";
    let name=String(displayName || "").trim().split(/\s+/)[0];
    if(!name || name.includes("@")) name="Familjemedlem";
    if(name.toLowerCase()==="marialundqvist") name="Maria";
    const stamp=doc.updateTime.toDate().toISOString().replace(/[-:]/g,"").split(".")[0]+"Z";
    lines.push("BEGIN:VEVENT","UID:"+hash(doc.id)+"@familjebokningar",
      "DTSTAMP:"+stamp,"LAST-MODIFIED:"+stamp,"DTSTART;VALUE=DATE:"+date(start),
      "DTEND;VALUE=DATE:"+date(until),"SUMMARY:"+escapeText(icon+" "+title+" – "+name),
      "TRANSP:TRANSPARENT","END:VEVENT");
  }
  return [...lines,"END:VCALENDAR",""].map(fold).join("\r\n");
}
exports.handler=async event=>{
  const method=event.httpMethod;
  const match=event.path.match(/\/family-calendar\/([a-f0-9]{64})\.([a-f0-9]{64})\.ics$/);
  if(method!=="POST" && !match) return reply(404);
  try {
    const app=getApps()[0] || initializeApp({credential:cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT))});
    const auth=getAuth(app), db=getFirestore(app);
    const links=db.collection("familyCalendarLinks");
    if(method==="POST"){
      let u;
      try {
        const token=(event.headers.authorization || event.headers.Authorization || "").match(/^Bearer (.+)$/i);
        if(!token) return reply(401);
        u=await auth.verifyIdToken(token[1],true);
      } catch { return reply(401); }
      if(!allowed(u)) return reply(403);
      const key=hash("family-calendar:"+u.uid);
      const ref=links.doc(key);
      if(event.body==="revoke"){await ref.delete();return reply(204);}
      if(event.body==="status")return reply(200,(await ref.get()).exists?"active":"inactive");
      if(!["create","replace"].includes(event.body))return reply(400);
      const secret=randomBytes(32).toString("hex");
      const data={uid:u.uid,digest:hash(secret)};
      if(event.body==="create"){
        try {await ref.create(data);} catch(e){if(e.code===6)return reply(409);throw e;}
      } else await ref.set(data);
      return reply(200,key+"."+secret+".ics");
    }
    if(!["GET","HEAD"].includes(method))return reply(405);
    const link=(await links.doc(match[1]).get()).data();
    if(!link || link.digest!==hash(match[2]) || match[1]!==hash("family-calendar:"+link.uid))return reply(404);
    if(!allowed(await auth.getUser(link.uid)))return reply(404);
    const today=new Date().toLocaleDateString("sv-SE",{timeZone:"Europe/Stockholm"});
    const docs=method==="GET"?(await db.collection("bookings").where("end",">=",today).get()).docs:[];
    return {statusCode:200,headers:{...headers,"Content-Type":"text/calendar; charset=utf-8"},
      body:method==="HEAD"?"":calendar(docs)};
  }catch(e){return reply(e.code==="auth/user-not-found"?404:503);}
};
