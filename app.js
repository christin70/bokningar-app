import { initializeApp } from "https://www.gstatic.com/firebasejs/12.16.0/firebase-app.js";
import { getAuth,onAuthStateChanged,signInWithEmailAndPassword, updatePassword, signOut } from "https://www.gstatic.com/firebasejs/12.16.0/firebase-auth.js";
import { getFirestore,collection,doc,getDoc,setDoc,onSnapshot,runTransaction,serverTimestamp,deleteDoc,writeBatch } from "https://www.gstatic.com/firebasejs/12.16.0/firebase-firestore.js";
import { getMessaging, getToken, onMessage } from "https://www.gstatic.com/firebasejs/12.16.0/firebase-messaging.js";

const firebaseConfig={apiKey:"AIzaSyBeucnfeFb9awrRv8ziTmQZxBpMWF4OhpY",authDomain:"bokningar-deb17.firebaseapp.com",projectId:"bokningar-deb17",storageBucket:"bokningar-deb17.firebasestorage.app",messagingSenderId:"964863988500",appId:"1:964863988500:web:fe26f729eb390dcf676801",measurementId:"G-BH8Z38DDD9"};
const app=initializeApp(firebaseConfig),auth=getAuth(app),db=getFirestore(app);
const messaging = getMessaging(app);
const VAPID_KEY = "BKukWtjFZwEC0t69GJHfAAFSjbRQ6kDjysrQ7JgxI79jO6VasixQHr0Fjq_s9OC3rtrv4YtEe-THiO8WTGGwyTQ";
const ADMIN_EMAILS=["barabajen@gmail.com"];
const DEFAULT_RESOURCES=[
  {id:"bil",name:"Bil",icon:"🚗",color:"#176b57",description:"Familjens bil",order:1,active:true},
  {id:"gotland",name:"Gotland",icon:"🏝️",color:"#2879a9",description:"Boendet på Gotland",order:2,active:true},
  {id:"backora",name:"Bäcköra",icon:"🏡",color:"#9b6a2f",description:"Bäcköra",order:3,active:true}
];
const $=id=>document.getElementById(id);
let user=null,profile=null,allResources=[],resources=[],bookings=[],currentResourceId=null,viewDate=new Date(),unsubs=[];
const isAdmin=()=>ADMIN_EMAILS.includes((user?.email||"").toLowerCase());
const iso=d=>{let x=new Date(d);x.setMinutes(x.getMinutes()-x.getTimezoneOffset());return x.toISOString().slice(0,10)};
const dates=(a,b)=>{let r=[],d=new Date(a+"T12:00:00"),e=new Date(b+"T12:00:00");while(d<=e){r.push(iso(d));d.setDate(d.getDate()+1)}return r};
const fmt=s=>new Date(s+"T12:00:00").toLocaleDateString("sv-SE",{day:"numeric",month:"short",year:"numeric"});
const esc=(t="")=>String(t).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const slug=s=>(s||"resurs").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g,"").replace(/[^a-z0-9]+/g,"-").replace(/^-|-$/g,"").slice(0,35)||"resurs";
function errText(e){const c=e?.code||"";if(c.includes("invalid-credential"))return"Fel e-postadress eller lösenord.";if(c.includes("permission-denied"))return"Du saknar behörighet för detta.";if(c.includes("network"))return"Kontrollera internetanslutningen.";return e?.message||"Något gick fel."}
function resourceById(id){return resources.find(r=>r.id===id)}
function displayNameFor(b){const name=b.userId===user?.uid?(profile?.displayName||"Christin"):(b.displayName||b.userEmail||"Familjemedlem");const first=String(name).split("@")[0].trim().split(/\s+/)[0];return first.toLowerCase()==="marialundqvist"?"Maria":first.charAt(0).toLocaleUpperCase("sv-SE")+first.slice(1)}
$("loginForm").onsubmit=async e=>{e.preventDefault();$("loginError").textContent="Loggar in…";try{await signInWithEmailAndPassword(auth,$("emailInput").value.trim(),$("passwordInput").value);$("loginError").textContent=""}catch(x){$("loginError").textContent=errText(x)}};
$("logoutBtn").onclick=()=>signOut(auth);
// Vänta på inloggning och båda listorna, även vid kallstart från en notis.
let resourcesReady = false, bookingsReady = false, pendingNotice = null;
const noticeDialog = document.createElement("dialog");
noticeDialog.setAttribute("aria-labelledby","noticeTitle");
noticeDialog.innerHTML = '<form method="dialog"><h2 id="noticeTitle"></h2><p style="white-space:pre-line"></p><button class="primary">Stäng</button></form>';
document.body.append(noticeDialog);
let lastNoticeClick = "";
async function resumeNotice() {
  if (document.visibilityState === "hidden") return;
  showPendingNotice();
  try {
    const cache = await caches.open("bokningar-v2-4");
    const key = new URL("./pending-notice", location.href).href;
    const saved = await cache.match(key);
    if (!saved) return;
    const hash = await saved.text();
    const click = Number(new URLSearchParams(hash.slice(8)).get("click"));
    if (Date.now() - click < 120000) receiveNotice(hash);
    else await cache.delete(key);
  } catch { /* Cachen kan vara avstängd. */ }
}
function receiveNotice(hash) {
  if (!hash?.startsWith("#notice=")) return;
  const notice = Object.fromEntries(new URLSearchParams(hash.slice(8)));
  if (!notice.bookingId || (notice.click && Number(notice.click) <= Number(lastNoticeClick))) return;
  lastNoticeClick = notice.click;
  pendingNotice = {...notice, hash};
  showPendingNotice();
}
function showPendingNotice() {
  if (!user || !pendingNotice || document.visibilityState === "hidden") return;
  if (resourcesReady && bookingsReady && pendingNotice.kind !== "cancel" &&
      !bookings.some(b => b.id === pendingNotice.bookingId) && !pendingNotice.checked) {
    const requested = pendingNotice;
    if (!requested.loading && /^[A-Za-z0-9_-]+$/.test(requested.bookingId)) {
      requested.loading = true;
      getDoc(doc(db,"bookings",requested.bookingId)).then(snapshot => {
        if (snapshot.exists()) requested.fetched = {id:snapshot.id,...snapshot.data()};
      }).catch(() => { requested.failed = true; }).finally(() => {
        requested.checked = true;
        if (pendingNotice === requested) showPendingNotice();
      });
    }
  }
  if (!resourcesReady || !bookingsReady || (pendingNotice.loading && !pendingNotice.checked)) {
    noticeDialog.querySelector("h2").textContent = "Hämtar bokningen…";
    noticeDialog.querySelector("p").textContent = "Väntar på synkronisering";
    if (!noticeDialog.open) noticeDialog.showModal();
    return;
  }
  const n = pendingNotice;

  const cancelled = n.kind === "cancel";
  const b = cancelled ? null : bookings.find(item => item.id === n.bookingId) || n.fetched;
  const target = b || n;
  const resource = resourceById(target.resourceId);
  const valid = value => /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value));
  const period = valid(target.start) && valid(target.end) ? fmt(target.start) + " – " + fmt(target.end) : "";
  if (resource && period && !document.querySelector("#bookingDialog[open], #resourceDialog[open]")) {
    currentResourceId = resource.id;
    viewDate = new Date(target.start.slice(0,7) + "-01T12:00:00");
    showTab("calendar");
    window.scrollTo(0,0);
  }
  const title = cancelled ? "Avbokning" : b ? "Bokning" : n.failed ? "Kunde inte hämta bokningen" : "Bokningen finns inte kvar";
  noticeDialog.querySelector("h2").textContent = [title,resource?.name || b?.resource].filter(Boolean).join(" · ");
  noticeDialog.querySelector("p").textContent = [
    period, b && "Bokad av " + displayNameFor(b), b?.comment,
    cancelled && "Bokningen har avbokats. Se kalendern för aktuell tillgänglighet."
  ].filter(Boolean).join("\n");
  if (!noticeDialog.open) noticeDialog.showModal();
  pendingNotice = null;
  if (location.hash === n.hash) history.replaceState(null,"",location.pathname + location.search);
  clearDisplayedNotice(n.hash);
}
async function clearDisplayedNotice(hash) {
  try {
    const cache = await caches.open("bokningar-v2-4");
    const key = new URL("./pending-notice", location.href).href;
    const saved = await cache.match(key);
    if (saved && await saved.text() === hash) await cache.delete(key);
  } catch { /* Reservkopian löper ut automatiskt. */ }
}
navigator.serviceWorker?.addEventListener("message", event => {
  if (event.data?.type === "booking-notice") { receiveNotice(event.data.hash); if (document.visibilityState === "visible") event.ports?.[0]?.postMessage("received"); }
});
window.addEventListener("hashchange", () => receiveNotice(location.hash));
receiveNotice(location.hash);
window.addEventListener("pageshow", resumeNotice);
window.addEventListener("focus", resumeNotice);
document.addEventListener("visibilitychange", resumeNotice);
resumeNotice();

onAuthStateChanged(auth,async u=>{
  resourcesReady = bookingsReady = false;
  noticeDialog.close();
  user=u;$("loginView").classList.toggle("hidden",!!u);$("appView").classList.toggle("hidden",!u);unsubs.forEach(f=>f());unsubs=[];
  resetFamilyCalendar();
  if(!u)return;
  $("settingsUser").textContent=u.email;
  await loadProfile();
  listenData();
 
  showTab("home");
  resumeNotice();
});
async function loadProfile(){
  const names = {
    "frelund94@live.se": "Fredrik",
    "marialundqvist@outlook.com": "Maria",
    "daniel.lundqvist98@gmail.com": "Daniel",
    "victoria.valentin01@gmail.com": "Victoria",
    "thomas@brainscan.se": "Thomas"
  };

  const ref = doc(db, "profiles", user.uid);
  const snap = await getDoc(ref);
  const email = (user.email || "").toLowerCase();
  const familyName = names[email];

  if(snap.exists()){
    profile = snap.data();
  }else{
    profile = {
      displayName: familyName || (isAdmin() ? "Christin" : email.split("@")[0] || "Familjemedlem"),
      email: user.email
    };
    try{await setDoc(ref, {...profile, updatedAt:serverTimestamp()})}catch{}
  }

  if(familyName && profile.displayName !== familyName){
    try{
      await setDoc(ref, {displayName:familyName}, {merge:true});
      profile.displayName = familyName;
    }catch{}
  }

  $("welcomeName").textContent = profile.displayName || "Christin";
  $("displayNameInput").value = profile.displayName || "";
}
function listenData(){
  $("syncStatus").textContent="Synkroniserar…";
  unsubs.push(onSnapshot(collection(db,"resources"),async snap=>{
    allResources=snap.docs.map(d=>({id:d.id,...d.data()})).sort((a,b)=>(a.order||99)-(b.order||99));
    resources=allResources.filter(r=>r.active!==false);
    if(!allResources.length&&isAdmin()){const batch=writeBatch(db);DEFAULT_RESOURCES.forEach(r=>batch.set(doc(db,"resources",r.id),{...r,createdAt:serverTimestamp(),createdBy:user.uid}));await batch.commit();return}
    if(!currentResourceId&&resources.length)currentResourceId=resources[0].id;
    renderAll();
    resourcesReady = true;
    showPendingNotice();
  },e=>$("syncStatus").textContent="Fel: "+errText(e)));
  unsubs.push(onSnapshot(collection(db,"bookings"),{includeMetadataChanges:true},snap=>{
    bookings=snap.docs.map(d=>({id:d.id,...d.data()})).sort((a,b)=>(a.start||"").localeCompare(b.start||""));
    $("syncStatus").textContent="Synkroniserad";renderAll();
    bookingsReady = !snap.metadata.fromCache || !!(pendingNotice && bookings.some(b=>b.id===pendingNotice.bookingId));
    showPendingNotice();
  },e=>$("syncStatus").textContent="Fel: "+errText(e)));
}
document.querySelectorAll("[data-tab]").forEach(b=>b.onclick=()=>showTab(b.dataset.tab));
function showTab(name){
  document.querySelectorAll(".tab").forEach(x=>x.classList.remove("active"));document.querySelectorAll(".bottom-nav button").forEach(x=>x.classList.toggle("active",x.dataset.tab===name));
  if(name==="home"){$("homeTab").classList.add("active");$("pageTitle").textContent="Översikt"}
  if(name==="calendar"){$("resourceTab").classList.add("active");$("pageTitle").textContent="Kalender"}
  if(name==="settings"){$("settingsTab").classList.add("active");$("pageTitle").textContent="Inställningar"}
  renderAll();
}
function resourceSymbol(r) {
  const paths = {
    "bäcköra": "M2 12 10 5l8 7M4 11v9h12v-9M8 20v-6h4v6M20 19V9m-3 2 3-7 3 7m-5 3 2-4 3 4",
    "bil": "M3 17H2v-5l3-1 3-5h8l4 5 2 1v5h-2M8 17h8M5 11h15M12 6v5M8 17a2 2 0 1 1-4 0 2 2 0 1 1 4 0M20 17a2 2 0 1 1-4 0 2 2 0 1 1 4 0",
    "gotland": "M6 13a6 6 0 0 1 12 0M12 2v2M3 6l2 2m16-2-2 2M1 12h2m18 0h2M2 16q2-2 5 0t5 0 5 0 5 0M2 20q2-2 5 0t5 0 5 0 5 0",
    "resa": "m2 12 3 1 5-4-6-5 2-1 9 3 4-3q5-2 2 3l-4 4 1 9-2 2-4-7-5 3v4l-2 1-1-5-3-3Z"
  };
  const name = r.name.trim().toLowerCase();
  const path = paths[name === "resor" ? "resa" : name];
  if (!path || typeof path !== "string") return esc(r.icon || "📅");
  return `<svg aria-hidden="true" width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="${path}"/></svg>`;
}
function resourceCard(r){
  const today=iso(new Date()),next=bookings.filter(b=>b.resourceId===r.id&&b.end>=today)[0];

  return `<article class="card resource-card" style="--accent:${esc(r.color||"#155e4b")}"><div class="compact-resource">${resourceSymbol(r)}<h3>${esc(r.name)}</h3></div><div class="resource-actions"><button class="ghost" data-open-cal="${r.id}">Kalender</button><button class="primary" data-book="${r.id}">Boka</button></div></article>`;
}
function bookingCard(b){
  const r=resourceById(b.resourceId)||{name:b.resource||"Bokning",color:"#155e4b"};
  const mine=b.userId===user?.uid;
  return `<article class="card booking" style="border-left-color:${esc(r.color||"#155e4b")}"><div><h4>${esc(r.icon||"")} ${esc(r.name)}</h4><p>${fmt(b.start)} – ${fmt(b.end)}</p><p>Bokad av ${esc(displayNameFor(b))}${b.comment?" · "+esc(b.comment):""}</p></div>${mine||isAdmin()?`<button class="danger" data-delete="${b.id}">Ta bort</button>`:""}</article>`;
}
function renderAll(){
  if(!user)return;
  document.querySelectorAll(".admin-only").forEach(x=>x.classList.toggle("hidden",!isAdmin()));$("adminSection").classList.toggle("hidden",!isAdmin());
  $("resourceGrid").innerHTML=resources.length?resources.map(resourceCard).join(""):'<div class="card" style="padding:18px">Inga bokningsobjekt ännu.</div>';

  if(currentResourceId&&!resourceById(currentResourceId)&&resources.length)currentResourceId=resources[0].id;
  const r=resourceById(currentResourceId);$("resourceTitle").innerHTML=r?`${resourceSymbol(r)} ${esc(r.name)}`:"Kalender";
  $("resourcePills").innerHTML=resources.map(x=>`<button class="pill ${x.id===currentResourceId?"active":""}" data-resource="${x.id}">${resourceSymbol(x)} ${esc(x.name)}</button>`).join("");
  const today=iso(new Date());
  

 const rb=bookings.filter(b=>b.end>=today);
const past=bookings.filter(b=>b.resourceId===currentResourceId&&b.end<today);;$("resourceBookings").innerHTML=rb.length?rb.map(bookingCard).join(""):'<div class="card muted" style="padding:18px">Inga bokningar för detta objekt.</div>';
  $("resourceAdminList").innerHTML=resources.length?resources.map(x=>`<div class="card admin-row"><div><strong>${esc(x.icon||"📅")} ${esc(x.name)}</strong><div class="muted">${esc(x.description||"")}</div></div><div class="admin-actions"><button class="ghost" data-edit-resource="${x.id}">Ändra</button><button class="ghost" data-archive-resource="${x.id}">Arkivera</button><button class="danger" data-delete-resource="${x.id}">Ta bort</button></div></div>`).join(""):'<div class="card muted" style="padding:16px">Inga aktiva objekt.</div>';
  const archived=allResources.filter(x=>x.active===false);
  $("archivedResourceList").innerHTML=archived.length?archived.map(x=>`<div class="card admin-row"><div><strong>${esc(x.icon||"📅")} ${esc(x.name)}</strong><div class="muted">${esc(x.description||"")}</div></div><div class="admin-actions"><button class="primary" data-restore-resource="${x.id}">Återställ</button><button class="danger" data-delete-resource="${x.id}">Ta bort</button></div></div>`).join(""):'<div class="card muted" style="padding:16px">Inga arkiverade objekt.</div>';
  bindActions();renderCalendar();renderOverviewCalendar();
}
function bindActions(){
  document.querySelectorAll("[data-open-cal]").forEach(x=>x.onclick=()=>{currentResourceId=x.dataset.openCal;showTab("calendar")});
  document.querySelectorAll("[data-book]").forEach(x=>x.onclick=()=>openBooking(x.dataset.book));
  document.querySelectorAll("[data-resource]").forEach(x=>x.onclick=()=>{currentResourceId=x.dataset.resource;renderAll()});
  document.querySelectorAll("[data-delete]").forEach(x=>x.onclick=()=>removeBooking(x.dataset.delete));
  document.querySelectorAll("[data-edit-resource]").forEach(x=>x.onclick=()=>openResourceDialog(x.dataset.editResource));
  document.querySelectorAll("[data-archive-resource]").forEach(x=>x.onclick=()=>archiveResource(x.dataset.archiveResource));
  document.querySelectorAll("[data-delete-resource]").forEach(x=>x.onclick=()=>deleteResource(x.dataset.deleteResource));
  document.querySelectorAll("[data-restore-resource]").forEach(x=>x.onclick=()=>restoreResource(x.dataset.restoreResource));
}
function bookingsOnDay(dt) {
  return bookings.filter(b => b.resourceId === currentResourceId && dt >= b.start && dt <= b.end);
}
function renderCalendar(){
 const weekNumber = d => {
  const date = new Date(d);
  date.setHours(0,0,0,0);
  date.setDate(date.getDate() + 4 - (date.getDay() || 7));
  const yearStart = new Date(date.getFullYear(), 0, 1);
  return Math.ceil((((date - yearStart) / 86400000) + 1) / 7);
}; 
  const y=viewDate.getFullYear(),m=viewDate.getMonth(),off=(new Date(y,m,1).getDay()+6)%7,n=new Date(y,m+1,0).getDate(),today=iso(new Date());
  $("monthLabel").textContent=viewDate.toLocaleDateString("sv-SE",{month:"long",year:"numeric"});let h="";
if(off > 0) h+=`<div class="week-cell">v. ${weekNumber(new Date(y,m,1,12))}</div>`;
  for(let i=0;i<off;i++){
  h+=`<div class="day empty"></div>`;
}

for(let d=1;d<=n;d++){
 if((off+d-1)%7===0){
  h+=`<div class="week-cell">v. ${weekNumber(new Date(y,m,d,12))}</div>`;
} 
  const dt=iso(new Date(y,m,d,12));
  const dayBookings=bookingsOnDay(dt);
const b=dayBookings[0];
  const mine=b?.userId===user?.uid;



h+=`<div class="day ${b?"busy":""} ${mine?"mine":""} ${dt===today?"today":""}">
  <strong>${d}</strong>
  ${b ? `<small style="white-space:nowrap">${esc(displayNameFor(b))}</small>` : ""}
  <button aria-label="${b?"Bokad "+displayNameFor(b):"Boka "+dt}" data-day="${dt}"></button>
</div>`;
  }$("calendarGrid").innerHTML=h;
document.querySelectorAll("[data-day]").forEach(x=>x.onclick=()=>{
  const dt=x.dataset.day;
  const dayBookings=bookingsOnDay(dt);
  if(dayBookings.length){
    alert(dayBookings.map(b=>`${resourceById(b.resourceId)?.icon||"📅"} ${displayNameFor(b)}: ${fmt(b.start)}–${fmt(b.end)}${b.comment?`\n${b.comment}`:""}`).join("\n\n"));
  }else{
    openBooking(currentResourceId,dt);
  }
});}
$("prevMonth").onclick=()=>{viewDate=new Date(viewDate.getFullYear(),viewDate.getMonth()-1,1);renderCalendar();renderOverviewCalendar()};
$("nextMonth").onclick=()=>{viewDate=new Date(viewDate.getFullYear(),viewDate.getMonth()+1,1);renderCalendar();renderOverviewCalendar()};
$("overviewPrevMonth").onclick=()=>{viewDate=new Date(viewDate.getFullYear(),viewDate.getMonth()-1,1);renderCalendar();renderOverviewCalendar()};
$("overviewNextMonth").onclick=()=>{viewDate=new Date(viewDate.getFullYear(),viewDate.getMonth()+1,1);renderCalendar();renderOverviewCalendar()};
$("newBookingBtn").onclick=()=>openBooking(currentResourceId);
function openBooking(resourceId,day=""){currentResourceId=resourceId||currentResourceId;const r=resourceById(currentResourceId);if(!r)return alert("Lägg först till ett bokningsobjekt.");$("bookingForm").reset();$("dialogResource").textContent=`${r.icon||"📅"} ${r.name}`;$("formError").textContent="";const t=iso(new Date()),chosen=day||t;$("startDate").min=t;$("endDate").min=t;$("startDate").value=chosen;$("endDate").value=chosen;$("bookingDialog").showModal()}
$("startDate").onchange=()=>{$("endDate").min=$("startDate").value;if(!$("endDate").value||$("endDate").value<$("startDate").value)$("endDate").value=$("startDate").value};
$("bookingForm").onsubmit=async e=>{
  e.preventDefault();const start=$("startDate").value,end=$("endDate").value,comment=$("comment").value.trim(),r=resourceById(currentResourceId);
  if(!start||!end||end<start){$("formError").textContent="Kontrollera datumen.";return}
  $("formError").textContent="Sparar…";const bookingRef=doc(collection(db,"bookings")),ds=dates(start,end);
  try{await runTransaction(db,async tx=>{
    const refs=ds.map(d=>doc(db,"bookingLocks",`${currentResourceId}__${d}`));const snaps=[];
    for(const ref of refs)snaps.push(await tx.get(ref));if(snaps.some(s=>s.exists()))throw new Error("DUBBEL");
    tx.set(bookingRef,{resourceId:currentResourceId,resource:r.name,start,end,comment,userId:user.uid,userEmail:user.email,displayName:profile?.displayName||"Christin",createdAt:serverTimestamp()});
    refs.forEach((ref,i)=>tx.set(ref,{bookingId:bookingRef.id,resourceId:currentResourceId,date:ds[i],userId:user.uid}));
  });

try {
  const idToken = await user.getIdToken();

  const response = await fetch("/.netlify/functions/send-notification", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Authorization": `Bearer ${idToken}`
    },
    body: JSON.stringify({ bookingId: bookingRef.id })
  });

  if (!response.ok) {
    console.error("Pushnotisen kunde inte skickas. Status:", response.status, "Svar:", await response.text());
  }
} catch (notificationError) {
  console.error("Fel vid pushnotis:", notificationError);
}

$("bookingDialog").close()}catch(x){$("formError").textContent=x.message==="DUBBEL"?"Något av datumen är redan bokat.":errText(x)}
};
async function removeBooking(id){
  const b=bookings.find(x=>x.id===id);
  if(!b || b.userId!==user.uid || !confirm("Vill du ta bort bokningen?"))return;
  try {
    const idToken=await user.getIdToken();
    const response=await fetch("/.netlify/functions/send-notification",{
      method:"POST",
      headers:{"Content-Type":"application/json","Authorization":`Bearer ${idToken}`},
      body:JSON.stringify({bookingId:id,type:"cancel"})
    });
    const result=await response.json().catch(()=>({}));
    if(!response.ok){
      throw new Error(result.error || `Avbokningen misslyckades (${response.status})`);
    }
    if(result.notificationPending){
      console.warn("Bokningen är avbokad men notisen kunde inte bekräftas.");
    }
  }catch(x){alert(errText(x))}
}
$("profileForm").onsubmit=async e=>{e.preventDefault();const name=$("displayNameInput").value.trim();if(!name)return;try{await setDoc(doc(db,"profiles",user.uid),{displayName:name,email:user.email,updatedAt:serverTimestamp()},{merge:true});profile={...profile,displayName:name};$("welcomeName").textContent=name;$("profileMsg").textContent="Sparat.";renderAll()}catch(x){$("profileMsg").textContent=errText(x)}};
$("passwordForm").onsubmit = async e => {
  e.preventDefault();
  const newPassword = $("newPasswordInput").value;
  const message = $("passwordMessage");

  message.textContent = "";

  try {
    await updatePassword(user, newPassword);
    message.textContent = "Lösenordet är ändrat.";
    $("passwordForm").reset();
  } catch (x) {
    message.textContent = errText(x);
  }
};
$("addResourceBtn").onclick=()=>openResourceDialog();$("addResourceTop").onclick=()=>openResourceDialog();
function openResourceDialog(id=""){
  if(!isAdmin())return;const r=allResources.find(x=>x.id===id);$("resourceForm").reset();$("resourceId").value=id;$("resourceDialogTitle").textContent=r?"Ändra objekt":"Lägg till objekt";$("resourceName").value=r?.name||"";$("resourceIcon").value=r?.icon||"📅";$("resourceColor").value=r?.color||"#155e4b";$("resourceDescription").value=r?.description||"";$("resourceError").textContent="";$("resourceDialog").showModal()
}
$("resourceForm").onsubmit=async e=>{e.preventDefault();if(!isAdmin())return;const existing=$("resourceId").value,name=$("resourceName").value.trim(),id=existing||slug(name);try{await setDoc(doc(db,"resources",id),{name,icon:$("resourceIcon").value.trim()||"📅",color:$("resourceColor").value,description:$("resourceDescription").value.trim(),active:true,order:resourceById(existing)?.order||resources.length+1,updatedAt:serverTimestamp(),updatedBy:user.uid},{merge:true});$("resourceDialog").close()}catch(x){$("resourceError").textContent=errText(x)}};

async function archiveResource(id){
  if(!isAdmin()||!confirm("Vill du arkivera detta bokningsobjekt? Det försvinner från översikten men bokningshistoriken sparas."))return;
  try{await setDoc(doc(db,"resources",id),{active:false,updatedAt:serverTimestamp(),updatedBy:user.uid},{merge:true})}
  catch(x){alert(errText(x))}
}
async function restoreResource(id){
  if(!isAdmin())return;
  try{await setDoc(doc(db,"resources",id),{active:true,updatedAt:serverTimestamp(),updatedBy:user.uid},{merge:true})}
  catch(x){alert(errText(x))}
}
async function deleteResource(id){
    
  if(!isAdmin())return;
  const r=allResources.find(x=>x.id===id);
const linked=bookings.filter(b=>b.resourceId===id);

  if(linked.length){
    alert(`Det går inte att ta bort ${r?.name||"objektet"} eftersom det finns ${linked.length} bokning${linked.length===1?"":"ar"}. Arkivera objektet i stället.`);
    return;
  }
  if(!confirm(`Är du säker på att du vill ta bort ${r?.name||"detta objekt"} permanent? Detta går inte att ångra.`))return;
  try{await deleteDoc(doc(db,"resources",id))}
  catch(x){alert(errText(x))}
}
document.querySelectorAll("[data-close]").forEach(x=>x.onclick=() => $(x.dataset.close).close());
document.querySelectorAll("[data-admin-view]").forEach(btn=>btn.onclick=()=>{
  document.querySelectorAll("[data-admin-view]").forEach(x=>x.classList.toggle("active",x===btn));
  document.querySelectorAll(".admin-panel-section").forEach(x=>x.classList.remove("active"));
  const target={objects:"adminObjects",archived:"adminArchived",info:"adminInfo"}[btn.dataset.adminView];
  if(target)$(target).classList.add("active");
});function overviewWeekNumber(d){
  const date = new Date(d);
  date.setHours(0,0,0,0);
  date.setDate(date.getDate() + 4 - (date.getDay() || 7));
  const yearStart = new Date(date.getFullYear(), 0, 1);
  return Math.ceil((((date - yearStart) / 86400000) + 1) / 7);
}
function renderOverviewCalendar(){
  const el = $("overviewCalendar");
  if(!el) return;
 $("overviewMonthLabel").textContent=viewDate.toLocaleDateString("sv-SE",{month:"long",year:"numeric"}); 

  const y = viewDate.getFullYear();
  const m = viewDate.getMonth();
  const off = (new Date(y,m,1).getDay()+6)%7;
  const n = new Date(y,m+1,0).getDate();

  let h = `<div class="calendar-card">
    
    <div class="weekdays">
      <div>v.</div><div>Mån</div><div>Tis</div><div>Ons</div><div>Tor</div>
      <div>Fre</div><div>Lör</div><div>Sön</div>
    </div>
    <div class="calendar-grid">`;

  let gridPos = off;

h += `<div class="week-cell">v. ${overviewWeekNumber(new Date(y,m,1,12))}</div>`;

for(let i=0;i<off;i++){
  h += `<div class="day empty"></div>`;
}

for(let d=1;d<=n;d++){
  if(gridPos === 7){
    gridPos = 0;
    h += `<div class="week-cell">v. ${overviewWeekNumber(new Date(y,m,d,12))}</div>`;
  }
   const dt = iso(new Date(y,m,d,12));
    const dayBookings = bookings.filter(b => dt >= b.start && dt <= b.end);
   
    h += `<div class="day">
    <strong>${d}</strong>
`;
    if (dayBookings.length) {
      const icons = dayBookings.map(b => resourceById(b.resourceId)?.icon || "📌");
      const shown = icons.length > 4 ? [...icons.slice(0,3), "+" + (icons.length - 3)] : icons;
      const columns = shown.length > 2 ? 2 : 1;
      const size = shown.length === 1 ? 17 : 12;
      h += `<span aria-hidden="true" style="position:absolute;inset:auto 1px 3px;display:grid;grid-template-columns:repeat(${columns},minmax(0,1fr));text-align:center;font-size:${size}px;line-height:${size + 2}px;overflow:hidden">
        ${shown.map(icon => `<span style="overflow:hidden;white-space:nowrap">${esc(icon)}</span>`).join("")}
      </span>
      <button type="button" data-overview-date="${dt}" aria-label="Visa ${icons.length} ${icons.length === 1 ? 'bokning' : 'bokningar'} den ${fmt(dt)}"></button>`;
    }
    h += `</div>`;
    gridPos++;

  }

  h += `</div></div>`;
  el.innerHTML = h;
  el.querySelectorAll("[data-overview-date]").forEach(button => {
    button.onclick = () => {
      const dt = button.dataset.overviewDate;
      const details = bookings.filter(b => dt >= b.start && dt <= b.end).map(b => {
        const r = resourceById(b.resourceId);
        return (r?.icon || "📌") + " " + (r?.name || b.resource || "Bokning") +
          " · " + displayNameFor(b) + "\n" + fmt(b.start) +
          (b.start === b.end ? "" : " – " + fmt(b.end));
      });
      noticeDialog.querySelector("h2").textContent = "Bokningar " + fmt(dt);
      noticeDialog.querySelector("p").textContent = details.join("\n\n");
      noticeDialog.showModal();
    };
  });
}

  async function setupNotifications(){
if (!("Notification" in window) || !("serviceWorker" in navigator)) return;
const permission = await Notification.requestPermission(); 
if (permission !== "granted") return;
const registration = await navigator.serviceWorker.ready;

const token = await getToken(messaging, { vapidKey: VAPID_KEY, serviceWorkerRegistration: registration });

await setDoc(doc(db, "pushTokens", user.uid), { token }, { merge: true });
}

$("enableNotificationsBtn")?.addEventListener("click", setupNotifications);
if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("./sw.js");
}



 
    


const subCard=document.createElement("section");
subCard.className="card";
subCard.style.cssText="padding:16px;margin:12px 0;display:grid;gap:12px";
subCard.innerHTML=`
  <h2>Familjens kalender</h2>
  <p>Visa familjens bokningar med förnamn i din kalender. Ändringar gör du i Familjebokningar.</p>
  <p class="muted">Har du redan Google-synkning? Hoppa över detta för att slippa dubbla bokningar.</p>
  <button class="primary" id="subStart">Hämta kalenderlänk</button>
  <div id="subActions" hidden>
    <a id="subOpen" style="display:block;padding:14px;background:#155e4b;color:white;border-radius:12px;text-align:center;text-decoration:none;font-weight:700;margin-bottom:12px">Öppna i Kalender</a>
    <p>På iPhone väljer du Prenumerera och sedan Klar eller Lägg till om frågan visas.</p>
    <p>Om Kalender inte öppnas kan du använda din privata länk nedan.</p>
    <textarea id="subAddress" aria-label="Privat kalenderlänk" readonly rows="7" style="display:block;width:100%;min-width:0;box-sizing:border-box;font:16px/1.3 monospace;word-break:break-all;user-select:text;-webkit-user-select:text;margin:10px 0"></textarea>
    <button class="ghost" id="subCopy">Kopiera privat länk</button>
    <button class="ghost" id="subSelect">Markera hela länken</button>
    <p class="muted">I Kalender väljer du Kalendrar → Lägg till kalender → Lägg till abonnerad kalender. Klistra in länken och tryck på Sök.</p>
  </div>
  <p class="muted">Håll länken privat. Alla som har den kan se familjens bokningar. Uppdateringen kan dröja.</p>
  <div id="subManage" hidden>
    <button class="ghost" id="subReplace">Byt länk</button>
    <button class="ghost" id="subRevoke">Spärra länk</button>
  </div>
  <p role="status" id="subStatus"></p>`;
$("adminSection").before(subCard);
let subSession=0;
function resetFamilyCalendar(active=false){
  subSession++;
  $("subOpen").removeAttribute("href");
  $("subAddress").value="";
  $("subActions").hidden=true;
  $("subManage").hidden=!active;
  $("subStart").hidden=active;
  $("subStatus").textContent="";
  subCard.querySelectorAll("button").forEach(b=>b.disabled=false);
}
async function changeCalendar(action){
  if(!user)return;
  if(action==="replace"&&!confirm("Den gamla länken slutar fungera på alla dina enheter. Vill du byta?"))return;
  if(action==="revoke"&&!confirm("Spärra din länk på alla enheter? Ta också bort prenumerationen i Kalender."))return;
  const session=subSession;
  subCard.querySelectorAll("button").forEach(b=>b.disabled=true);
  $("subStatus").textContent="Vänta…";
  try{
    const token=await user.getIdToken();
    if(session!==subSession)return;
    const endpoint="/.netlify/functions/family-calendar";
    const response=await fetch(endpoint,{method:"POST",headers:{Authorization:"Bearer "+token},body:action,cache:"no-store"});
    const result=await response.text();
    if(session!==subSession)return;
    if(response.status===409){
      resetFamilyCalendar(true);
      $("subStatus").textContent="Du har redan en länk. Om du behöver en ny, välj Byt länk och prenumerera på nytt.";
      return;
    }
    if(!response.ok)throw Error();
    if(action==="revoke"){resetFamilyCalendar();$("subStatus").textContent="Länken är spärrad.";return;}
    if(!/^[a-f0-9]{64}\.[a-f0-9]{64}\.ics$/.test(result))throw Error();
    resetFamilyCalendar(true);
    const url=location.origin+endpoint+"/"+result;
    $("subAddress").value=url;
    $("subOpen").href=url.replace(/^https:/,"webcal:");
    $("subActions").hidden=false;
    $("subOpen").scrollIntoView({block:"center"});
  }catch{
    if(session===subSession)$("subStatus").textContent="Kunde inte ändra kalenderlänken. Kontrollera din inloggning och försök igen.";
  }finally{
    if(session===subSession)subCard.querySelectorAll("button").forEach(b=>b.disabled=false);
  }
}
$("subStart").onclick=()=>changeCalendar("create");
$("subReplace").onclick=()=>changeCalendar("replace");
$("subRevoke").onclick=()=>changeCalendar("revoke");
$("subSelect").onclick=()=>{
  const field=$("subAddress");
  field.focus();
  field.select();
  field.setSelectionRange(0,field.value.length);
  $("subStatus").textContent="Tryck på den markerade texten och välj Kopiera.";
};
$("subCopy").onclick=async()=>{
  try{
    await navigator.clipboard.writeText($("subAddress").value);
    $("subStatus").textContent="Länken är kopierad. Om det inte går att klistra in, välj Markera hela länken.";
  }catch{ $("subSelect").click(); }
};
