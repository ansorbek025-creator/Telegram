const express = require("express");
const http = require("http");
const path = require("path");
const fs = require("fs");
const os = require("os");
const crypto = require("crypto");
const { Server } = require("socket.io");

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static(path.join(__dirname, "public")));
const PORT = process.env.PORT || 3000;

// ================= Ma'lumotlar (data.json faylida saqlanadi) =================
const DATA_FILE = path.join(__dirname, "data.json");
let db = { accounts: {}, userSeq: 1, sessions: {}, history: {}, groups: {}, groupSeq: 1, msgSeq: 1 };
try {
  db = { ...db, ...JSON.parse(fs.readFileSync(DATA_FILE, "utf8")) };
} catch {
  // fayl hali yo'q — yangi baza
}
let saveTimer = null;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    fs.writeFile(DATA_FILE, JSON.stringify(db), (err) => {
      if (err) console.error("Saqlashda xato:", err.message);
    });
  }, 300);
}

const online = new Map(); // foydalanuvchi ID -> ochiq oynalar soni
const lastAutoReply = new Map(); // "kimdan>kimga" -> vaqt (avto-javob spam bo'lmasligi uchun)
const MAX_HISTORY = 2000;

const clean = (s, n) => String(s || "").trim().slice(0, n);

// Gmail (elektron pochta): kichik harfga keltiriladi va tekshiriladi
const normEmail = (s) => String(s || "").trim().toLowerCase().slice(0, 100);
const validEmail = (e) => /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/.test(e);
const findByEmail = (email) => Object.values(db.accounts).find((a) => a.email === normEmail(email));

function publicUser(a) {
  return {
    uid: a.uid,
    first: a.first,
    last: a.last,
    name: (a.first + " " + a.last).trim(),
    status: a.status,
    bio: a.bio,
    busy: !!(a.autoReply && a.autoReply.on),
    online: online.has(a.uid),
  };
}
// Gmail faqat egasiga ko'rinadi, boshqalarga yuborilmaydi
const privateMe = (a) => ({ ...publicUser(a), email: a.email, autoReply: a.autoReply });

function broadcastUsers() {
  io.to("general").emit("users", Object.values(db.accounts).map(publicUser));
}

/*
  Mijoz tomonidagi chat ID lari:
    "general"       — umumiy chat
    "saved"         — Saqlanganlar
    "dm:<uid>"      — shaxsiy chat
    "g:<raqam>"     — guruh yoki kanal
    "s:<uid>"       — maxfiy chat (xabarlar o'zi o'chadi)
*/
function chatKey(me, chat) {
  if (chat === "general") return "general";
  if (chat === "saved") return "saved:" + me;
  if (chat.startsWith("dm:")) {
    const other = chat.slice(3);
    if (other === me || !db.accounts[other]) return null;
    return "dm:" + [me, other].sort().join("|");
  }
  if (chat.startsWith("s:")) {
    const other = chat.slice(2);
    if (other === me || !db.accounts[other]) return null;
    return "secret:" + [me, other].sort().join("|");
  }
  if (chat.startsWith("g:")) {
    const g = db.groups[chat];
    if (!g) return null;
    if (g.type === "group" && !g.members.includes(me)) return null;
    return chat;
  }
  return null;
}

function groupsFor(uid) {
  return Object.values(db.groups).filter((g) => g.type === "channel" || g.members.includes(uid));
}

function sendGroupsToAll() {
  for (const uid of online.keys()) io.to("u:" + uid).emit("groups", groupsFor(uid));
}

// Har bir chatning oxirgi xabari (chatlar ro'yxati uchun)
function chatsSummary(uid) {
  const out = {};
  for (const [key, msgs] of Object.entries(db.history)) {
    if (!msgs.length) continue;
    let id = null;
    if (key === "general") id = "general";
    else if (key === "saved:" + uid) id = "saved";
    else if (key.startsWith("dm:")) {
      const [a, b] = key.slice(3).split("|");
      if (a === uid) id = "dm:" + b;
      else if (b === uid) id = "dm:" + a;
    } else if (key.startsWith("g:") && chatKey(uid, key)) id = key;
    if (id) out[id] = msgs[msgs.length - 1];
  }
  for (const [key, msgs] of secrets) {
    const [a, b] = key.slice("secret:".length).split("|");
    if (a === uid || b === uid) out["s:" + (a === uid ? b : a)] = withLeft(msgs[msgs.length - 1]);
  }
  return out;
}

// ================= Maxfiy chat =================
// Xabarlar faqat xotirada turadi (data.json ga HECH QACHON yozilmaydi) va 5 daqiqadan keyin o'chadi
const SECRET_TTL = Number(process.env.SECRET_TTL_MS) || 5 * 60 * 1000;
const secrets = new Map(); // "secret:<uid>|<uid>" -> [xabarlar]
let secretSeq = 1;

// Mijoz soati noto'g'ri bo'lishi mumkin, shuning uchun qolgan vaqtni (ms) yuboramiz
const withLeft = ({ expires, ...m }) => ({ ...m, left: Math.max(0, expires - Date.now()) });

function sendSecret(key, from, to, text, extra) {
  const now = Date.now();
  const msg = { id: "s" + secretSeq++, kind: "secret", chat: "s:" + to, from, to, text, time: now, expires: now + SECRET_TTL, ...extra };
  if (!secrets.has(key)) secrets.set(key, []);
  secrets.get(key).push(msg);
  setTimeout(() => {
    const rest = (secrets.get(key) || []).filter((m) => m !== msg);
    if (rest.length) secrets.set(key, rest);
    else secrets.delete(key);
  }, SECRET_TTL);
  emitTo([from, to], "message", withLeft(msg));
}

function store(key, msg) {
  if (!db.history[key]) db.history[key] = [];
  const h = db.history[key];
  h.push(msg);
  if (h.length > MAX_HISTORY) h.splice(0, h.length - MAX_HISTORY);
  save();
}

// Bir nechta foydalanuvchiga yuborish
function emitTo(uids, event, data) {
  let target = io;
  for (const p of uids) target = target.to("u:" + p);
  target.emit(event, data);
}

// Kompyuterning lokal tarmoqdagi manzili (telefondan Wi-Fi orqali kirish uchun)
function lanAddress() {
  for (const list of Object.values(os.networkInterfaces()))
    for (const n of list || []) if (n.family === "IPv4" && !n.internal) return n.address;
  return "localhost";
}

// ================= Parol va sessiyalar =================
// Parol ochiq saqlanmaydi: tasodifiy "tuz" (salt) bilan scrypt hash qilinadi
function hashPassword(password, salt = crypto.randomBytes(16).toString("hex")) {
  return { salt, hash: crypto.scryptSync(String(password), salt, 32).toString("hex") };
}
function checkPassword(acc, password) {
  if (!acc.pass) return false;
  const { hash } = hashPassword(password, acc.pass.salt);
  return crypto.timingSafeEqual(Buffer.from(hash, "hex"), Buffer.from(acc.pass.hash, "hex"));
}
// Sessiya tokeni: sahifa yangilanganda parolsiz qayta kirish uchun (brauzerda saqlanadi)
function newSession(uid) {
  const token = crypto.randomBytes(24).toString("hex");
  db.sessions[token] = { uid, created: Date.now() };
  save();
  return token;
}

// Socketni hisobga kiritish
function loginSocket(socket, acc) {
  const uid = acc.uid;
  if (socket.data.uid !== uid) {
    if (socket.data.uid) return { ok: false, error: "Avval chiqing" };
    socket.data.uid = uid;
    socket.join("general");
    socket.join("u:" + uid);
    online.set(uid, (online.get(uid) || 0) + 1);
  }
  setTimeout(broadcastUsers, 0);
  return { ok: true, me: privateMe(acc), groups: groupsFor(uid), chats: chatsSummary(uid) };
}

// ================= Socket hodisalari =================
io.on("connection", (socket) => {
  const myId = () => socket.data.uid;
  const myAcc = () => db.accounts[socket.data.uid];

  // Ro'yxatdan o'tish: ism, familiya, Gmail, parol
  socket.on("register", ({ first, last, email, password } = {}, ack) => {
    if (typeof ack !== "function") return;
    first = clean(first, 30);
    last = clean(last, 30);
    email = normEmail(email);
    password = String(password || "");
    if (!first) return ack({ ok: false, error: "Ismingizni kiriting" });
    if (!validEmail(email)) return ack({ ok: false, error: "Gmail manzili noto'g'ri (masalan: ism@gmail.com)" });
    if (password.length < 6) return ack({ ok: false, error: "Parol kamida 6 belgidan iborat bo'lsin" });
    if (findByEmail(email))
      return ack({ ok: false, error: "Bu Gmail allaqachon ro'yxatdan o'tgan. «Kirish» bo'limidan kiring." });

    const uid = "u" + db.userSeq++;
    const acc = (db.accounts[uid] = {
      uid,
      email,
      first,
      last,
      pass: hashPassword(password),
      status: "",
      bio: "",
      autoReply: { on: false, text: "Hozir bandman, keyinroq javob beraman." },
      created: Date.now(),
    });
    save();
    const res = loginSocket(socket, acc);
    ack(res.ok ? { ...res, token: newSession(uid) } : res);
  });

  // Kirish: Gmail va parol
  socket.on("login", ({ email, password } = {}, ack) => {
    if (typeof ack !== "function") return;
    if (!validEmail(normEmail(email))) return ack({ ok: false, error: "Gmail manzilini to'g'ri kiriting" });
    const acc = findByEmail(email);
    if (!acc) return ack({ ok: false, error: "Bu Gmail ro'yxatdan o'tmagan. Avval ro'yxatdan o'ting." });
    if (!checkPassword(acc, password)) return ack({ ok: false, error: "Parol noto'g'ri" });
    const res = loginSocket(socket, acc);
    ack(res.ok ? { ...res, token: newSession(acc.uid) } : res);
  });

  // Saqlangan sessiya bilan avtomatik kirish
  socket.on("resume", (token, ack) => {
    if (typeof ack !== "function") return;
    const s = db.sessions[String(token || "")];
    const acc = s && db.accounts[s.uid];
    if (!acc) return ack({ ok: false, error: "Sessiya topilmadi" });
    ack(loginSocket(socket, acc));
  });

  // Chiqish: sessiyani o'chirish
  socket.on("logout", (token, ack) => {
    delete db.sessions[String(token || "")];
    save();
    if (typeof ack === "function") ack({ ok: true });
  });

  // Profil: ism, familiya, emoji-status, bio, avto-javob
  socket.on("profile", (p = {}, ack) => {
    const acc = myAcc();
    if (!acc) return;
    if (p.first !== undefined || p.last !== undefined) {
      const first = p.first !== undefined ? clean(p.first, 30) : acc.first;
      const last = p.last !== undefined ? clean(p.last, 30) : acc.last;
      if (!first) return typeof ack === "function" && ack({ ok: false, error: "Ism bo'sh bo'lmasligi kerak" });
      acc.first = first;
      acc.last = last;
    }
    if (p.status !== undefined) acc.status = clean(p.status, 8);
    if (p.bio !== undefined) acc.bio = clean(p.bio, 140);
    if (p.autoReply) {
      acc.autoReply = {
        on: !!p.autoReply.on,
        text: clean(p.autoReply.text, 300) || "Hozir bandman, keyinroq javob beraman.",
      };
    }
    save();
    socket.emit("me", privateMe(acc));
    broadcastUsers();
    if (typeof ack === "function") ack({ ok: true });
  });

  // Chatni ochish: tarixni qaytarish
  socket.on("open", (chat, ack) => {
    if (typeof ack !== "function") return;
    const me = myId();
    const key = me && chatKey(me, String(chat));
    if (key && key.startsWith("secret:")) return ack((secrets.get(key) || []).map(withLeft));
    ack((key && db.history[key]) || []);
  });

  socket.on("message", ({ to, text } = {}) => {
    const me = myId();
    text = clean(text, 4000);
    to = String(to || "");
    if (!me || !text) return;
    const key = chatKey(me, to);
    if (!key) return;
    if (key.startsWith("secret:")) return sendSecret(key, me, to.slice(2), text);

    const kind = to === "general" ? "general" : to === "saved" ? "saved" : to.startsWith("dm:") ? "dm" : "group";
    const g = kind === "group" ? db.groups[to] : null;
    if (g && g.type === "channel" && g.owner !== me) return; // kanalga faqat egasi yozadi

    const msg = { id: db.msgSeq++, kind, chat: to, from: me, text, time: Date.now() };
    if (kind === "dm") msg.to = to.slice(3);
    store(key, msg);

    if (kind === "general") io.to("general").emit("message", msg);
    else if (kind === "saved") io.to("u:" + me).emit("message", msg);
    else if (kind === "dm") {
      emitTo([me, msg.to], "message", msg);
      maybeAutoReply(me, msg.to, key);
    } else if (g.type === "channel") io.to("general").emit("message", msg);
    else emitTo(g.members, "message", msg);
  });

  // Maxfiy chatda skrinshot tugmasi bosilsa, ikkala tomonga ogohlantirish chiqadi
  let lastShotAlert = 0;
  socket.on("secret:shot", (chat) => {
    const me = myId();
    chat = String(chat || "");
    const key = me && chat.startsWith("s:") && chatKey(me, chat);
    if (!key || Date.now() - lastShotAlert < 5000) return;
    lastShotAlert = Date.now();
    sendSecret(key, me, chat.slice(2), "skrinshot tugmasini bosdi", { alert: true });
  });

  // "Bandman" rejimi: qabul qiluvchi band bo'lsa, avtomatik javob qaytadi (10 daqiqada bir marta)
  function maybeAutoReply(from, to, key) {
    const target = db.accounts[to];
    if (!target || !target.autoReply || !target.autoReply.on) return;
    const k = to + ">" + from;
    if (Date.now() - (lastAutoReply.get(k) || 0) < 10 * 60 * 1000) return;
    lastAutoReply.set(k, Date.now());
    setTimeout(() => {
      const reply = {
        id: db.msgSeq++,
        kind: "dm",
        chat: "dm:" + from,
        from: to,
        to: from,
        text: target.autoReply.text,
        time: Date.now(),
        auto: true,
      };
      store(key, reply);
      emitTo([from, to], "message", reply);
    }, 700);
  }

  // Guruh yoki kanal yaratish
  socket.on("createGroup", ({ type, name, members } = {}, ack) => {
    if (typeof ack !== "function") return;
    const me = myId();
    name = clean(name, 40);
    if (!me) return ack({ ok: false, error: "Avval kiring" });
    if (!name) return ack({ ok: false, error: "Nom kiriting" });
    type = type === "channel" ? "channel" : "group";
    const id = "g:" + db.groupSeq++;
    const set = new Set([me]);
    if (type === "group" && Array.isArray(members))
      members.forEach((m) => db.accounts[m] && set.add(m));
    db.groups[id] = { id, type, name, owner: me, members: [...set], created: Date.now() };
    save();
    sendGroupsToAll();
    ack({ ok: true, id });
  });

  socket.on("typing", (chat) => {
    const me = myId();
    if (!me) return;
    chat = String(chat || "");
    const data = { chat, from: me };
    if (chat === "general") socket.to("general").emit("typing", data);
    else if (chat.startsWith("dm:")) io.to("u:" + chat.slice(3)).emit("typing", { chat: "dm:" + me, from: me });
    else if (chat.startsWith("s:")) io.to("u:" + chat.slice(2)).emit("typing", { chat: "s:" + me, from: me });
    else if (chat.startsWith("g:")) {
      const g = db.groups[chat];
      if (g && g.type === "group" && g.members.includes(me))
        g.members.filter((m) => m !== me).forEach((m) => io.to("u:" + m).emit("typing", data));
    }
  });

  socket.on("disconnect", () => {
    const me = myId();
    if (!me) return;
    const n = (online.get(me) || 1) - 1;
    if (n <= 0) online.delete(me);
    else online.set(me, n);
    broadcastUsers();
  });
});

server.on("error", (err) => {
  if (err.code === "EADDRINUSE") {
    console.error(`\n❌ ${PORT}-port band! Eski server hali ishlayapti — uni yoping yoki boshqa port tanlang.\n`);
    process.exit(1);
  }
  throw err;
});
server.listen(PORT, () => {
  console.log(`Messenjer ishga tushdi:`);
  console.log(`  Shu kompyuterda:  http://localhost:${PORT}`);
  console.log(`  Telefondan (Wi-Fi): http://${lanAddress()}:${PORT}`);
});
