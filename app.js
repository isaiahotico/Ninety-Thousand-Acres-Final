/* Paperhouse Inc. — frontend starter
 * IMPORTANT:
 * 1) Never put a FaucetPay API key in this file.
 * 2) Configure a trusted HTTPS backend in CONFIG.API_BASE.
 * 3) The backend must verify ad completion, enforce daily limits/cooldowns,
 *    prevent replay/double claims, and send FaucetPay payouts server-side.
 */
const CONFIG = {
  firebase: {
    apiKey: "AIzaSyBwpa8mA83JAv2A2Dj0rh5VHwodyv5N3dg",
    authDomain: "freegcash-ads.firebaseapp.com",
    databaseURL: "https://freegcash-ads-default-rtdb.asia-southeast1.firebasedatabase.app",
    projectId: "freegcash-ads",
    storageBucket: "freegcash-ads.firebasestorage.app",
    messagingSenderId: "608086825364",
    appId: "1:608086825364:web:3a8e628d231b52c6171781"
  },
  API_BASE: "https://YOUR-HTTPS-BACKEND.example.com",
  AD_ZONES: [
    { zone: "10337853", sdk: "show_10337853" },
    { zone: "10337795", sdk: "show_10337795" },
    { zone: "10555663", sdk: "show_10555663" }
  ],
  REWARD_USDT: "0.0012",
  CLAIM_COOLDOWN_SECONDS: 180,
  INAPP_COOLDOWN_SECONDS: 300,
  MAX_CLAIMS_PER_DAY: 30,
  MAX_GROUP_MEMBERS: 300
};

firebase.initializeApp(CONFIG.firebase);
const auth = firebase.auth();
const db = firebase.database();

const $ = id => document.getElementById(id);
const state = {
  mode: "login", user: null, profile: null, zoneIndex: 0,
  rewarded: 0, popup: 0, selectedGroup: null, board: "daily",
  adScriptPromise: null, cooldownTimer: null, inAppTimer: null
};

function toast(message) {
  const el = $("toast"); el.textContent = message; el.classList.remove("hidden");
  clearTimeout(toast._timer); toast._timer = setTimeout(() => el.classList.add("hidden"), 3200);
}
function setMessage(id, message, error=false) {
  $(id).textContent = message;
  $(id).className = `text-sm mt-3 ${error ? "text-rose-400" : "muted"}`;
}
function todayKey() {
  const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`;
}
function zoneForToday() {
  // Rotation is based on each user's registration date: signup day = Zone 1.
  const registeredAt = Number(state.profile?.createdAt || Date.now());
  const elapsedDays = Math.max(0, Math.floor((Date.now() - registeredAt) / 86400000));
  return elapsedDays % 3;
}
function escapeHtml(s="") {
  return String(s).replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
}
async function api(path, body={}) {
  if (!CONFIG.API_BASE || CONFIG.API_BASE.includes("YOUR-HTTPS")) throw new Error("The secure payout backend is not configured yet.");
  const token = await state.user.getIdToken();
  const response = await fetch(`${CONFIG.API_BASE}${path}`, {
    method: "POST", headers: {"Content-Type":"application/json","Authorization":`Bearer ${token}`},
    body: JSON.stringify(body)
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.message || "Server request failed.");
  return data;
}

// Passwordless Firebase email-link authentication.
// Firebase Console requirements:
// Authentication > Sign-in method > Email/Password > enable "Email link (passwordless)".
// Authentication > Settings > Authorized domains: add the domain hosting this app.
const EMAIL_LINK_SETTINGS = {
  // Use the actual HTTPS domain where this app is hosted.
  // This origin must be listed in Firebase Authentication's Authorized domains.
  url: window.location.origin,
  handleCodeInApp: true
};

auth.setPersistence(firebase.auth.Auth.Persistence.LOCAL).catch(err => {
  console.error("Could not set persistent login:", err);
});

$("authForm").addEventListener("submit", async e => {
  e.preventDefault();
  const email = $("email").value.trim().toLowerCase();
  if (!email) return;
  $("authSubmit").disabled = true;
  setMessage("authMessage", "Sending secure sign-in link…");
  try {
    await auth.sendSignInLinkToEmail(email, EMAIL_LINK_SETTINGS);
    window.localStorage.setItem("paperhouseEmailForSignIn", email);
    setMessage("authMessage", `A secure login link was sent to ${email}. Open that email on this device to sign in.`);
  } catch (err) {
    console.error("Firebase email-link sign-in error:", err);
    setMessage("authMessage", firebaseAuthHelp(err), true);
  } finally {
    $("authSubmit").disabled = false;
  }
});

function firebaseAuthHelp(err) {
  const code = err && err.code;
  if (code === "auth/unauthorized-continue-uri" || code === "auth/invalid-continue-uri") {
    return "Firebase rejected this website address. Add this app's domain under Firebase Authentication → Settings → Authorized domains.";
  }
  if (code === "auth/operation-not-allowed") {
    return "Email-link login is disabled. In Firebase Console → Authentication → Sign-in method, enable Email/Password and Email link (passwordless).";
  }
  if (code === "auth/invalid-api-key") {
    return "Firebase API key is invalid. Check the apiKey in app.js and any API-key restrictions in Google Cloud.";
  }
  if (code === "auth/network-request-failed") {
    return "Network request failed. Check your internet connection and whether Firebase services are reachable.";
  }
  if (code === "auth/too-many-requests") {
    return "Too many attempts. Wait a while and try again.";
  }
  return `${err.message || "Firebase sign-in failed."}${code ? ` (${code})` : ""}`;
}

// Complete the email-link sign-in when the user returns from their inbox.
async function completeEmailLinkSignIn() {
  if (!auth.isSignInWithEmailLink(window.location.href)) return;
  let email = window.localStorage.getItem("paperhouseEmailForSignIn");
  if (!email) {
    email = window.prompt("Confirm the FaucetPay email address where you received the sign-in link:");
  }
  if (!email) {
    setMessage("authMessage", "Enter the email address used to request this sign-in link.", true);
    return;
  }
  try {
    const credential = await auth.signInWithEmailLink(email.trim().toLowerCase(), window.location.href);
    window.localStorage.removeItem("paperhouseEmailForSignIn");
    // The verified sign-in email is also the FaucetPay destination email.
    const uid = credential.user.uid;
    const profileRef = db.ref(`users/${uid}/profile`);
    const snapshot = await profileRef.once("value");
    if (!snapshot.exists()) {
      const safeName = (credential.user.email || "member").split("@")[0].slice(0, 30);
      await profileRef.set({
        displayName: safeName,
        email: credential.user.email,
        faucetpayEmail: credential.user.email,
        createdAt: firebase.database.ServerValue.TIMESTAMP
      });
    } else if (!snapshot.val().faucetpayEmail) {
      await profileRef.child("faucetpayEmail").set(credential.user.email);
    }
    // Remove the one-time link parameters from the address bar.
    window.history.replaceState({}, document.title, window.location.pathname);
    setMessage("authMessage", "Email verified. You are now signed in.");
  } catch (err) {
    console.error("Firebase email-link completion error:", err);
    setMessage("authMessage", firebaseAuthHelp(err), true);
  }
}
completeEmailLinkSignIn();

auth.onAuthStateChanged(async user => {
  state.user = user;
  $("authSection").classList.toggle("hidden-view", !!user);
  $("appSection").classList.toggle("hidden-view", !user);
  $("logoutBtn").classList.toggle("hidden", !user);
  $("authStatus").textContent = user ? (user.displayName || user.email) : "Not signed in";
  if (!user) { stopListeners(); return; }
  await loadProfile();
  startListeners();
  refreshClaimState();
  startInAppSchedule();
});
$("logoutBtn").onclick = () => auth.signOut();

async function loadProfile() {
  const snap = await db.ref(`users/${state.user.uid}/profile`).once("value");
  state.profile = snap.val() || {};
  $("accountFaucetEmail").textContent = state.profile.faucetpayEmail || "Not set — contact support";
  state.zoneIndex = zoneForToday();
  const zone = state.zoneIndex + 1;
  $("zoneLabel").textContent = `Zone ${zone} of 3`;
  [...$("zoneTiles").children].forEach((el,i) => {
    el.className = `rounded-xl p-3 text-center border ${i===state.zoneIndex ? "bg-emerald-950 border-emerald-700" : "bg-slate-900 border-slate-700 muted"}`;
  });
  await loadAdSdk();
}
function loadAdSdk() {
  if (state.adScriptPromise) return state.adScriptPromise;
  const ad = CONFIG.AD_ZONES[state.zoneIndex];
  state.adScriptPromise = new Promise((resolve,reject) => {
    const script = document.createElement("script");
    script.src = `https://libtl.com/sdk.js`;
    script.async = true; script.dataset.zone = ad.zone; script.dataset.sdk = ad.sdk;
    script.onload = () => resolve(); script.onerror = () => reject(new Error("Ad SDK failed to load."));
    document.head.appendChild(script);
  });
  return state.adScriptPromise;
}
async function showAd(kind) {
  await loadAdSdk();
  const fn = window[CONFIG.AD_ZONES[state.zoneIndex].sdk];
  if (typeof fn !== "function") throw new Error("Ad provider is not ready. Please try again.");
  if (kind === "popup") return fn("pop");
  return fn();
}
function renderAdProgress() {
  const total = state.rewarded + state.popup;
  $("rewardedCount").textContent = `(${state.rewarded}/3)`;
  $("popupCount").textContent = `(${state.popup}/1)`;
  $("adProgress").textContent = `${total} / 4 completed`;
  $("progressBar").style.width = `${Math.min(100,total/4*100)}%`;
  const ready = state.rewarded >= 3 && state.popup >= 1;
  $("claimBtn").disabled = !ready;
  $("claimBtn").className = `w-full mt-3 rounded-xl font-black py-4 ${ready ? "btn" : "bg-slate-700 text-slate-300"}`;
  $("claimBtn").innerHTML = ready ? '<i class="fa-solid fa-wallet mr-2"></i>Claim 0.0012 USDT' : '<i class="fa-solid fa-lock mr-2"></i>Complete all ads to claim';
}
$("watchRewarded").onclick = async () => {
  if (state.rewarded >= 3) return toast("You have completed all 3 rewarded ads.");
  $("watchRewarded").disabled = true;
  try { await showAd("rewarded"); state.rewarded++; renderAdProgress(); toast("Ad session finished. Progress updated."); }
  catch(e) { toast(e.message || "Ad was not completed."); }
  finally { $("watchRewarded").disabled = false; }
};
$("watchPopup").onclick = async () => {
  if (state.popup >= 1) return toast("Popup ad already completed.");
  $("watchPopup").disabled = true;
  try { await showAd("popup"); state.popup = 1; renderAdProgress(); toast("Popup ad session finished."); }
  catch(e) { toast(e.message || "Ad was not completed."); }
  finally { $("watchPopup").disabled = false; }
};
$("claimBtn").onclick = async () => {
  if (state.rewarded < 3 || state.popup < 1) return;
  $("claimBtn").disabled = true; $("claimStatus").textContent = "Submitting claim securely…";
  try {
    // Server must independently verify provider events/ad receipts.
    const result = await api("/claims/create", {
      rewardedAds: state.rewarded, popupAds: state.popup,
      zone: CONFIG.AD_ZONES[state.zoneIndex].zone, clientDate: todayKey()
    });
    state.rewarded = 0; state.popup = 0; renderAdProgress();
    $("claimStatus").textContent = result.message || "Claim accepted. Check your withdrawal history.";
    toast("Claim submitted.");
    refreshClaimState();
  } catch(e) { $("claimStatus").textContent = e.message; $("claimBtn").disabled = false; }
};

async function refreshClaimState() {
  try {
    const data = await api("/claims/status", {});
    $("claimsToday").textContent = `${data.claimsToday || 0} / 30`;
    if (data.nextClaimAt) startCooldown(Math.max(0, Math.floor((data.nextClaimAt-Date.now())/1000)));
    else $("cooldown").textContent = (data.claimsToday >= 30) ? "Daily limit reached" : "Ready when ads are complete";
  } catch(e) { $("cooldown").textContent = "Server status unavailable"; }
}
function startCooldown(seconds) {
  clearInterval(state.cooldownTimer); let left = seconds;
  const tick = () => {
    if (left <= 0) { $("cooldown").textContent = "Ready when ads are complete"; clearInterval(state.cooldownTimer); return; }
    $("cooldown").textContent = `${Math.floor(left/60)}m ${left%60}s`; left--;
  }; tick(); state.cooldownTimer = setInterval(tick,1000);
}
let listeners = [];
function listen(ref, callback) { ref.on("value",callback); listeners.push([ref,callback]); }
function stopListeners() { listeners.forEach(([r,cb])=>r.off("value",cb)); listeners=[]; clearInterval(state.inAppTimer); clearInterval(state.cooldownTimer); }
function startListeners() {
  listen(db.ref("stats/totalUsers"), s => $("totalUsers").textContent = s.val() ?? "—");
  listen(db.ref("stats/totalWithdrawals"), s => $("totalWithdrawals").textContent = s.val() ?? "—");
  listen(db.ref("withdrawals").orderByChild("createdAt").limitToLast(20), s => {
    const rows=[]; s.forEach(c=>rows.push(c.val())); rows.reverse();
    $("withdrawalList").innerHTML = rows.length ? rows.map(w=>`<div class="flex justify-between gap-3 border-b border-slate-800 py-2"><span>${escapeHtml(w.emailMasked || "User")} · ${escapeHtml(w.status || "Processing")}</span><b class="accent">${escapeHtml(w.amount || "—")} USDT</b></div>`).join("") : "No withdrawals yet.";
  });
  loadLeaderboard();
  listen(db.ref("publicChat").limitToLast(60), s => {
    const rows=[]; s.forEach(c=>rows.push(c.val()));
    $("chatMessages").innerHTML = rows.map(m=>`<div><b class="text-emerald-300">${escapeHtml(m.name||"Member")}</b><p>${escapeHtml(m.text||"")}</p></div>`).join("");
    $("chatMessages").scrollTop=$("chatMessages").scrollHeight;
  });
  listen(db.ref("groups"), s => {
    const groups=[]; s.forEach(c=>groups.push({id:c.key,...c.val()}));
    $("groupList").innerHTML = groups.map(g=>`<div class="flex justify-between items-center gap-2 border-b border-slate-800 py-2"><div><b>${escapeHtml(g.name)}</b><div class="text-xs muted">${Number(g.memberCount||0)} / 300 members</div></div><button class="text-emerald-300" onclick="joinGroup('${g.id}')">Join / Open</button></div>`).join("") || "No groups yet.";
  });
}
$("chatForm").onsubmit = async e => {
  e.preventDefault(); const text=$("chatInput").value.trim(); if(!text)return;
  try { await api("/community/chat", {text}); $("chatInput").value=""; }
  catch(err) { toast(err.message); }
};
$("groupForm").onsubmit = async e => {
  e.preventDefault(); const name=$("groupName").value.trim(); if(!name)return;
  try { const r=await api("/groups/create",{name,maxMembers:CONFIG.MAX_GROUP_MEMBERS}); $("groupName").value=""; toast(r.message||"Group created."); }
  catch(err){toast(err.message);}
};
window.joinGroup = async id => {
  try {
    await api("/groups/join",{groupId:id,maxMembers:CONFIG.MAX_GROUP_MEMBERS});
    state.selectedGroup=id; $("groupChatTitle").textContent="Group chat";
    if(state.groupRef) state.groupRef.off();
    state.groupRef=db.ref(`groupChats/${id}`).limitToLast(60);
    state.groupRef.on("value",s=>{
      const rows=[];s.forEach(c=>rows.push(c.val()));
      $("groupMessages").innerHTML=rows.map(m=>`<div><b class="text-emerald-300">${escapeHtml(m.name||"Member")}</b><p>${escapeHtml(m.text||"")}</p></div>`).join("");
      $("groupMessages").scrollTop=$("groupMessages").scrollHeight;
    });
    toast("Joined group.");
  } catch(err){toast(err.message);}
};
$("groupChatForm").onsubmit = async e => {
  e.preventDefault(); if(!state.selectedGroup)return toast("Join a group first.");
  const text=$("groupChatInput").value.trim();if(!text)return;
  try{await api("/groups/message",{groupId:state.selectedGroup,text});$("groupChatInput").value="";}
  catch(err){toast(err.message);}
};
async function loadLeaderboard() {
  const path=state.board==="daily"?"leaderboards/daily":"leaderboards/weekly";
  const snap=await db.ref(path).orderByChild("claims").limitToLast(20).once("value");
  const rows=[];snap.forEach(c=>rows.push(c.val()));rows.reverse();
  $("leaderboardList").innerHTML=rows.map((u,i)=>`<div class="flex justify-between border-b border-slate-800 py-2"><span>${i+1}. ${escapeHtml(u.displayName||"Member")}</span><b class="accent">${Number(u.claims||0)} claims</b></div>`).join("")||"No leaderboard entries yet.";
}
$("dailyBoard").onclick=()=>{state.board="daily";$("dailyBoard").classList.add("active");$("weeklyBoard").classList.remove("active");loadLeaderboard();};
$("weeklyBoard").onclick=()=>{state.board="weekly";$("weeklyBoard").classList.add("active");$("dailyBoard").classList.remove("active");loadLeaderboard();};

document.querySelectorAll("[data-view]").forEach(btn=>btn.onclick=()=>{
  document.querySelectorAll("[data-view]").forEach(b=>b.classList.toggle("active",b===btn));
  document.querySelectorAll(".view").forEach(v=>v.classList.add("hidden-view"));
  $(`view-${btn.dataset.view}`).classList.remove("hidden-view");
});
function startInAppSchedule() {
  clearInterval(state.inAppTimer);
  const key=`paperhouse_inapp_${todayKey()}`;
  const run=async()=>{
    const last=Number(localStorage.getItem(key)||0);
    const remaining=CONFIG.INAPP_COOLDOWN_SECONDS-Math.floor((Date.now()-last)/1000);
    if(remaining>0){$("inAppStatus").textContent=`Next sponsor ad in ${Math.ceil(remaining/60)} min`;return;}
    try {
      const fn=window[CONFIG.AD_ZONES[state.zoneIndex].sdk];
      if(typeof fn!=="function")return;
      localStorage.setItem(key,String(Date.now()));
      $("inAppStatus").textContent=`Showing Zone ${state.zoneIndex+1} sponsor ad`;
      await fn({type:"inApp",inAppSettings:{frequency:1,capping:0.0833,interval:300,timeout:5,everyPage:false}});
    } catch(e) {$("inAppStatus").textContent="Sponsor ad unavailable right now";}
  };
  run(); state.inAppTimer=setInterval(run,30000);
}
renderAdProgress();

/* Backend contract to implement:
POST /claims/status -> {claimsToday:number,nextClaimAt:number|null}
POST /claims/create -> validate Firebase ID token; validate 3 rewarded + 1 popup
  with trusted ad-network verification; enforce 180s cooldown and 30/day in a
  database transaction; pay 0.0012 USDT to the registered FaucetPay email using
  the FaucetPay API key stored only in server environment secrets; write immutable
  withdrawal/claim records; update stats and daily/weekly leaderboards atomically.
POST /community/chat -> authenticated, rate-limited write to publicChat.
POST /groups/create -> create group for authenticated user.
POST /groups/join -> transactionally add member only if memberCount < 300.
POST /groups/message -> verify membership and rate-limit message.
Do not trust client ad counters, client timestamps, client reward values, or localStorage.
*/
