const socket = io();
const $ = (id) => document.getElementById(id);

let me = null; // { uid, first, last, name, status, bio, autoReply }
let users = []; // barcha ro'yxatdan o'tganlar (online belgisi bilan)
let groups = []; // guruh va kanallar
let current = null; // ochiq chat: "general" | "saved" | "dm:<uid>" | "g:<raqam>"
let currentMsgs = [];
const lastMsg = {}; // chat -> oxirgi xabar
const unread = {};
const typingTimers = {};
const dmPartners = new Set();
const secretPartners = new Set(); // maxfiy chat ochilgan odamlar

const COLORS = ["#e17076", "#7bc862", "#e5ca77", "#65aadd", "#a695e7", "#ee7aae", "#6ec9cb", "#faa774"];
const EMOJIS = ["😀", "😎", "🔥", "❤️", "⭐", "🎉", "🚀", "💼", "📚", "🎮", "⚽", "🎵", "☕", "🌙", "💤", "🤔", "👍", "🍀"];
const ICON_SAVED = '<svg viewBox="0 0 24 24"><path d="M6 3h12v18l-6-4-6 4z"/></svg>';

// ================= Yordamchi funksiyalar =================
function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}
function colorFor(s) {
  let h = 0;
  for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return COLORS[h % COLORS.length];
}
function initials(name) {
  const p = String(name || "").trim().split(/\s+/);
  return ((p[0]?.[0] || "") + (p[1]?.[0] || "")).toUpperCase() || "?";
}
const pad = (n) => String(n).padStart(2, "0");
const timeStr = (t) => { const d = new Date(t); return pad(d.getHours()) + ":" + pad(d.getMinutes()); };
const dateStr = (t) => { const d = new Date(t); return pad(d.getDate()) + "." + pad(d.getMonth() + 1) + "." + d.getFullYear(); };
const sameDay = (a, b) => new Date(a).toDateString() === new Date(b).toDateString();
function dayLabel(t) {
  if (sameDay(t, Date.now())) return "Bugun";
  if (sameDay(t, Date.now() - 864e5)) return "Kecha";
  return dateStr(t);
}
function shortWhen(t) {
  if (sameDay(t, Date.now())) return timeStr(t);
  const d = new Date(t);
  return pad(d.getDate()) + "." + pad(d.getMonth() + 1);
}
const userBy = (p) => users.find((u) => u.uid === p);
const groupBy = (id) => groups.find((g) => g.id === id);
function nameOf(uid) {
  if (me && uid === me.uid) return me.name;
  const u = userBy(uid);
  return u ? u.name : "Noma'lum";
}
const firstName = (uid) => nameOf(uid).split(" ")[0];

function toast(title, text, onClick) {
  const t = el("div", "toast");
  t.append(el("b", "", title), el("div", "", text.length > 120 ? text.slice(0, 120) + "…" : text));
  t.onclick = () => { t.remove(); onClick && onClick(); };
  $("toasts").append(t);
  setTimeout(() => t.remove(), 4500);
}

// ================= Sozlamalar (brauzerda saqlanadi) =================
function applySettings() {
  const dark = localStorage.getItem("dark") === "1";
  document.body.classList.toggle("dark", dark);
  $("darkToggle").checked = dark;
  document.documentElement.style.setProperty("--font", (localStorage.getItem("font") || 15) + "px");
}
applySettings();
$("darkToggle").addEventListener("change", (e) => {
  localStorage.setItem("dark", e.target.checked ? "1" : "0");
  applySettings();
});

// ================= Kirish / Ro'yxatdan o'tish =================
// Serverga so'rov: 6 soniyada javob bo'lmasa, xato qaytaramiz
function request(event, data, cb) {
  socket.timeout(6000).emit(event, data, (err, res) => {
    cb(err ? { ok: false, timeout: true, error: "Server javob bermadi. Server ishga tushganini (npm start) tekshiring." } : res);
  });
}

// ---- Bo'limlar: "Kirish" | "Ro'yxatdan o'tish" ----
function showTab(tab) {
  const isLogin = tab === "login";
  $("tabLogin").classList.toggle("active", isLogin);
  $("tabRegister").classList.toggle("active", !isLogin);
  $("loginForm").classList.toggle("hidden", !isLogin);
  $("registerForm").classList.toggle("hidden", isLogin);
  $("loginError").textContent = $("registerError").textContent = "";
  // Yozilgan Gmail'ni ikkinchi bo'limga ham ko'chiramiz
  const [from, to] = isLogin ? ["regEmail", "loginEmail"] : ["loginEmail", "regEmail"];
  if ($(from).value && !$(to).value) $(to).value = $(from).value;
  setTimeout(() => $(isLogin ? "loginEmail" : "regFirst").focus(), 0);
}
$("tabLogin").onclick = () => showTab("login");
$("tabRegister").onclick = () => showTab("register");
document.querySelectorAll("[data-tab]").forEach((a) => {
  a.onclick = (e) => { e.preventDefault(); showTab(a.dataset.tab); };
});

// Parolni ko'rsatish / yashirish
document.querySelectorAll(".eye").forEach((b) => {
  b.onclick = () => {
    const inp = b.previousElementSibling;
    const show = inp.type === "password";
    inp.type = show ? "text" : "password";
    b.classList.toggle("on", show);
  };
});

const isEmail = (e) => /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(e);

// ---- Kirish ----
$("loginForm").addEventListener("submit", (e) => {
  e.preventDefault();
  const err = $("loginError");
  err.textContent = "";
  const email = $("loginEmail").value.trim();
  const password = $("loginPass").value;
  if (!isEmail(email)) return (err.textContent = "Gmail manzilini to'g'ri kiriting (masalan: ism@gmail.com)");
  if (!password) return (err.textContent = "Parolni kiriting");
  const btn = e.submitter;
  btn.disabled = true;
  request("login", { email, password }, (res) => {
    btn.disabled = false;
    if (!res.ok) return (err.textContent = res.error);
    onLogin(res);
  });
});

// ---- Ro'yxatdan o'tish ----
$("registerForm").addEventListener("submit", (e) => {
  e.preventDefault();
  const err = $("registerError");
  err.textContent = "";
  const first = $("regFirst").value.trim();
  if (!first) return (err.textContent = "Ismingizni kiriting");
  const email = $("regEmail").value.trim();
  if (!isEmail(email)) return (err.textContent = "Gmail manzilini to'g'ri kiriting (masalan: ism@gmail.com)");
  const password = $("regPass").value;
  if (password.length < 6) return (err.textContent = "Parol kamida 6 belgidan iborat bo'lsin");
  if (password !== $("regPass2").value) return (err.textContent = "Parollar bir xil emas");
  const btn = e.submitter;
  btn.disabled = true;
  request("register", { first, last: $("regLast").value, email, password }, (res) => {
    btn.disabled = false;
    if (!res.ok) return (err.textContent = res.error);
    onLogin(res);
  });
});

function onLogin(res) {
  me = res.me;
  groups = res.groups;
  Object.assign(lastMsg, res.chats);
  for (const id of Object.keys(res.chats)) {
    if (id.startsWith("dm:")) dmPartners.add(id.slice(3));
    if (isSecret(id)) { secretPartners.add(id.slice(2)); stampExpiry(res.chats[id]); }
  }
  if (res.token) localStorage.setItem("session", res.token);
  ["loginPass", "regPass", "regPass2"].forEach((id) => ($(id).value = ""));
  $("login").classList.add("hidden");
  $("app").classList.remove("hidden");
  renderDrawerHead();
  renderList();
  scheduleReminders();
  if (current) openChat(current); // qayta ulanganda ochiq chatni yangilash
}

// ---- Avtomatik kirish: sahifa yangilansa yoki server qayta ishga tushsa ----
function showLoginScreen() {
  $("login").style.visibility = "";
}
if (localStorage.getItem("session")) {
  $("login").style.visibility = "hidden"; // sessiya tekshirilguncha forma ko'rinmaydi
  setTimeout(() => { if (!me) showLoginScreen(); }, 3000);
}
socket.on("connect", () => {
  const token = localStorage.getItem("session");
  if (!token) return;
  request("resume", token, (res) => {
    if (res.ok) return onLogin(res);
    if (!res.timeout) localStorage.removeItem("session");
    if (!me) showLoginScreen();
  });
});
socket.on("connect_error", () => {
  if (me) return;
  showLoginScreen();
  const msg = "Serverga ulanib bo'lmadi. Server ishga tushganini tekshiring.";
  $("loginError").textContent = msg;
  $("registerError").textContent = msg;
});

function logout() {
  const done = () => { localStorage.removeItem("session"); location.reload(); };
  request("logout", localStorage.getItem("session"), done);
}


// ================= Ma'lumot yangilanishlari =================
socket.on("users", (list) => {
  users = list;
  if (me) {
    const u = userBy(me.uid);
    if (u) me = { ...me, ...u };
    renderDrawerHead();
    updateHeader();
    renderList();
  }
});
socket.on("me", (data) => { me = data; renderDrawerHead(); });
socket.on("groups", (list) => { groups = list; renderList(); });

// ================= Chat haqida ma'lumot =================
function chatInfo(id) {
  if (isSecret(id)) {
    const uid = id.slice(2);
    const u = userBy(uid);
    return {
      title: "🔒 " + nameOf(uid),
      sub: "maxfiy · xabarlar 5 daqiqada o'chadi",
      letter: initials(nameOf(uid)),
      color: colorFor(uid),
      online: u && u.online,
    };
  }
  if (id === "general") {
    const on = users.filter((u) => u.online).length;
    return { title: "Umumiy chat", sub: `${users.length} a'zo, ${on} onlayn`, letter: "#", color: "#3a8fd9" };
  }
  if (id === "saved") return { title: "Saqlanganlar", sub: "shaxsiy eslatmalar", icon: ICON_SAVED, color: "#3a8fd9" };
  if (id.startsWith("dm:")) {
    const uid = id.slice(3);
    const u = userBy(uid);
    const name = nameOf(uid);
    return {
      title: name + (u && u.status ? " " + u.status : ""),
      sub: !u ? "" : u.online ? (u.busy ? "🔕 band" : "onlayn") : "oflayn",
      letter: initials(name),
      color: colorFor(uid),
      online: u && u.online,
    };
  }
  const g = groupBy(id);
  if (!g) return { title: "?", sub: "", letter: "?", color: "#999" };
  return {
    title: g.name,
    sub: g.type === "channel" ? "kanal · " + nameOf(g.owner) : `guruh · ${g.members.length} a'zo`,
    letter: initials(g.name),
    color: colorFor(g.id),
  };
}

function setAvatar(box, info) {
  box.innerHTML = "";
  box.style.background = info.color;
  box.classList.toggle("on", !!info.online);
  if (info.icon) box.innerHTML = info.icon;
  else box.textContent = info.letter;
}
const personAvatar = (uid) => {
  const u = userBy(uid);
  return { letter: initials(nameOf(uid)), color: colorFor(uid), online: u && u.online };
};

// ================= Chatlar ro'yxati =================
function chatIds() {
  const ids = ["saved", "general", ...groups.map((g) => g.id)];
  const uids = new Set([...users.filter((u) => u.online).map((u) => u.uid), ...dmPartners]);
  uids.delete(me.uid);
  for (const p of uids) ids.push("dm:" + p);
  for (const p of secretPartners) ids.push("s:" + p);
  // Oxirgi xabar vaqti bo'yicha saralash (eng yangisi tepada)
  return ids
    .map((id, i) => ({ id, i, t: lastMsg[id] ? lastMsg[id].time : 0 }))
    .sort((a, b) => b.t - a.t || a.i - b.i)
    .map((x) => x.id);
}

function preview(id, m) {
  if (!m) return null;
  if (m.kind === "secret") return m.alert ? "⚠️ Skrinshot ogohlantirishi" : "Maxfiy xabar"; // matn ro'yxatda ko'rinmaydi
  const g = groupBy(m.chat);
  let prefix = "";
  if (m.from === me.uid && id !== "saved") prefix = "Siz: ";
  else if (m.kind === "general" || (g && g.type === "group")) prefix = firstName(m.from) + ": ";
  return prefix + m.text.split("\n")[0];
}

function renderList() {
  if (!me) return;
  const list = $("chatList");
  const q = $("searchInput").value.trim().toLowerCase();
  list.innerHTML = "";
  const ids = chatIds().filter((id) => {
    if (!q) return true;
    return chatInfo(id).title.toLowerCase().includes(q);
  });
  if (!ids.length) list.append(el("div", "list-empty", "Hech narsa topilmadi"));

  for (const id of ids) {
    const info = chatInfo(id);
    const m = lastMsg[id];
    const item = el("div", "chat-item" + (id === current ? " active" : ""));
    const av = el("div", "avatar");
    setAvatar(av, info);
    const box = el("div", "info");
    const row1 = el("div", "row");
    row1.append(el("div", "name", info.title));
    if (m) row1.append(el("span", "when", shortWhen(m.time)));
    const row2 = el("div", "row");
    row2.append(el("div", "sub", preview(id, m) || info.sub));
    if (unread[id]) row2.append(el("span", "badge", unread[id]));
    box.append(row1, row2);
    item.append(av, box);
    item.onclick = () => openChat(id);
    list.append(item);
  }
}
$("searchInput").addEventListener("input", renderList);

// ================= Chatni ochish =================
function openChat(id) {
  current = id;
  unread[id] = 0;
  if (isSecret(id)) secretPartners.add(id.slice(2));
  $("chat").classList.toggle("secret", isSecret(id));
  $("secretBtn").classList.toggle("hidden", !id.startsWith("dm:"));
  $("statsBtn").classList.toggle("hidden", isSecret(id));
  $("messages").innerHTML = ""; // oldingi chat xabarlari yangi chatda ko'rinib qolmasin
  shieldLatched = false;
  updateShield();
  $("chat").classList.remove("none");
  $("app").classList.add("in-chat");
  updateHeader();
  renderList();

  const g = groupBy(id);
  const readOnly = g && g.type === "channel" && g.owner !== me.uid;
  $("sendForm").classList.toggle("hidden", !!readOnly);
  $("readOnly").classList.toggle("hidden", !readOnly);

  socket.emit("open", id, (msgs) => {
    if (current !== id) return;
    if (isSecret(id)) msgs.forEach(stampExpiry);
    currentMsgs = msgs;
    renderMessages();
  });
  if (!readOnly) $("msgInput").focus();
}

function updateHeader() {
  if (!current) return;
  const info = chatInfo(current);
  $("chatTitle").textContent = info.title;
  $("chatSub").textContent = info.sub;
  setAvatar($("chatAvatar"), info);
}

$("backBtn").onclick = () => $("app").classList.remove("in-chat");
$("chatPeer").onclick = showPeerInfo;
$("statsBtn").onclick = showStats;
$("secretBtn").onclick = () => openChat("s:" + current.slice(3));

// ================= Xabarlar =================
function chatIdOf(m) {
  if (m.kind === "dm") return "dm:" + (m.from === me.uid ? m.to : m.from);
  if (m.kind === "secret") return "s:" + (m.from === me.uid ? m.to : m.from);
  return m.chat;
}

function renderMessages() {
  const box = $("messages");
  box.innerHTML = "";
  if (!currentMsgs.length) return box.append(el("div", "empty", "Hali xabarlar yo'q"));
  currentMsgs.forEach((m, i) => {
    if (i === 0 || !sameDay(currentMsgs[i - 1].time, m.time)) box.append(el("div", "day", dayLabel(m.time)));
    box.append(messageEl(m));
  });
  box.scrollTop = box.scrollHeight;
}

function messageEl(m) {
  const mine = m.from === me.uid;
  if (m.alert) {
    const a = el("div", "day shot-alert", `⚠️ ${mine ? "Siz" : firstName(m.from)} ${mine ? "skrinshot tugmasini bosdingiz" : m.text}`);
    a.dataset.id = m.id;
    return a;
  }
  const div = el("div", "msg" + (mine ? " mine" : ""));
  div.dataset.id = m.id;
  if (m.kind === "secret") {
    // Maxfiy xabarda nusxa olish / saqlash menyusi yo'q
    const time = el("div", "time", timeStr(m.time) + " · ");
    const left = el("span", "left", leftStr(m));
    time.append(left);
    div.append(el("div", "text", m.text), time);
    div.oncontextmenu = (e) => e.preventDefault();
    return div;
  }
  const g = m.kind === "group" ? groupBy(m.chat) : null;
  if (!mine && (m.kind === "general" || (g && g.type === "group"))) {
    const a = el("div", "author", nameOf(m.from));
    a.style.color = colorFor(m.from);
    div.append(a);
  }
  if (m.auto) div.append(el("div", "auto", "🤖 avto-javob"));
  div.append(el("div", "text", m.text), el("div", "time", timeStr(m.time)));
  const more = el("button", "more", "⋮");
  more.title = "Amallar";
  more.onclick = (e) => { e.stopPropagation(); showMsgMenu(m, div, more); };
  div.append(more);
  div.oncontextmenu = (e) => { e.preventDefault(); showMsgMenu(m, div, null, e); };
  return div;
}

socket.on("message", (m) => {
  const chat = chatIdOf(m);
  if (m.kind === "dm") dmPartners.add(chat.slice(3));
  if (m.kind === "secret") { secretPartners.add(chat.slice(2)); stampExpiry(m); }
  lastMsg[chat] = m;
  if (chat === current) {
    const box = $("messages");
    box.querySelector(".empty")?.remove();
    const prev = currentMsgs[currentMsgs.length - 1];
    if (!prev || !sameDay(prev.time, m.time)) box.append(el("div", "day", dayLabel(m.time)));
    currentMsgs.push(m);
    box.append(messageEl(m));
    box.scrollTop = box.scrollHeight;
  } else if (m.from !== me.uid) {
    unread[chat] = (unread[chat] || 0) + 1;
    toast(chatInfo(chat).title, preview(chat, m), () => openChat(chat));
  }
  renderList();
});

$("sendForm").addEventListener("submit", (e) => {
  e.preventDefault();
  const text = $("msgInput").value.trim();
  if (!text || !current) return;
  socket.emit("message", { to: current, text });
  $("msgInput").value = "";
});

// Lotin ⇄ Кирилл tugmasi (yozilayotgan matn uchun)
$("convertBtn").onclick = () => {
  const inp = $("msgInput");
  if (inp.value.trim()) inp.value = Translit.convert(inp.value);
  inp.focus();
};

// ---- "yozmoqda..." ----
let lastTyping = 0;
$("msgInput").addEventListener("input", () => {
  if (current === "saved") return;
  if (Date.now() - lastTyping > 1500) {
    socket.emit("typing", current);
    lastTyping = Date.now();
  }
});
socket.on("typing", ({ chat, from }) => {
  if (chat !== current) return;
  $("chatSub").textContent = chat.startsWith("dm:") ? "yozmoqda..." : `${firstName(from)} yozmoqda...`;
  clearTimeout(typingTimers[chat]);
  typingTimers[chat] = setTimeout(updateHeader, 2000);
});

// ================= MAXFIY CHAT =================
// 1) Xabarlar 5 daqiqadan keyin o'chadi (serverda ham, ekranda ham)
// 2) Skrinshotga qarshi: brauzer skrinshotni butunlay taqiqlay OLMAYDI, shuning uchun
//    xabarlar xira turadi (faqat kursor ostidagisi ochiladi) va oyna fokusni yo'qotsa yashiriladi
function isSecret(id) { return !!id && id.startsWith("s:"); }
function stampExpiry(m) { m.expiresAt = Date.now() + m.left; }
function leftStr(m) {
  const s = Math.max(0, Math.ceil((m.expiresAt - Date.now()) / 1000));
  return `⏳ ${Math.floor(s / 60)}:${pad(s % 60)}`;
}

function purgeSecrets() {
  if (!me) return;
  const now = Date.now();
  let listChanged = false;
  for (const id of Object.keys(lastMsg)) {
    if (isSecret(id) && lastMsg[id].expiresAt <= now) {
      delete lastMsg[id];
      unread[id] = 0;
      listChanged = true;
    }
  }
  if (listChanged) renderList();
  if (!isSecret(current)) return;
  const keep = currentMsgs.filter((m) => m.expiresAt > now);
  const gone = keep.length !== currentMsgs.length;
  currentMsgs = keep;
  if (gone && !keep.length) return renderMessages();
  const byId = new Map(keep.map((m) => [m.id, m]));
  $("messages").querySelectorAll("[data-id]").forEach((d) => {
    const m = byId.get(d.dataset.id);
    if (!m) return d.remove();
    const left = d.querySelector(".left");
    if (left) left.textContent = leftStr(m);
  });
}
setInterval(purgeSecrets, 1000);

let shieldLatched = false; // skrinshot tugmasidan keyin faqat bosilganda ochiladi
function updateShield() {
  const on = isSecret(current) && (shieldLatched || document.hidden || !document.hasFocus());
  $("chat").classList.toggle("shielded", on);
}
window.addEventListener("blur", updateShield);
window.addEventListener("focus", updateShield);
document.addEventListener("visibilitychange", updateShield);
$("shield").onclick = () => { shieldLatched = false; updateShield(); $("msgInput").focus(); };

function onShotKey(e) {
  if (!isSecret(current)) return;
  const k = e.key.toLowerCase();
  const shot = k === "printscreen" || (e.metaKey && e.shiftKey && ["s", "3", "4", "5"].includes(k));
  const print = (e.ctrlKey || e.metaKey) && k === "p";
  // Win / Cmd — skrinshot tugmalarining boshlanishi, shuning uchun darhol yashiramiz
  if (!shot && !print && k !== "meta") return;
  shieldLatched = true;
  updateShield();
  if (print) e.preventDefault();
  if (shot) {
    navigator.clipboard?.writeText("").catch(() => {}); // buferga tushgan rasmni o'chirishga urinish
    socket.emit("secret:shot", current);
  }
}
document.addEventListener("keydown", onShotKey, true);
document.addEventListener("keyup", (e) => { if (e.key === "PrintScreen") onShotKey(e); }, true);
for (const ev of ["copy", "cut", "dragstart"])
  $("messages").addEventListener(ev, (e) => { if (isSecret(current)) e.preventDefault(); });

function showSecretPicker() {
  const body = openModal("Maxfiy chat");
  body.append(el("div", "hint", "Xabarlar yuborilganidan 5 daqiqa keyin ikkala tomonda ham o'chadi. Nusxa olib bo'lmaydi. Kim bilan yozishasiz?"));
  const others = users.filter((u) => u.uid !== me.uid).sort((a, b) => b.online - a.online);
  if (!others.length) return body.append(el("div", "muted", "Hali boshqa foydalanuvchilar yo'q"));
  for (const u of others) body.append(personRow(u.uid, () => { closeModal(); openChat("s:" + u.uid); }));
}

// ================= Xabar menyusi =================
function showMsgMenu(m, div, btn, ev) {
  const menu = $("msgMenu");
  menu.innerHTML = "";
  const add = (label, fn) => {
    const it = el("div", "", label);
    it.onclick = () => { hideMsgMenu(); fn(); };
    menu.append(it);
  };
  add("📋  Nusxa olish", () => {
    navigator.clipboard?.writeText(m.text).then(
      () => toast("Nusxa olindi", m.text),
      () => toast("Xato", "Nusxa olib bo'lmadi")
    );
  });
  add("🔤  Lotin ⇄ Кирилл", () => {
    const old = div.querySelector(".alt");
    if (old) return old.remove();
    div.querySelector(".time").before(el("div", "alt", Translit.convert(m.text)));
  });
  add("⏰  Eslatma qo'yish", () => showReminderModal(m));
  if (current !== "saved")
    add("🔖  Saqlanganlarga yuborish", () => {
      socket.emit("message", { to: "saved", text: `↪ ${nameOf(m.from)}:\n${m.text}` });
      toast("Saqlandi", "Xabar Saqlanganlarga yuborildi");
    });

  menu.classList.remove("hidden");
  const r = btn ? btn.getBoundingClientRect() : { left: ev.clientX, bottom: ev.clientY, right: ev.clientX };
  const w = menu.offsetWidth, h = menu.offsetHeight;
  menu.style.left = Math.max(8, Math.min(r.right - w, innerWidth - w - 8)) + "px";
  menu.style.top = Math.max(8, Math.min(r.bottom + 4, innerHeight - h - 8)) + "px";
  if (!btn) menu.style.left = Math.min(r.left, innerWidth - w - 8) + "px";
}
function hideMsgMenu() { $("msgMenu").classList.add("hidden"); }
document.addEventListener("click", (e) => { if (!$("msgMenu").contains(e.target)) hideMsgMenu(); });
$("messages").addEventListener("scroll", hideMsgMenu);

// ================= YON MENYU =================
function openDrawer() { $("drawer").classList.add("open"); $("overlay").classList.remove("hidden"); }
function closeDrawer() { $("drawer").classList.remove("open"); $("overlay").classList.add("hidden"); }
$("menuBtn").onclick = openDrawer;
$("overlay").onclick = closeDrawer;

function renderDrawerHead() {
  if (!me) return;
  setAvatar($("drawerAvatar"), { letter: initials(me.name), color: colorFor(me.uid) });
  $("drawerName").textContent = me.name + (me.status ? " " + me.status : "");
  $("drawerSub").textContent = me.email || "";
  $("statusLink").textContent = me.status ? "Emoji-statusni o'zgartirish" : "Emoji-status o'rnatish";
}

$("statusLink").onclick = (e) => { e.preventDefault(); closeDrawer(); showStatusPicker(); };

document.querySelectorAll(".menu-item[data-action]").forEach((item) => {
  item.onclick = () => {
    closeDrawer();
    ({
      profile: showProfile,
      group: () => showCreate("group"),
      channel: () => showCreate("channel"),
      secret: showSecretPicker,
      contacts: showContacts,
      calls: showCalls,
      saved: () => openChat("saved"),
      reminders: showReminders,
      settings: showSettings,
    })[item.dataset.action]();
  };
});

// ================= OYNALAR (MODAL) =================
function openModal(title) {
  $("modalTitle").textContent = title;
  $("modalBody").innerHTML = "";
  $("modalWrap").classList.remove("hidden");
  return $("modalBody");
}
function closeModal() { $("modalWrap").classList.add("hidden"); }
$("modalClose").onclick = closeModal;
$("modalWrap").onclick = (e) => { if (e.target === $("modalWrap")) closeModal(); };
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") { closeModal(); closeDrawer(); hideMsgMenu(); }
});

const saveProfile = (changes) => socket.emit("profile", changes);

function field(placeholder, value, max) {
  const f = el("input", "field");
  f.placeholder = placeholder;
  f.value = value || "";
  if (max) f.maxLength = max;
  return f;
}
function infoRow(label, value) {
  const r = el("div", "info-row");
  r.append(el("div", "", value), el("div", "sub", label));
  return r;
}

// --- Emoji-status ---
function showStatusPicker() {
  const body = openModal("Emoji-status");
  const grid = el("div", "emoji-grid");
  for (const em of ["✕", ...EMOJIS]) {
    const b = el("button", em === me.status ? "sel" : "", em);
    if (em === "✕") b.title = "Statusni olib tashlash";
    b.onclick = () => { saveProfile({ status: em === "✕" ? "" : em }); closeModal(); };
    grid.append(b);
  }
  body.append(grid);
}

// --- Mening profilim ---
function showProfile() {
  const body = openModal("Mening profilim");
  const top = el("div", "profile-top");
  const av = el("div", "avatar");
  setAvatar(av, { letter: initials(me.name), color: colorFor(me.uid) });
  top.append(av, el("div", "nm", me.name + (me.status ? " " + me.status : "")), el("div", "sub", me.email || ""));

  const first = field("Ism", me.first, 30);
  const last = field("Familiya", me.last, 30);
  const bio = field("O'zingiz haqingizda bir necha so'z", me.bio, 140);
  const statusBtn = el("button", "btn light", "Emoji-statusni tanlash");
  statusBtn.onclick = showStatusPicker;
  const err = el("div", "error");
  const save = el("button", "btn", "Saqlash");
  save.onclick = () => {
    if (!first.value.trim()) return (err.textContent = "Ism bo'sh bo'lmasligi kerak");
    request("profile", { first: first.value, last: last.value, bio: bio.value }, (res) => {
      if (!res.ok) return (err.textContent = res.error);
      closeModal();
      toast("Profil", "O'zgarishlar saqlandi");
    });
  };
  body.append(top, el("label", "lbl", "Ism va familiya"), first, last, el("label", "lbl", "Bio"), bio, statusBtn, err, save);
}

// --- Suhbatdosh / guruh haqida ---
function showPeerInfo() {
  if (!current) return;
  const info = chatInfo(current);
  const body = openModal("Ma'lumot");
  const top = el("div", "profile-top");
  const av = el("div", "avatar");
  setAvatar(av, info);
  top.append(av, el("div", "nm", info.title), el("div", "sub", info.sub));
  body.append(top);

  if (current.startsWith("dm:")) {
    const u = userBy(current.slice(3));
    if (u && u.bio) body.append(infoRow("Bio", u.bio));
    if (u && u.busy) body.append(infoRow("Holat", "🔕 Bandman rejimi yoqilgan"));
  } else if (current.startsWith("g:")) {
    const g = groupBy(current);
    body.append(infoRow("Yaratuvchi", nameOf(g.owner)), infoRow("Yaratilgan", dateStr(g.created)));
    if (g.type === "group") {
      body.append(el("label", "lbl", "A'zolar"));
      for (const p of g.members) body.append(personRow(p));
    }
  }
}

function personRow(uid, onClick) {
  const u = userBy(uid);
  const row = el("div", "pick");
  const av = el("div", "avatar");
  setAvatar(av, personAvatar(uid));
  const txt = el("div", "grow");
  txt.append(
    el("div", "", nameOf(uid) + (u && u.status ? " " + u.status : "") + (uid === me.uid ? " (siz)" : "")),
    el("div", "sub", u ? (u.online ? "onlayn" : "oflayn") : "")
  );
  row.append(av, txt);
  if (onClick) row.onclick = onClick;
  return row;
}

// --- Guruh / kanal yaratish ---
function showCreate(type) {
  const isGroup = type === "group";
  const body = openModal(isGroup ? "Guruh yaratish" : "Kanal yaratish");
  const name = field(isGroup ? "Guruh nomi" : "Kanal nomi", "", 40);
  body.append(el("label", "lbl", "Nomi"), name);

  const checks = [];
  if (isGroup) {
    body.append(el("label", "lbl", "A'zolarni tanlang"));
    const others = users.filter((u) => u.uid !== me.uid).sort((a, b) => b.online - a.online);
    if (!others.length) body.append(el("div", "muted", "Hali boshqa foydalanuvchilar yo'q"));
    for (const u of others) {
      const row = personRow(u.uid);
      const lbl = el("label", row.className);
      lbl.append(...row.childNodes);
      const cb = el("input");
      cb.type = "checkbox";
      cb.value = u.uid;
      checks.push(cb);
      lbl.append(cb);
      body.append(lbl);
    }
  } else {
    body.append(el("div", "hint", "Kanalni hamma ko'radi, lekin faqat siz yoza olasiz."));
  }

  const err = el("div", "error");
  const btn = el("button", "btn", "Yaratish");
  btn.onclick = () => {
    const members = checks.filter((c) => c.checked).map((c) => c.value);
    socket.emit("createGroup", { type, name: name.value, members }, (res) => {
      if (!res.ok) return (err.textContent = res.error);
      closeModal();
      openChat(res.id);
    });
  };
  body.append(err, btn);
  name.focus();
}

// --- Kontaktlar ---
function showContacts() {
  const body = openModal("Kontaktlar");
  const others = users.filter((u) => u.uid !== me.uid).sort((a, b) => b.online - a.online);
  if (!others.length) return body.append(el("div", "muted", "Hali boshqa foydalanuvchilar yo'q"));
  for (const u of others) body.append(personRow(u.uid, () => { closeModal(); openChat("dm:" + u.uid); }));
}

// --- Qo'ng'iroqlar ---
function showCalls() {
  const body = openModal("Qo'ng'iroqlar");
  body.append(el("div", "muted", "Qo'ng'iroqlar tarixi bo'sh.\nOvozli qo'ng'iroqlar keyingi versiyada qo'shiladi."));
}

// --- Sozlamalar ---
function showSettings() {
  const body = openModal("Sozlamalar");

  const size = localStorage.getItem("font") || 15;
  const sizeLbl = el("label", "lbl", `Matn o'lchami: ${size}px`);
  const range = el("input");
  range.type = "range";
  range.min = 12;
  range.max = 22;
  range.value = size;
  range.oninput = () => {
    localStorage.setItem("font", range.value);
    sizeLbl.textContent = `Matn o'lchami: ${range.value}px`;
    applySettings();
  };

  const toggleRow = (label, checked, onChange) => {
    const row = el("label", "pick");
    const t = el("input");
    t.type = "checkbox";
    t.className = "toggle";
    t.checked = checked;
    t.onchange = () => onChange(t.checked);
    row.append(el("span", "grow", label), t);
    return { row, t };
  };

  const dark = toggleRow("Tungi rejim", document.body.classList.contains("dark"), (v) => {
    localStorage.setItem("dark", v ? "1" : "0");
    applySettings();
  });

  // Bandman rejimi (avto-javob)
  const busy = toggleRow("🔕 Bandman rejimi", me.autoReply.on, () => {});
  const text = el("textarea", "field");
  text.maxLength = 300;
  text.value = me.autoReply.text;
  const saveBusy = el("button", "btn", "Saqlash");
  saveBusy.onclick = () => {
    saveProfile({ autoReply: { on: busy.t.checked, text: text.value } });
    toast("Bandman rejimi", busy.t.checked ? "Yoqildi" : "O'chirildi");
  };

  const out = el("button", "btn danger", "Chiqish");
  out.onclick = logout;

  body.append(
    sizeLbl, range,
    el("label", "lbl", "Ko'rinish"), dark.row,
    el("label", "lbl", "Avto-javob"), busy.row, text,
    el("div", "hint", "Yoqilsa, sizga shaxsiy xabar yozganlarga shu matn avtomatik yuboriladi (har bir odamga 10 daqiqada bir marta)."),
    saveBusy, out
  );
}

// ================= ESLATMALAR =================
const remKey = () => "reminders:" + me.uid;
const loadReminders = () => JSON.parse(localStorage.getItem(remKey()) || "[]");
const storeReminders = (list) => localStorage.setItem(remKey(), JSON.stringify(list));
let remTimers = [];

function scheduleReminders() {
  remTimers.forEach(clearTimeout);
  remTimers = loadReminders().map((r) =>
    setTimeout(() => fireReminder(r), Math.min(Math.max(0, r.at - Date.now()), 2 ** 31 - 1))
  );
}

function fireReminder(r) {
  if (r.at > Date.now() + 1000) return scheduleReminders(); // juda uzoq eslatma — qayta rejalashtirish
  storeReminders(loadReminders().filter((x) => x.id !== r.id));
  toast("⏰ Eslatma · " + r.chatTitle, r.text, () => openChat(r.chat));
  if (window.Notification && Notification.permission === "granted") new Notification("⏰ Eslatma", { body: r.text });
}

function addReminder(at, m) {
  const list = loadReminders();
  list.push({ id: Date.now(), at, text: m.text, chat: current, chatTitle: chatInfo(current).title });
  storeReminders(list);
  scheduleReminders();
  if (window.Notification && Notification.permission === "default") Notification.requestPermission();
  toast("Eslatma qo'yildi", `${dayLabel(at)}, ${timeStr(at)}`);
}

function showReminderModal(m) {
  const body = openModal("Eslatma qo'yish");
  body.append(el("div", "quote", m.text), el("label", "lbl", "Qachon eslatay?"));
  const chips = el("div", "chips");
  const tomorrow9 = new Date();
  tomorrow9.setDate(tomorrow9.getDate() + 1);
  tomorrow9.setHours(9, 0, 0, 0);
  const options = [
    ["10 daqiqadan keyin", Date.now() + 10 * 6e4],
    ["30 daqiqadan keyin", Date.now() + 30 * 6e4],
    ["1 soatdan keyin", Date.now() + 60 * 6e4],
    ["3 soatdan keyin", Date.now() + 180 * 6e4],
    ["Ertaga 09:00", tomorrow9.getTime()],
  ];
  for (const [label, at] of options) {
    const b = el("button", "", label);
    b.onclick = () => { addReminder(at, m); closeModal(); };
    chips.append(b);
  }
  const custom = el("input", "field");
  custom.type = "datetime-local";
  const err = el("div", "error");
  const ok = el("button", "btn", "Shu vaqtga qo'yish");
  ok.onclick = () => {
    const at = new Date(custom.value).getTime();
    if (!at || at <= Date.now()) return (err.textContent = "Kelajakdagi vaqtni tanlang");
    addReminder(at, m);
    closeModal();
  };
  body.append(chips, el("label", "lbl", "Yoki aniq vaqt"), custom, err, ok);
}

function showReminders() {
  const body = openModal("Eslatmalar");
  const list = loadReminders().sort((a, b) => a.at - b.at);
  if (!list.length)
    return body.append(el("div", "muted", "Eslatmalar yo'q.\nIstalgan xabarning ⋮ menyusidan\n«Eslatma qo'yish»ni tanlang."));
  for (const r of list) {
    const row = el("div", "reminder");
    const txt = el("div", "grow");
    txt.append(el("div", "txt", r.text), el("div", "sub", `${dayLabel(r.at)}, ${timeStr(r.at)} · ${r.chatTitle}`));
    txt.style.cursor = "pointer";
    txt.onclick = () => { closeModal(); openChat(r.chat); };
    const del = el("button", "icon-btn", "✕");
    del.title = "O'chirish";
    del.onclick = () => {
      storeReminders(loadReminders().filter((x) => x.id !== r.id));
      scheduleReminders();
      showReminders();
    };
    row.append(txt, del);
    body.append(row);
  }
}

// ================= CHAT STATISTIKASI =================
function showStats() {
  const body = openModal("Chat statistikasi");
  const msgs = currentMsgs;
  if (!msgs.length) return body.append(el("div", "muted", "Bu chatda hali xabarlar yo'q"));

  const byUser = {};
  const byHour = new Array(24).fill(0);
  const days = new Set();
  let chars = 0;
  for (const m of msgs) {
    byUser[m.from] = (byUser[m.from] || 0) + 1;
    byHour[new Date(m.time).getHours()]++;
    days.add(new Date(m.time).toDateString());
    chars += m.text.length;
  }
  const topHour = byHour.indexOf(Math.max(...byHour));

  const big = el("div", "stat-big");
  const cell = (num, label) => { const d = el("div"); d.append(el("b", "", num), el("span", "sub", label)); return d; };
  big.append(
    cell(msgs.length, "jami xabar"),
    cell(days.size, "faol kun"),
    cell(`${pad(topHour)}:00`, "eng faol soat"),
    cell(Math.round(chars / msgs.length), "o'rtacha belgi")
  );
  body.append(big, el("div", "hint", "Birinchi xabar: " + dateStr(msgs[0].time)), el("label", "lbl", "Kim ko'proq yozgan"));

  const sorted = Object.entries(byUser).sort((a, b) => b[1] - a[1]).slice(0, 10);
  const max = sorted[0][1];
  for (const [uid, n] of sorted) {
    const row = el("div", "bar-row");
    row.append(el("div", "", `${nameOf(uid)} — ${n} (${Math.round((n / msgs.length) * 100)}%)`));
    const bar = el("div", "bar");
    bar.style.width = (n / max) * 100 + "%";
    bar.style.background = colorFor(uid);
    row.append(bar);
    body.append(row);
  }
}
