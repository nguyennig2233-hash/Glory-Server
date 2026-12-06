// Máy chủ "Glory Social" tự host: tài khoản theo tên, bạn bè, trạng thái đang chơi, hồ sơ.
// Không cần thư viện ngoài. Chạy: node glory-server.js   (PORT=8787, GLORY_DATA=./data.json, TRUST_PROXY=1 nếu đứng sau proxy)
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const Coins = require('./coins.js');
const Shards = require('./shards.js'), Eco = require('./economy.js'), Shop = require('./shop.js');
const Cosm = require('./cosmetics.js');

process.on('uncaughtException', (e) => console.error('uncaught', e)); process.on('unhandledRejection', (e) => console.error('unhandled', e));
const PORT = +process.env.PORT || 8787;
const FILE = process.env.GLORY_DATA || path.join(__dirname, 'data.json');
const ONLINE_MS = 45_000;
const PREMIUM_ONLY = /^(1|true|yes)$/i.test(process.env.PREMIUM_ONLY || '');
const MC_PROFILE = process.env.MC_PROFILE_URL || 'https://api.minecraftservices.com/minecraft/profile';
const ADMIN_TOKEN = process.env.ADMIN_TOKEN || '';          // đặt biến này để được phép phát hành key Premium
const Partners = require('./partners.js');
const Ranks = require('./ranks.js');
const KEY_RE = /^(GLR_[A-Za-z0-9]{10}@\d{3}|GLR-(COAL|COPPER|IRON|SILVER|GOLD|DIAMOND|NETHERITE)-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4})$/;
const NAME_RE = /^[A-Za-z0-9_]{3,16}$/;

let db = { users: {}, rel: {}, keys: {} };
try { db = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch {}
db.keys ||= {}; db.titles ||= []; db.news ||= null; db.audit ||= []; db.maint ||= { on: false }; db.capes ||= {}; db.cosm ||= {}; db.partners ||= {}; db.scode ||= {}; db.econ ||= { fees: 0, cut: 0, sales: 0, n: 0 };
let dirty = false;
const touch = () => { dirty = true; };

// Lưu trữ bền vững cho host miễn phí (Render...) nơi ổ đĩa bị xoá mỗi lần khởi động: Upstash Redis qua REST (miễn phí).
// Mỗi người dùng một khóa riêng (giới hạn 1MB / yêu cầu), chỉ ghi phần thay đổi. Không đặt biến thì dùng file JSON như cũ.
const UP_URL = (process.env.UPSTASH_REDIS_REST_URL || '').replace(/\/+$/, ''), UP_TOK = process.env.UPSTASH_REDIS_REST_TOKEN || '';
const remote = !!(UP_URL && UP_TOK);
const savedRemote = new Map();                                   // khóa -> chuỗi đã lưu lần cuối
async function upPipe(cmds) {
  const r = await fetch(UP_URL + '/pipeline', { method: 'POST', headers: { Authorization: 'Bearer ' + UP_TOK, 'Content-Type': 'application/json' }, body: JSON.stringify(cmds), signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error('upstash_' + r.status);
  const j = await r.json(); if (j.some((x) => x && x.error)) throw new Error('upstash_cmd');
  return j.map((x) => x.result);
}
async function loadRemote() {
  const [meta, ids] = await upPipe([['GET', 'glory:meta'], ['SMEMBERS', 'glory:ids']]);
  const m = meta ? JSON.parse(meta) : {};
  db = { users: {}, rel: m.rel || {}, keys: m.keys || {}, titles: m.titles || [], news: m.news || null, audit: m.audit || [], maint: m.maint || { on: false }, scode: m.scode || {}, econ: m.econ || { fees: 0, cut: 0, sales: 0, n: 0 } }; savedRemote.set('glory:meta', meta || '');
  db.capes = {}; db.cosm = {}; db.files = {}; db.partners = {};
  const kids = (await upPipe([['SMEMBERS', 'glory:kids']]))[0] || [];
  for (let i = 0; i < kids.length; i += 20) {
    const part = kids.slice(i, i + 20), vals = (await upPipe([['MGET', ...part.map((x) => 'glory:k:' + x)]]))[0];
    part.forEach((id, k) => { if (vals[k]) { try { db.cosm[id] = JSON.parse(vals[k]); savedRemote.set('glory:k:' + id, vals[k]); } catch {} } });
  }
  const cids = (await upPipe([['SMEMBERS', 'glory:cids']]))[0] || [];
  for (let i = 0; i < cids.length; i += 100) {
    const part = cids.slice(i, i + 100), vals = (await upPipe([['MGET', ...part.map((x) => 'glory:c:' + x)]]))[0];
    part.forEach((id, k) => { if (vals[k]) { try { (db.capes ||= {})[id] = JSON.parse(vals[k]); savedRemote.set('glory:c:' + id, vals[k]); } catch {} } });
  }
  const pids = (await upPipe([['SMEMBERS', 'glory:pids']]))[0] || [];
  for (let i = 0; i < pids.length; i += 10) {
    const part = pids.slice(i, i + 10), vals = (await upPipe([['MGET', ...part.map((x) => 'glory:p:' + x)]]))[0];
    part.forEach((id, k) => { if (vals[k]) { try { db.partners[id] = JSON.parse(vals[k]); savedRemote.set('glory:p:' + id, vals[k]); } catch {} } });
  }
  for (let i = 0; i < (ids || []).length; i += 100) {
    const part = ids.slice(i, i + 100), vals = (await upPipe([['MGET', ...part.map((x) => 'glory:u:' + x)]]))[0];
    part.forEach((id, k) => { if (vals[k]) { try { db.users[id] = JSON.parse(vals[k]); savedRemote.set('glory:u:' + id, vals[k]); } catch {} } });
  }
  db.keys ||= {}; db.titles ||= []; db.news ||= null; db.audit ||= []; db.maint ||= { on: false }; db.capes ||= {}; db.cosm ||= {}; db.files ||= {}; db.partners ||= {}; db.scode ||= {}; db.econ ||= { fees: 0, cut: 0, sales: 0, n: 0 };
}
async function flushRemote() {
  const batches = [[]]; let cur = 0;
  const add = (c) => { const n = JSON.stringify(c).length; if (cur + n > 700_000 && batches[batches.length - 1].length) { batches.push([]); cur = 0; } batches[batches.length - 1].push(c); cur += n; };
  const sets = new Map(), dels = [];                                  // ghi lại đúng bản đã gửi, thay đổi xảy ra giữa chừng sẽ được gửi ở lượt sau
  const meta = JSON.stringify({ rel: db.rel, keys: db.keys, titles: db.titles, news: db.news, audit: db.audit, maint: db.maint, scode: db.scode, econ: db.econ });
  if (savedRemote.get('glory:meta') !== meta) { add(['SET', 'glory:meta', meta]); sets.set('glory:meta', meta); }
  const live = new Set();
  for (const [id, u] of Object.entries(db.users)) {
    const k = 'glory:u:' + id, v = JSON.stringify(u); live.add(k);
    if (savedRemote.get(k) !== v) { add(['SET', k, v]); add(['SADD', 'glory:ids', id]); sets.set(k, v); }
  }
  for (const [id, c] of Object.entries(db.capes || {})) {
    const k = 'glory:c:' + id, v = JSON.stringify(c); live.add(k);
    if (savedRemote.get(k) !== v) { add(['SET', k, v]); add(['SADD', 'glory:cids', id]); sets.set(k, v); }
  }
  for (const [id, c] of Object.entries(db.cosm || {})) {
    const k = 'glory:k:' + id, v = JSON.stringify(c); live.add(k);
    if (savedRemote.get(k) !== v) { add(['SET', k, v]); add(['SADD', 'glory:kids', id]); sets.set(k, v); }
  }
  for (const [id, c] of Object.entries(db.partners || {})) {
    const k = 'glory:p:' + id, v = JSON.stringify(c); live.add(k);
    if (savedRemote.get(k) !== v) { add(['SET', k, v]); add(['SADD', 'glory:pids', id]); sets.set(k, v); }
  }
  for (const k of savedRemote.keys()) if (k.startsWith('glory:p:') && !live.has(k)) { add(['DEL', k]); add(['SREM', 'glory:pids', k.slice(8)]); dels.push(k); }
  for (const k of savedRemote.keys()) if (k.startsWith('glory:k:') && !live.has(k)) { add(['DEL', k]); add(['SREM', 'glory:kids', k.slice(8)]); dels.push(k); }
  for (const k of savedRemote.keys()) if (k.startsWith('glory:c:') && !live.has(k)) { add(['DEL', k]); add(['SREM', 'glory:cids', k.slice(8)]); dels.push(k); }
  for (const k of savedRemote.keys()) if (k.startsWith('glory:u:') && !live.has(k)) { add(['DEL', k]); add(['SREM', 'glory:ids', k.slice(8)]); dels.push(k); }
  for (const bt of batches) if (bt.length) await upPipe(bt);
  for (const [k, v] of sets) savedRemote.set(k, v);
  for (const k of dels) savedRemote.delete(k);
}
const ready = remote ? loadRemote().catch((e) => { console.error('Không đọc được Upstash:', e.message); throw e; }) : Promise.resolve();
let flushing = false;
setInterval(async () => {
  if (!dirty || flushing) return;
  dirty = false;
  if (!remote) { fs.writeFile(FILE, JSON.stringify(db), () => {}); return; }
  flushing = true;
  try { await flushRemote(); } catch (e) { dirty = true; console.error('Lưu Upstash lỗi, sẽ thử lại:', e.message); } finally { flushing = false; }
}, remote ? 10000 : 2000).unref();
process.on('SIGTERM', () => { if (remote && dirty) flushRemote().finally(() => process.exit(0)); else process.exit(0); });

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const pres = {}; // id -> { at, ip, status, version, server, lan }
const rel = (id) => (db.rel[id] ||= { friends: [], in: [], out: [] });
const byToken = (tok) => Object.values(db.users).find((u) => u.tokenHash === sha(tok));
const byName = (n) => Object.values(db.users).find((u) => u.name.toLowerCase() === String(n).toLowerCase());
// ID kết bạn 12 chữ số: mỗi tài khoản một dãy riêng, chỉ chủ tài khoản thấy (không nằm trong brief gửi cho người khác)
const FID = /^\d{12}$/;
const byFid = (f) => (FID.test(String(f)) ? Object.values(db.users).find((u) => u.fid === String(f)) : undefined);
const newFid = () => { let f; do f = String(crypto.randomInt(1, 10)) + String(crypto.randomInt(0, 1e11)).padStart(11, '0'); while (byFid(f)); return f; };
const drop = (arr, id) => { const i = arr.indexOf(id); if (i >= 0) arr.splice(i, 1); };

// Xác minh tài khoản Premium: máy chủ tự hỏi Mojang bằng Minecraft token (token không được lưu lại), nên không ai giả được tên Premium của người khác
let verifyMc = async (token) => {
  const r = await fetch(MC_PROFILE, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10000) });
  if (!r.ok) return null;
  const j = await r.json();
  return j && /^[0-9a-f]{32}$/i.test(j.id || '') && NAME_RE.test(j.name || '') ? { uuid: j.id.toLowerCase(), name: j.name } : null;
};
const num = (v, max) => (Number.isFinite(+v) && +v > 0 ? Math.min(Math.floor(+v), max) : 0);
const cleanStats = (q) => (q && typeof q === 'object' ? { blocksMined: num(q.blocksMined, 1e10), distanceBlocks: num(q.distanceBlocks, 1e9), kills: num(q.kills, 1e9), playerKills: num(q.playerKills, 1e9), deaths: num(q.deaths, 1e9), playMinutes: num(q.playMinutes, 1e8) } : null);
const vipOn = (u) => !!(u.plan && (!u.plan.until || u.plan.until > Date.now()));
// BETA: ai cũng dùng được tính năng Premium. Khi ra bản chính thức, vào Render > Environment, thêm biến BETA_ALL_PREMIUM = 0 để khóa lại (không cần sửa code).
const BETA_ALL_PREMIUM = process.env.BETA_ALL_PREMIUM !== '0';
const canPremium = (u) => BETA_ALL_PREMIUM || vipOn(u);
const rankNow = (u) => (lvlOf(u) > 0 ? Ranks.BY.get('netherite') : !u.mcUuid && !BETA_ALL_PREMIUM ? Ranks.FREE : Ranks.rankOf(u, Date.now(), BETA_ALL_PREMIUM));   // rank chỉ có hiệu lực với tài khoản Microsoft (Minecraft bản quyền)   // staff/owner luôn full
const rankCan = (u, k) => Ranks.can(rankNow(u), k);
const OWNER_NAME = (process.env.OWNER_NAME || 'Devan_De_Glory').toLowerCase();   // chủ dự án: chỉ tài khoản ĐÃ XÁC MINH mang tên này mới có huy hiệu Owner
const isOwner = (u) => !!(u && u.gSub && String(u.name || '').toLowerCase() === OWNER_NAME);
// Title do chủ dự án (Dev Tab) đặt và tặng: db.titles xếp theo quyền lực (đầu mảng = cao nhất); người dùng chỉ hiện title cao nhất đang có
const topTitle = (u) => { const own = Array.isArray(u.titles) ? u.titles : []; const t = db.titles.find((x) => own.includes(x.id)); return t ? { id: t.id, name: t.name, color: t.color, img: t.img || '' } : Shop.titleOf(u, Date.now()); };   // title tùy chỉnh đang thuê chỉ hiện khi không có title của dự án
// Cấp quyền: 3 = Owner (Google, đúng tên chủ), 2 = Admin, 1 = Mod (do Owner phân trong Dev Tab); chỉ tài khoản đã xác minh mới có quyền
const PERM_LVL = { mod: 1, admin: 2 };
const titleLvl = (u) => (Array.isArray(u.titles) ? Math.max(0, ...db.titles.filter((t) => u.titles.includes(t.id)).map((t) => PERM_LVL[t.perm] || 0)) : 0);   // title có quyền (Mod / Admin) cũng mở Dev Tab
const lvlOf = (u) => (isOwner(u) ? 3 : u && verified(u) ? Math.max(PERM_LVL[u.role] || 0, titleLvl(u)) : 0);
const audit = (me, action, detail) => { db.audit.unshift({ at: Date.now(), by: me.name, lvl: lvlOf(me), action, detail: String(detail || '').slice(0, 160) }); if (db.audit.length > 300) db.audit.length = 300; touch(); };   // nhật ký thao tác của nhân viên
const onlineIds = () => Object.keys(pres).filter((id) => Date.now() - pres[id].at < 90_000);
const broadcast = (fromId, kind, data) => { const ids = onlineIds(); for (const id of ids) pushSig(id, fromId, '', 'bcast', { kind, ...(data || {}) }); return ids.length; };   // đẩy tới mọi client đang online ngay lập tức (long-poll đang mở)
const CAPE_RE = /^data:image\/png;base64,[A-Za-z0-9+/=]{20,250000}$/;
const TITLE_IMG_RE = /^data:image\/png;base64,[A-Za-z0-9+/=]{20,16000}$/;
const brief = (u) => ({ id: u.id, name: u.name, owner: isOwner(u), staff: !isOwner(u) && lvlOf(u) ? (lvlOf(u) >= 2 ? 'admin' : 'mod') : null, title: topTitle(u), profile: u.profile || {}, premium: !!u.mcUuid, vip: vipOn(u), rk: (() => { const r = u.mcUuid ? Ranks.rankOf(u, Date.now(), false) : Ranks.FREE; return r.lv ? r.id : ''; })(), since: u.created || 0, stats: u.stats || null, cos: Coins.look(u), kc: Cosm.worn(db, u), sk: u.skin ? u.skin.h : 0 });
const SHARD_RE = /^GSH-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/;
const newShardCode = () => { const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789', g = () => Array.from({ length: 4 }, () => A[crypto.randomInt(A.length)]).join(''); return `GSH-${g()}-${g()}-${g()}`; };
const newKey = () => { const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'; let b = ''; for (let i = 0; i < 10; i++) b += A[crypto.randomInt(A.length)]; return `GLR_${b}@${String(crypto.randomInt(1000)).padStart(3, '0')}`; };
const newRankKey = (rank) => { const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789', g = () => Array.from({ length: 4 }, () => A[crypto.randomInt(A.length)]).join(''); return `GLR-${String(rank).toUpperCase()}-${g()}-${g()}-${g()}`; };
const tries = new Map();   // userId -> [thời điểm thử sai]
function presenceFor(viewerId, id) {
  const p = pres[id];
  if (!p || Date.now() - p.at > ONLINE_MS || (p.mode === 'invisible' && id !== viewerId)) return { status: 'offline' };   // chế độ Ẩn: bạn bè thấy offline
  const out = { status: p.status, version: p.version, server: p.server || null, mode: p.mode };
  if (p.lan) {
    const same = pres[viewerId] && pres[viewerId].ip === p.ip;
    out.lan = { port: p.lan.port, ips: p.lan.ips || [], address: p.lan.address || '', sameNet: !!same, publicIp: same ? '' : p.ip, relay: !!p.lan.relay };
  }
  return out;
}
// Tin nhắn: mỗi người giữ bản của mình trong u.chat[idBạn] = [{t, m:1 nếu mình gửi, x}] (t tăng dần trong mỗi cuộc trò chuyện, đồng thời là mã tin)
const MSG_MAX = 2000, MSG_PER_CHAT = 100, MSG_PER_USER = 1000;
const chatOf = (u, id) => ((u.chat ||= {})[id] ||= []);
const readAt = (u, id) => ((u.readAt || {})[id] || 0);
const unreadOf = (u, id) => (u.chat && u.chat[id] ? u.chat[id].filter((x) => !x.m && !x.h && !x.d && x.t > readAt(u, id)).length : 0);
const lastOf = (u, id) => { const c = u.chat && u.chat[id]; let x = null; if (c) for (let i = c.length - 1; i >= 0; i--) if (!c[i].h) { x = c[i]; break; } return x ? { t: x.t, m: x.m ? 1 : 0, x: x.d ? '' : x.x.slice(0, 80), d: x.d ? 1 : 0, a: x.a && !x.d ? (x.a.k === 'img' ? 1 : 2) : 0 } : null; };
// Mỗi tin có mã phiên bản v (mặc định = t, tăng lên mỗi lần thu hồi / thả emoji / xóa) để máy khách chỉ cần hỏi "những gì mới hơn v"
const REACTIONS = ['👍', '❤️', '😂', '😮', '😢', '🔥', '🎉', '👎'];
const verOf = (x) => x.v || x.t;
const maxVer = (c) => c.reduce((n, x) => Math.max(n, verOf(x)), 0);
const nextVer = (...chats) => Math.max(Date.now(), ...chats.map(maxVer)) + 1;
const msgOut = (x) => { const o = { t: x.t, v: verOf(x), m: x.m ? 1 : 0, x: x.h || x.d ? '' : x.x }; if (x.d) o.d = 1; if (x.h) o.h = 1; if (x.rm) o.rm = x.rm; if (x.rt) o.rt = x.rt; if (x.a && !x.h && !x.d) o.a = x.a; if (x.pn && !x.h && !x.d) o.pn = 1; if (x.fw && !x.h && !x.d) o.fw = 1; return o; };
function trimChats(u) {
  let total = Object.values(u.chat || {}).reduce((n, c) => n + c.length, 0);
  while (total > MSG_PER_USER) {                                    // quá nhiều: bỏ tin cũ nhất ở cuộc trò chuyện dài nhất
    const [k, c] = Object.entries(u.chat).sort((a, b) => b[1].length - a[1].length)[0];
    c.shift(); total--; if (!c.length) delete u.chat[k];
  }
}
// Gọi thoại: máy chủ chỉ chuyển "tín hiệu" (lời mời, SDP, ICE) giữa 2 bạn bè; tiếng nói đi thẳng giữa 2 máy (WebRTC). Chỉ nằm trong bộ nhớ, không lưu.
const SIG_TYPES = ['invite', 'accept', 'decline', 'busy', 'offer', 'answer', 'ice', 'end'];
const sig = new Map();        // userId -> { seq, q: [{ s, from, callId, type, data, at }], wait: { done, timer } | null }
const sigOf = (id) => { let x = sig.get(id); if (!x) sig.set(id, (x = { seq: 0, q: [], wait: null })); return x; };
const sigTimes = new Map();
// Phòng voice nhóm (tối đa ROOM_MAX người, mạng lưới WebRTC giữa các máy). Máy chủ chỉ giữ danh sách thành viên và chuyển tín hiệu; không lưu xuống đĩa.
const ROOM_MAX = 5, ROOM_SIG = ['roffer', 'ranswer', 'rice'], ROOM_STALE = 90_000, INVITE_TTL = 120_000;
const rooms = new Map();      // roomId -> { id, host, members: [userId], invited: Map(userId -> at), at }
const roomOf = (uid) => { for (const r of rooms.values()) if (r.members.includes(uid)) return r; return null; };
const roomTimes = new Map();
function pushSig(toId, fromId, callId, type, data = null) {
  const box = sigOf(toId), now = Date.now();
  box.q.push({ s: ++box.seq, from: fromId, callId, type, data, at: now });
  if (box.q.length > 200) box.q.splice(0, box.q.length - 200);
  if (box.wait) { const w = box.wait; box.wait = null; clearTimeout(w.timer); w.done(); }
}
function roomLeave(r, uid) {
  r.members = r.members.filter((x) => x !== uid);
  for (const x of r.members) pushSig(x, uid, r.id, 'rleave');
  if (!r.members.length) rooms.delete(r.id); else if (r.host === uid) r.host = r.members[0];
}
const roomView = (r) => ({ room: r.id, host: r.host, max: ROOM_MAX, members: r.members.map((id) => db.users[id]).filter(Boolean).map((u) => ({ id: u.id, name: u.name, profile: u.profile || {} })) });
// Dọn: người trong phòng mà máy không còn hỏi tín hiệu (tắt launcher / mất mạng) thì bị mời ra
setInterval(() => {
  const now = Date.now();
  for (const r of [...rooms.values()]) {
    for (const [u, at] of r.invited) if (now - at > INVITE_TTL) r.invited.delete(u);
    for (const u of [...r.members]) { const b = sig.get(u); if (!b || now - (b.last || 0) > ROOM_STALE) roomLeave(r, u); }
  }
}, 20_000).unref();
setInterval(() => { const now = Date.now(); for (const [id, x] of sig) { x.q = x.q.filter((m) => now - m.at < 60_000); if (!x.q.length && !x.wait && now - (x.last || 0) > 300_000) sig.delete(id); } }, 30_000).unref();
const ICE_STUN = ['stun:stun.l.google.com:19302', 'stun:stun.cloudflare.com:3478'];
const iceServers = () => {
  const out = [{ urls: ICE_STUN }];
  const turn = (process.env.TURN_URLS || '').split(',').map((x) => x.trim()).filter(Boolean);
  if (turn.length) out.push({ urls: turn, username: process.env.TURN_USER || '', credential: process.env.TURN_PASS || '' });   // TURN (tùy chọn) giúp gọi được cả khi mạng chặn kết nối trực tiếp
  return out;
};
const sendTimes = new Map();
const actTimes = new Map();   // userId -> thời điểm các thao tác thu hồi / emoji / xóa tin   // userId -> [thời điểm gửi]
function snapshot(me) {
  if (!me.fid) { me.fid = newFid(); touch(); }
  const r = rel(me.id), U = (id) => db.users[id];
  return {
    me: { ...brief(me), dev: lvlOf(me) > 0, lvl: lvlOf(me), capeBan: !!me.capeBan, fid: me.fid, labels: me.labels || [], coin: verified(me) ? Coins.view(me, Date.now()) : null, shard: verified(me) ? Shards.view(me) : null, plan: vipOn(me) ? { until: me.plan.until || null, rank: (me.plan.rank || 'gold') } : null, rank: Ranks.brief(rankNow(me), me, Date.now()), ms: !!me.mcUuid },
    friends: r.friends.map(U).filter(Boolean).map((u) => ({ ...brief(u), presence: presenceFor(me.id, u.id), unread: unreadOf(me, u.id), last: lastOf(me, u.id), cm: (me.cm && me.cm[u.id]) || null })),
    incoming: r.in.map(U).filter(Boolean).map(brief),
    outgoing: r.out.map(U).filter(Boolean).map(brief),
    news: db.news || null,
    maint: db.maint.on ? { on: true, msg: db.maint.msg || '' } : null,
  };
}

const IMG_RE = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/;
const P_MODES = ['online', 'idle', 'dnd', 'invisible'];
const P_FRAMES = ['none', 'gold', 'diamond', 'emerald', 'flame', 'rainbow', 'pixel'];
const P_FX = ['none', 'gradient', 'glow', 'rainbow', 'pixel'];
const P_PATTERNS = ['none', 'stripes', 'dots', 'grid', 'blocks', 'stars'];
const P_TAGS = ['pvp', 'survival', 'builder', 'redstone', 'speedrun', 'modded', 'creative', 'hardcore', 'skyblock', 'bedwars', 'minigames', 'explorer', 'roleplay', 'trader'];
const P_EMOJIS = ['⚔️', '🛡️', '⛏️', '💎', '🔥', '🎮', '🌙', '⭐', '💀', '🏹', '🧪', '👑', '🌲', '🏠', '❤️', '😎'];
const P_LINKS = ['discord', 'youtube', 'twitch', 'github', 'x', 'tiktok', 'instagram', 'kofi'];
const HANDLE_RE = /^[A-Za-z0-9_.\-#]{1,40}$/;
const PREMIUM_OPT = { frame: ['flame', 'rainbow'], nameFx: ['gradient', 'rainbow', 'pixel'], bannerPattern: ['stars', 'blocks'] };   // tuỳ chỉnh chỉ dành cho Glory Premium
function cleanProfile(p, vip) {
  const o = {}, s = (v, n) => (typeof v === 'string' ? v.slice(0, n) : ''), pick = (v, l, d) => (l.includes(v) ? v : d);
  o.displayName = s(p.displayName, 32); o.pronouns = s(p.pronouns, 20); o.status = s(p.status, 64); o.bio = s(p.bio, 300);
  o.accent = /^#[0-9a-f]{6}$/i.test(p.accent) ? p.accent : '#ffbe2e';
  o.bannerColor = /^#[0-9a-f]{6}$/i.test(p.bannerColor) ? p.bannerColor : '#2a1b06';
  o.bannerColor2 = /^#[0-9a-f]{6}$/i.test(p.bannerColor2) ? p.bannerColor2 : '';
  o.banner = typeof p.banner === 'string' && p.banner.length < 160_000 && IMG_RE.test(p.banner) ? p.banner : '';
  o.avatar = typeof p.avatar === 'string' && p.avatar.length < 80_000 && IMG_RE.test(p.avatar) ? p.avatar : '';
  o.mode = pick(p.mode, P_MODES, 'online'); o.frame = pick(p.frame, P_FRAMES, 'none'); o.nameFx = pick(p.nameFx, P_FX, 'none'); o.bannerPattern = pick(p.bannerPattern, P_PATTERNS, 'none');
  if (!vip) for (const [k, list] of Object.entries(PREMIUM_OPT)) if (list.includes(o[k])) o[k] = k === 'frame' || k === 'bannerPattern' ? 'none' : 'none';
  o.statusEmoji = P_EMOJIS.includes(p.statusEmoji) ? p.statusEmoji : '';
  o.tags = (Array.isArray(p.tags) ? p.tags : []).filter((t, i, a) => P_TAGS.includes(t) && a.indexOf(t) === i).slice(0, 5);
  o.links = (Array.isArray(p.links) ? p.links : []).filter((l) => l && P_LINKS.includes(l.t) && typeof l.v === 'string' && HANDLE_RE.test(l.v)).slice(0, 4).map((l) => ({ t: l.t, v: l.v }));
  const KIT_IDS = ['crystal', 'sword', 'axe', 'mace', 'pot', 'nethpot', 'smp', 'uhc', 'beast', 'elytra'], TIER_IDS = ['HT1', 'LT1', 'HT2', 'LT2', 'HT3', 'LT3', 'HT4', 'LT4', 'HT5', 'LT5'], RANK_IDS = ['rookie', 'fighter', 'veteran', 'elite', 'master', 'legend'];
  const pv = p.pvp && typeof p.pvp === 'object' ? p.pvp : {}, pk = pv.kits && typeof pv.kits === 'object' ? pv.kits : {};
  o.pvp = { rank: RANK_IDS.includes(pv.rank) ? pv.rank : '', main: '', kits: {} };
  for (const id of KIT_IDS) if (TIER_IDS.includes(pk[id])) o.pvp.kits[id] = pk[id];
  if (KIT_IDS.includes(pv.main) && o.pvp.kits[pv.main]) o.pvp.main = pv.main;
  return o;
}

const CAPE_NAME_RE = /^[A-Za-z0-9_\-. ]{2,24}$/, capeDl = new Map();
setInterval(() => { const t = Date.now(); for (const [k, v] of capeDl) if (t - v > 3_600_000) capeDl.delete(k); }, 600_000).unref();
function capePng(img) {                                            // PNG cape 64x32 hoặc 128x64, tối đa 60 KB
  if (!/^data:image\/png;base64,[A-Za-z0-9+/=]{20,82000}$/.test(img)) return null;
  const buf = Buffer.from(img.slice(22), 'base64'); if (buf.length > 60_000 || buf.length < 45) return null;
  if (buf.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a' || buf.toString('ascii', 12, 16) !== 'IHDR' || buf.toString('ascii', buf.length - 8, buf.length - 4) !== 'IEND') return null;
  const w = buf.readUInt32BE(16), h = buf.readUInt32BE(20); return (w === 64 && h === 32) || (w === 128 && h === 64) ? { w, h } : null;
}
const capeOut = (c, me) => ({ id: c.id, name: c.name, by: (db.users[c.by] || {}).name || '?', byId: c.by, mine: !!me && c.by === me.id, at: c.at, dl: c.dl || 0, w: c.w || 64, desc: c.desc || '', img: c.img,
  likes: (c.likes || []).length, favs: (c.favs || []).length, liked: !!me && (c.likes || []).includes(me.id), faved: !!me && (c.favs || []).includes(me.id), reported: !!me && !!(c.rep && c.rep[me.id]),
  rep: me && lvlOf(me) >= 2 ? Object.keys(c.rep || {}).length : undefined });
const CAPE_REPORT_WHY = ['inappropriate', 'stolen', 'offensive', 'other'];

// ---- Tệp đính kèm trong chat (ảnh / file tối đa 100 MB), lưu trên ổ đĩa của máy chủ, tự xóa sau FILE_TTL_DAYS ngày ----
const FILES_DIR = process.env.GLORY_FILES || path.join(path.dirname(FILE), 'files');
const FILE_MAX = 100 * 1024 * 1024, FILE_TTL = (+process.env.FILE_TTL_DAYS || 30) * 86_400_000;
const FILE_USER_MAX = (+process.env.FILE_USER_GB || 2) * 1024 ** 3, FILE_TOTAL_MAX = (+process.env.FILES_TOTAL_GB || 8) * 1024 ** 3;
db.files ||= {};
const fileTimes = new Map(), fileOk = (id) => /^[a-f0-9]{24}$/.test(String(id || ''));
const fileSum = (uid) => Object.values(db.files).reduce((n, f) => n + (!uid || f.o === uid ? f.s : 0), 0);
const IMG_INLINE = { 'image/png': 1, 'image/jpeg': 1, 'image/gif': 1, 'image/webp': 1 };
const cleanName = (n) => String(n || 'file').replace(/[\u0000-\u001f\u007f<>:"/\\|?*]/g, '_').replace(/^\.+/, '').trim().slice(0, 120) || 'file';
const kindOf = (t) => (IMG_INLINE[t] ? 'img' : 'file');
function rmFile(id) { const f = db.files[id]; if (!f) return; delete db.files[id]; try { fs.unlinkSync(path.join(FILES_DIR, id)); } catch {} touch(); }
setInterval(() => { const t = Date.now(); for (const [id, f] of Object.entries(db.files)) if (t - f.at > FILE_TTL) rmFile(id); for (const [k, v] of fileTimes) if (!v.some((x) => t - x < 600_000)) fileTimes.delete(k); }, 3_600_000).unref();
function fileUser(req) {                                            // xác thực cho tải lên / tải xuống tệp (đi ngoài route JSON)
  const tok = (req.headers.authorization || '').replace(/^Bearer /, ''), me = tok && byToken(tok);
  if (!me) return { code: 401, error: 'unauthorized' };
  if (me.banned && !isOwner(me)) return { code: 403, error: 'banned' };
  if (db.maint.on && !lvlOf(me)) return { code: 503, error: 'maintenance' };
  if (!verified(me)) return { code: 403, error: 'need_login' };
  return { me };
}
function fileUpload(req, res, send) {
  const url = new URL(req.url, 'http://x'), a = fileUser(req); if (a.error) { send(a.code, { error: a.error }); return req.destroy(); }
  const me = a.me, t = db.users[url.searchParams.get('to') || ''];
  const bad = (c, e) => { send(c, { error: e }); req.destroy(); };
  if (me.muted) return bad(403, 'muted');
  if (!t || !rel(me.id).friends.includes(t.id)) return bad(403, 'not_friends');
  const len = +req.headers['content-length'] || 0;
  if (!len) return bad(411, 'length_required');
  if (len > FILE_MAX) return bad(413, 'file_too_big');
  const now = Date.now(), rec = (fileTimes.get(me.id) || []).filter((x) => now - x < 600_000);
  if (rec.length >= 12) return bad(429, 'slow_down');
  if (fileSum(me.id) + len > FILE_USER_MAX || fileSum() + len > FILE_TOTAL_MAX) return bad(507, 'storage_full');
  rec.push(now); fileTimes.set(me.id, rec);
  let name = url.searchParams.get('name') || 'file'; try { name = decodeURIComponent(name); } catch {}
  name = cleanName(name); const mt = String(url.searchParams.get('type') || '').toLowerCase(), type = /^[a-z]+\/[a-z0-9.+-]{1,40}$/.test(mt) ? mt : 'application/octet-stream';
  const id = crypto.randomBytes(12).toString('hex'); try { fs.mkdirSync(FILES_DIR, { recursive: true }); } catch {}
  const tmp = path.join(FILES_DIR, id + '.part'), ws = fs.createWriteStream(tmp); let got = 0, dead = false;
  const kill = (c, e) => { if (dead) return; dead = true; try { ws.destroy(); } catch {} try { fs.unlinkSync(tmp); } catch {} if (c) send(c, { error: e }); try { req.destroy(); } catch {} };
  req.on('data', (c) => { got += c.length; if (got > len || got > FILE_MAX) kill(413, 'file_too_big'); });
  req.on('aborted', () => kill(0)); req.on('error', () => kill(0)); ws.on('error', () => kill(500, 'server_error'));
  ws.on('finish', () => {
    if (dead) return;
    if (got !== len) return kill(400, 'bad_length');
    try { fs.renameSync(tmp, path.join(FILES_DIR, id)); } catch { return kill(500, 'server_error'); }
    db.files[id] = { o: me.id, n: name, s: got, t: type, at: Date.now(), acl: [me.id, t.id] }; touch();
    send(201, { f: { f: id, n: name, s: got, k: kindOf(type) } });
  });
  req.pipe(ws);
}
function fileDownload(req, res, send) {
  const url = new URL(req.url, 'http://x'), a = fileUser(req); if (a.error) return send(a.code, { error: a.error });
  const id = url.searchParams.get('id'), f = fileOk(id) && db.files[id];
  if (!f || !f.acl.includes(a.me.id)) return send(404, { error: 'no_file' });
  const fp = path.join(FILES_DIR, id); let st; try { st = fs.statSync(fp); } catch { rmFile(id); return send(404, { error: 'no_file' }); }
  res.writeHead(200, { 'Content-Type': IMG_INLINE[f.t] ? f.t : 'application/octet-stream', 'Content-Length': st.size, 'X-Content-Type-Options': 'nosniff', 'Content-Disposition': (IMG_INLINE[f.t] ? 'inline' : 'attachment') + "; filename*=UTF-8''" + encodeURIComponent(f.n), 'Cache-Control': 'private, max-age=3600' });
  fs.createReadStream(fp).pipe(res);
}

const hits = new Map();
setInterval(() => hits.clear(), 60_000).unref();

// Đăng nhập Google: client gửi id_token (OpenID, chỉ xin scope openid nên không có email); máy chủ nhờ Google xác minh chữ ký rồi chỉ lấy mã `sub`
const GOOGLE_CLIENT_ID = (process.env.GOOGLE_CLIENT_ID || '').trim();
const GOOGLE_TOKENINFO = process.env.GOOGLE_TOKENINFO_URL || 'https://oauth2.googleapis.com/tokeninfo';
async function verifyGoogle(idToken) {
  const r = await fetch(GOOGLE_TOKENINFO + '?id_token=' + encodeURIComponent(idToken), { signal: AbortSignal.timeout(8000) });
  if (r.status === 400) return null;                                   // token sai / hết hạn
  if (!r.ok) throw new Error('google_down');
  const j = await r.json();
  const okIss = j.iss === 'https://accounts.google.com' || j.iss === 'accounts.google.com';
  if (!okIss || j.aud !== GOOGLE_CLIENT_ID || !j.sub || !/^\d{5,40}$/.test(String(j.sub)) || (+j.exp * 1000 < Date.now())) return null;
  return { sub: String(j.sub) };
}
const verified = (u) => !!(u && (u.mcUuid || u.gSub));                // chỉ tài khoản Microsoft hoặc Google mới dùng được bạn bè / chat / gọi
const RENAME_MS = 7 * 86_400_000;
const GATED = (p) => p.startsWith('/api/friends/') || p.startsWith('/api/msg/') || p.startsWith('/api/chat/') || p.startsWith('/api/file/') || p.startsWith('/api/skin/') || p === '/api/call/signal' || p === '/api/call/poll' || p.startsWith('/api/room/') || p === '/api/search' || p.startsWith('/api/coin') || p.startsWith('/api/gshop') || p.startsWith('/api/cosm') || p.startsWith('/api/shard') || p === '/api/economy' || p.startsWith('/api/gshop') || p.startsWith('/api/quest') || p.startsWith('/api/staff/');

function route(req, body, ip) {
  const url = new URL(req.url, 'http://x'), p = url.pathname, m = req.method;
  if (p === '/api/health') return [200, { ok: true, premiumOnly: PREMIUM_ONLY, maintenance: !!db.maint.on, relay: !!WebSocketServer, turn: !!(process.env.TURN_URLS || '').trim() }];
  if (p === '/api/register-premium' && m === 'POST') return (async () => {
    if (typeof body.mcToken !== 'string' || body.mcToken.length < 20 || body.mcToken.length > 4000) return [400, { error: 'bad_token' }];
    let prof = null; try { prof = await verifyMc(body.mcToken); } catch { return [502, { error: 'mojang_down' }]; }
    if (!prof) return [401, { error: 'not_premium' }];
    let u = Object.values(db.users).find((x) => x.mcUuid === prof.uuid);
    const clash = byName(prof.name);
    if (clash && clash !== u) {                                  // tên đang bị tài khoản offline giữ: Premium thật được giữ tên, bên kia đổi tên
      if (verified(clash)) return [409, { error: 'name_taken' }];
      clash.name = (clash.name.slice(0, 12) + '_' + crypto.randomBytes(2).toString('hex')).slice(0, 16);
    }
    const token = crypto.randomBytes(24).toString('hex');
    if (!u) { u = { id: crypto.randomUUID(), profile: {}, created: Date.now() }; db.users[u.id] = u; }
    u.mcUuid = prof.uuid; u.name = prof.name; u.tokenHash = sha(token); touch();
    return [201, { id: u.id, token, premium: true }];
  })();
  if (p === '/api/register-google' && m === 'POST') return (async () => {
    if (!GOOGLE_CLIENT_ID) return [503, { error: 'google_off' }];
    if (typeof body.idToken !== 'string' || body.idToken.length < 50 || body.idToken.length > 4000) return [400, { error: 'bad_google' }];
    let g = null; try { g = await verifyGoogle(body.idToken); } catch { return [502, { error: 'google_down' }]; }
    if (!g) return [401, { error: 'bad_google' }];
    let u = Object.values(db.users).find((x) => x.gSub === g.sub);
    if (!u) {
      if (body.name == null) return [200, { needName: true }];          // lần đầu: client phải hỏi người dùng đặt tên
      if (!NAME_RE.test(body.name || '')) return [400, { error: 'bad_name' }];
      const clash = byName(body.name);
      if (clash && verified(clash)) return [409, { error: 'name_taken' }];
      if (clash) clash.name = (clash.name.slice(0, 12) + '_' + crypto.randomBytes(2).toString('hex')).slice(0, 16);   // tên đang do tài khoản offline cũ giữ: nhường lại
      u = { id: crypto.randomUUID(), name: body.name, fid: newFid(), gSub: g.sub, profile: {}, created: Date.now() }; db.users[u.id] = u;
    }
    const token = crypto.randomBytes(24).toString('hex'); u.tokenHash = sha(token); touch();
    return [201, { id: u.id, token, name: u.name, fid: u.fid, google: true }];
  })();
  if (p === '/api/register' && m === 'POST') {
    if (PREMIUM_ONLY) return [403, { error: 'premium_only' }];
    if (!NAME_RE.test(body.name || '')) return [400, { error: 'bad_name' }];
    if (byName(body.name)) return [409, { error: 'name_taken' }];
    if (body.fid != null && !FID.test(String(body.fid))) return [400, { error: 'bad_fid' }];
    if (body.fid != null && byFid(body.fid)) return [409, { error: 'fid_taken' }];
    const token = crypto.randomBytes(24).toString('hex'), id = crypto.randomUUID(), fid = body.fid != null ? String(body.fid) : newFid();
    db.users[id] = { id, name: body.name, fid, tokenHash: sha(token), profile: {}, created: Date.now() };
    touch();
    return [201, { id, token, fid }];
  }
  const tok = (req.headers.authorization || '').replace(/^Bearer /, '');
  if (p === '/api/admin/keys' && m === 'POST') {            // phát hành key: cần ADMIN_TOKEN, so sánh thời gian cố định
    const a = Buffer.from(sha(tok)), b = Buffer.from(sha(ADMIN_TOKEN));
    if (!ADMIN_TOKEN || !crypto.timingSafeEqual(a, b)) return [401, { error: 'unauthorized' }];
    const count = Math.max(1, Math.min(100, body.count | 0 || 1)), days = Math.max(0, Math.min(3650, body.days | 0));
    const keys = [];
    while (keys.length < count) { const k = newKey(), h = sha(k); if (db.keys[h]) continue; db.keys[h] = { days, created: Date.now(), used: null }; keys.push(k); }
    touch(); return [201, { keys, days }];
  }
  if (p === '/api/admin/rename' && m === 'POST') {          // lấy lại / đổi tên một tài khoản (vd khi mất tài khoản Owner): cần ADMIN_TOKEN. Người đang giữ tên đích bị đổi sang tên có hậu tố.
    const ta = Buffer.from(sha(tok)), tb = Buffer.from(sha(ADMIN_TOKEN));
    if (!ADMIN_TOKEN || !crypto.timingSafeEqual(ta, tb)) return [401, { error: 'unauthorized' }];
    const to = String(body.to || ''), u = body.id ? db.users[String(body.id)] : byName(String(body.from || ''));
    if (!NAME_RE.test(to)) return [400, { error: 'bad_name' }]; if (!u) return [404, { error: 'user_not_found' }];
    const clash = byName(to); let displaced = null;
    if (clash && clash !== u) { clash.name = (clash.name.slice(0, 12) + '_' + crypto.randomBytes(2).toString('hex')).slice(0, 16); displaced = clash.name; }
    const was = u.name; u.name = to; touch(); return [200, { ok: true, was, name: u.name, displaced, verified: verified(u), kind: u.gSub ? 'google' : u.mcUuid ? 'microsoft' : 'offline' }];
  }
  const me = tok && byToken(tok);
  if (!me) return [401, { error: 'unauthorized' }];
  if (me.banned && !isOwner(me)) return [403, { error: 'banned' }];
  if (db.maint.on && !lvlOf(me)) return [503, { error: 'maintenance', msg: db.maint.msg || '' }];       // bảo trì khẩn cấp: nhân viên vẫn vào được để xử lý
  if (GATED(p) && !verified(me)) return [403, { error: 'need_login' }];
  if (p.startsWith('/api/dev/') && m === 'POST') {            // Dev Tab: chỉ tài khoản Google của chủ dự án
    const op = p.slice(9), T = db.titles, L = lvlOf(me);
    const NEED = { state: 2, save: 3, delete: 3, order: 3, grant: 2, coins: 3, stats: 2, users: 1, ban: 1, mute: 1, announce: 2, announce_clear: 2, keys: 3, keylist: 3, premium: 3, role: 3, online: 1, health: 1, audit: 2, broadcast: 2, maint: 3, keydel: 3, capes: 2, capedel: 2, capeunban: 2, cosmq: 2, cosmrev: 2, cosmdel: 2, shards: 3, shardcode: 3, shardstats: 3, shardrevoke: 3, ctitle: 2 };
    if (!(op in NEED)) return [404, { error: 'not_found' }];
    if (L < NEED[op]) return [403, { error: 'not_owner' }];
    const usersOf = (q) => Object.values(db.users).filter((u) => !q || u.name.toLowerCase().includes(q)).sort((a, b) => (b.created || 0) - (a.created || 0)).slice(0, 30)
      .map((u) => ({ id: u.id, name: u.name, kind: u.gSub ? 'google' : u.mcUuid ? 'microsoft' : 'offline', premium: vipOn(u), until: vipOn(u) ? u.plan.until || null : undefined, created: u.created || 0, online: !!(pres[u.id] && Date.now() - pres[u.id].at < 90_000), banned: !!u.banned, muted: !!u.muted, role: ['', 'mod', 'admin', 'owner'][lvlOf(u)], titles: (u.titles || []).map((i) => (T.find((t) => t.id === i) || {}).name).filter(Boolean) }));
    const target = () => { const t = body.id ? db.users[String(body.id)] : byName(body.name); return t && t.id !== me.id && lvlOf(t) < L ? t : null; };
    const dump = () => ({ titles: T.map((t) => ({ ...t, holders: Object.values(db.users).filter((u) => (u.titles || []).includes(t.id)).map((u) => u.name).slice(0, 100) })) });
    if (op === 'state') return [200, dump()];
    if (op === 'save') {
      const name = String(body.name || '').trim().slice(0, 20), color = String(body.color || '#e03131');
      if (!name) return [400, { error: 'bad_title' }];
      if (!/^#[0-9a-fA-F]{6}$/.test(color)) return [400, { error: 'bad_color' }];
      let img = body.img == null ? undefined : String(body.img);
      if (img && !TITLE_IMG_RE.test(img)) return [400, { error: 'bad_img' }];
      let t = body.id && T.find((x) => x.id === body.id); const existed = !!t;
      if (!t) { if (T.length >= 20) return [400, { error: 'too_many' }]; t = { id: crypto.randomUUID().slice(0, 8), img: '' }; T.push(t); }
      t.name = name; t.color = color; if (img !== undefined) t.img = img;
      if (body.perm !== undefined) { if (PERM_LVL[body.perm]) t.perm = body.perm; else delete t.perm; }
      audit(me, existed ? 'title.edit' : 'title.create', `${name}${t.perm ? ' [' + t.perm + ']' : ''}`);
      touch(); return [200, dump()];
    }
    if (op === 'delete') {
      const i = T.findIndex((x) => x.id === body.id); if (i < 0) return [404, { error: 'not_found' }];
      const id = T[i].id; audit(me, 'title.delete', T[i].name); T.splice(i, 1);
      for (const u of Object.values(db.users)) if (u.titles && u.titles.includes(id)) u.titles = u.titles.filter((x) => x !== id);
      touch(); return [200, dump()];
    }
    if (op === 'order') {
      const ids = Array.isArray(body.ids) ? body.ids.map(String) : [];
      if (ids.length !== T.length || new Set(ids).size !== T.length || !ids.every((i) => T.some((x) => x.id === i))) return [400, { error: 'bad_order' }];
      T.sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id)); audit(me, 'title.order', T.map((x) => x.name).join(' > '));
      touch(); return [200, dump()];
    }
    if (op === 'cosmq') return [200, { items: Cosm.queue(db) }];
    if (op === 'cosmrev') {
      const ok = body.ok !== false, it0 = db.cosm[String(body.id || '')], r = Cosm.review(db, String(body.id || ''), ok, body.why, Date.now()); if (r.error) return [404, { error: r.error }];
      const wage = Eco.reviewReward(db, me, it0, Date.now());
      audit(me, ok ? 'cosm.approve' : 'cosm.reject', `${r.name} · ${r.by}${ok ? '' : ' · ' + String(body.why || '').slice(0, 60)}`); touch(); return [200, { ok: true, items: Cosm.queue(db), wage, shard: Shards.view(me) }];
    }
    if (op === 'cosmdel') {
      const r = Cosm.remove(db, me, String(body.id || ''), true, Date.now()); if (r.error) return [404, { error: r.error }];
      audit(me, 'cosm.remove', `${r.name} · ${r.by}`); touch(); return [200, { ok: true, items: Cosm.queue(db) }];
    }
    if (op === 'coins') {
      const u = byName(body.name); if (!u || !verified(u)) return [404, { error: 'user_not_found' }];
      const a = Coins.grant(u, body.amount, Date.now(), String(body.note || '').slice(0, 30)); if (!a) return [400, { error: 'bad_amount' }];
      audit(me, 'coin.grant', `${a > 0 ? '+' : ''}${a} → ${u.name}`); touch(); return [200, { ok: true, bal: Coins.view(u, Date.now()).bal }];
    }
    if (op === 'shards') {                                      // tặng / thu Glory Shard (có nhật ký)
      const u = byName(body.name); if (!u || !verified(u)) return [404, { error: 'user_not_found' }];
      const amt = Math.max(-1_000_000, Math.min(1_000_000, Math.floor(+body.amount || 0))), a = Shards.add(u, amt, 'grant', String(body.note || '').slice(0, 30), Date.now()); if (!a) return [400, { error: 'bad_amount' }];
      audit(me, 'shard.grant', `${a > 0 ? '+' : ''}${a} → ${u.name}`); touch(); return [200, { ok: true, bal: Shards.view(u).bal }];
    }
    if (op === 'ctitle') {                                      // gỡ title tùy chỉnh vi phạm
      const u = byName(body.name); if (!u || !u.ctitle) return [404, { error: 'user_not_found' }];
      audit(me, 'ctitle.revoke', `${u.ctitle.text || ''} → ${u.name}`); u.ctitle = null; touch(); return [200, { ok: true }];
    }
    if (op === 'shardstats') {                                  // thống kê kinh tế Shard + danh sách mã chưa dùng
      let circ = 0, holders = 0; for (const u of Object.values(db.users)) { const b = u.shard && u.shard.bal | 0; if (b > 0) { circ += b; holders++; } }
      const all = Object.values(db.scode), unused = all.filter((c) => !c.used), usedL = all.filter((c) => c.used);
      const e = db.econ || { fees: 0, cut: 0, sales: 0, n: 0 };
      return [200, { circ, holders, codes: { total: all.length, used: usedL.length, unused: unused.length, unusedValue: unused.reduce((a, c) => a + c.value, 0), usedValue: usedL.reduce((a, c) => a + c.value, 0) },
        econ: { fees: e.fees, cut: e.cut, sales: e.sales, n: e.n, minted: e.minted || 0 }, list: unused.sort((a, b) => b.created - a.created).slice(0, 50).map((c) => ({ id: c.id, value: c.value, created: c.created, note: c.note || '' })) }];
    }
    if (op === 'shardrevoke') {                                 // thu hồi 1 mã chưa dùng
      const h = Object.keys(db.scode).find((k) => db.scode[k].id === String(body.id || '') && !db.scode[k].used); if (!h) return [404, { error: 'no_code' }];
      audit(me, 'shardcode.revoke', `${db.scode[h].value}${db.scode[h].note ? ' · ' + db.scode[h].note : ''}`); delete db.scode[h]; touch(); return [200, { ok: true }];
    }
    if (op === 'shardcode') {                                   // tạo mã nạp Glory Shard (mã thật chỉ hiện một lần, server chỉ giữ bản băm)
      const count = Math.max(1, Math.min(100, body.count | 0 || 1)), value = Math.max(1, Math.min(100000, body.value | 0)), note = String(body.note || '').replace(/\s+/g, ' ').trim().slice(0, 40), codes = [];
      while (codes.length < count) { const k = newShardCode(), h = sha(k); if (db.scode[h]) continue; db.scode[h] = { id: crypto.randomBytes(4).toString('hex'), value, created: Date.now(), used: null, note }; codes.push(k); }
      audit(me, 'shardcode.create', `${count} × ${value}${note ? ' · ' + note : ''}`); touch(); return [200, { codes, value }];
    }
    if (op === 'grant') {
      const t = T.find((x) => x.id === body.title), u = byName(body.name);
      if (!t) return [404, { error: 'not_found' }];
      if (t.perm && L < 3) return [403, { error: 'not_owner' }];             // title có quyền chỉ Owner tặng / thu hồi
      if (!u || !verified(u)) return [404, { error: 'user_not_found' }];
      u.titles = (u.titles || []).filter((x) => x !== t.id);
      if (body.on !== false) u.titles.push(t.id);
      audit(me, body.on === false ? 'title.revoke' : 'title.grant', `${t.name} → ${u.name}`);
      touch(); return [200, dump()];
    }
    if (op === 'online') {
      const now = Date.now(), list = onlineIds().map((id) => ({ u: db.users[id], p: pres[id] })).filter((x) => x.u && x.p.mode !== 'invisible')
        .map(({ u, p }) => ({ id: u.id, name: u.name, kind: u.gSub ? 'google' : u.mcUuid ? 'microsoft' : 'offline', status: p.status === 'playing' ? 'playing' : 'online', mode: p.mode, version: String(p.version || '').slice(0, 20), role: ['', 'mod', 'admin', 'owner'][lvlOf(u)], ago: Math.round((now - p.at) / 1000) }))
        .sort((a, b) => (a.status === 'playing' ? -1 : 1) - (b.status === 'playing' ? -1 : 1) || a.name.localeCompare(b.name)).slice(0, 50);
      return [200, { players: list, total: onlineIds().length }];
    }
    if (op === 'health') {
      const mu = process.memoryUsage();
      return [200, { uptime: Math.round(process.uptime()), rssMb: Math.round(mu.rss / 1048576), heapMb: Math.round(mu.heapUsed / 1048576), node: process.version, online: onlineIds().length, rooms: rooms.size, hosts: hostCtl.size, pollers: [...sig.values()].filter((x) => x.wait).length, store: remote ? 'upstash' : 'file', maint: !!db.maint.on, now: Date.now() }];
    }
    if (op === 'audit') return [200, { log: db.audit.slice(0, 120) }];
    if (op === 'broadcast') {
      const kind = body.kind === 'refresh' ? 'refresh' : 'news';
      const sent = broadcast(me.id, kind); audit(me, 'broadcast.' + kind, `${sent} client(s)`); return [200, { sent }];
    }
    if (op === 'maint') {
      const on = !!body.on, msg = String(body.msg || '').replace(/\s+/g, ' ').trim().slice(0, 160);
      db.maint = { on, msg: on ? msg : '', by: me.name, at: Date.now() }; audit(me, on ? 'maint.on' : 'maint.off', msg); touch();
      return [200, { maint: db.maint }];
    }
    if (op === 'capes') {
      const off = Math.max(0, body.offset | 0), g = Object.values(db.capes).map((c) => ({ id: c.id, name: c.name + ' · ' + ((db.users[c.by] || {}).name || '?'), img: c.img, at: c.at, banned: !!(db.users[c.by] || {}).capeBan, gallery: true, likes: (c.likes || []).length, favs: (c.favs || []).length, rep: Object.keys(c.rep || {}).length }));
      const old = Object.values(db.users).filter((u) => u.cape || u.capeBan).map((u) => ({ id: u.id, name: u.name, img: u.cape ? u.cape.img : '', at: u.cape ? u.cape.at : 0, banned: !!u.capeBan }));
      const all = [...g, ...old].sort((a, b) => b.at - a.at);
      return [200, { total: all.length, capes: all.slice(off, off + 12) }];
    }
    if (op === 'capedel' || op === 'capeunban') {
      const gc = db.capes[String(body.id)], t = gc ? db.users[gc.by] : db.users[String(body.id)];
      if (!gc && !t) return [404, { error: 'user_not_found' }];
      if (op === 'capedel') { if (gc) delete db.capes[gc.id]; else delete t.cape; if (body.ban && t) t.capeBan = true; audit(me, body.ban ? 'cape.remove+ban' : 'cape.remove', (gc ? gc.name + ' · ' : '') + (t ? t.name : '?')); }
      else { delete t.capeBan; audit(me, 'cape.unban', t.name); }
      touch(); return [200, { ok: true }];
    }
    if (op === 'stats') {
      const all = Object.values(db.users), now = Date.now();
      return [200, { users: all.length, verified: all.filter(verified).length, online: all.filter((u) => pres[u.id] && now - pres[u.id].at < 90_000).length, premium: all.filter(vipOn).length, rooms: rooms.size, titles: T.length, keysFree: Object.values(db.keys).filter((k) => !k.used).length, keysUsed: Object.values(db.keys).filter((k) => k.used).length, banned: all.filter((u) => u.banned).length }];
    }
    if (op === 'users') return [200, { users: usersOf(String(body.q || '').toLowerCase().slice(0, 24)) }];
    if (op === 'ban' || op === 'mute') {
      const t = target(); if (!t) return [404, { error: 'user_not_found' }];
      const f = op === 'ban' ? 'banned' : 'muted'; if (body.on === false) delete t[f]; else t[f] = true;
      if (f === 'banned' && t.banned) delete pres[t.id];
      audit(me, (body.on === false ? 'un' : '') + op, t.name);
      touch(); return [200, { users: usersOf(String(body.q || '').toLowerCase().slice(0, 24)) }];
    }
    if (op === 'announce') {
      const text = String(body.text || '').replace(/\s+/g, ' ').trim().slice(0, 280);
      if (!text) return [400, { error: 'bad_text' }];
      db.news = { id: crypto.randomUUID().slice(0, 8), text, at: Date.now() }; audit(me, 'announce', text);
      const sent = broadcast(me.id, 'news'); touch(); return [200, { news: db.news, sent }];
    }
    if (op === 'announce_clear') { db.news = null; audit(me, 'announce.clear', ''); broadcast(me.id, 'news'); touch(); return [200, { news: null }]; }
    if (op === 'keys') {
      const count = Math.max(1, Math.min(100, body.count | 0 || 1)), rank = Ranks.BY.has(body.rank) ? body.rank : '', days = body.days === '' || body.days == null ? (rank ? Ranks.BY.get(rank).days : 0) : Math.max(0, Math.min(3650, body.days | 0)), keys = [], note = String(body.note || '').replace(/\s+/g, ' ').trim().slice(0, 40);
      while (keys.length < count) { const k = rank ? newRankKey(rank) : newKey(), h = sha(k); if (db.keys[h]) continue; db.keys[h] = { id: crypto.randomBytes(4).toString('hex'), days, rank, created: Date.now(), used: null, hint: k.slice(0, 8) + '…', note }; keys.push(k); }
      audit(me, 'keys.create', `${count} × ${rank || 'legacy'} ${days ? days + 'd' : 'forever'}${note ? ' · ' + note : ''}`);
      touch(); return [200, { keys, days, rank }];
    }
    if (op === 'keylist') {
      let changed = false; for (const k of Object.values(db.keys)) if (!k.id) { k.id = crypto.randomBytes(4).toString('hex'); changed = true; } if (changed) touch();
      const all = Object.values(db.keys), list = all.sort((a, b) => (b.created || 0) - (a.created || 0)).slice(0, 300).map((k) => ({ id: k.id, hint: k.hint || '…', rank: k.rank || '', days: k.days, created: k.created, note: k.note || '', used: k.used ? { by: (db.users[k.used.by] || {}).name || '?', at: k.used.at } : null }));
      return [200, { keys: list, total: all.length, free: all.filter((k) => !k.used).length }];
    }
    if (op === 'keydel') {
      const h = Object.keys(db.keys).find((x) => db.keys[x].id === body.id); if (!h) return [404, { error: 'not_found' }];
      if (db.keys[h].used) return [409, { error: 'key_used' }];
      audit(me, 'key.delete', db.keys[h].hint || ''); delete db.keys[h]; touch(); return [200, { ok: true }];
    }
    if (op === 'premium') {
      const t = byName(body.name); if (!t || !verified(t)) return [404, { error: 'user_not_found' }];
      if (body.on === false) t.plan = null;
      else { const days = Math.max(0, Math.min(3650, body.days | 0)), now = Date.now(), base = vipOn(t) && t.plan.until ? t.plan.until : now; t.plan = { rank: Ranks.BY.has(body.rank) ? body.rank : (t.plan && t.plan.rank) || 'gold', until: days ? base + days * 86_400_000 : null, since: t.plan ? t.plan.since : now }; }
      audit(me, body.on === false ? 'premium.revoke' : 'premium.give', `${t.name}${body.on === false ? '' : ' · ' + (body.days | 0 ? (body.days | 0) + 'd' : 'forever')}`);
      touch(); return [200, { users: usersOf(String(t.name).toLowerCase()) }];
    }
    if (op === 'role') {
      const t = byName(body.name); if (!t || !verified(t) || isOwner(t)) return [404, { error: 'user_not_found' }];
      const r = ['mod', 'admin'].includes(body.role) ? body.role : ''; if (r) t.role = r; else delete t.role;
      audit(me, 'role.set', `${t.name} → ${r || 'none'}`);
      touch(); return [200, { users: usersOf(String(t.name).toLowerCase()) }];
    }
    return [404, { error: 'not_found' }];
  }
  if (p === '/api/google/rename' && m === 'POST') {
    if (!me.gSub) return [403, { error: 'need_login' }];
    if (!NAME_RE.test(body.name || '')) return [400, { error: 'bad_name' }];
    if (me.renamed && Date.now() - me.renamed < RENAME_MS) return [429, { error: 'rename_wait' }];
    const clash = byName(body.name);
    if (clash && clash !== me) { if (verified(clash)) return [409, { error: 'name_taken' }]; clash.name = (clash.name.slice(0, 12) + '_' + crypto.randomBytes(2).toString('hex')).slice(0, 16); }
    me.name = body.name; me.renamed = Date.now(); touch();
    return [200, snapshot(me)];
  }

  if (p === '/api/sync' && m === 'POST') {
    if (!me.fid && FID.test(String(body.fid)) && !byFid(body.fid)) { me.fid = String(body.fid); touch(); }   // tài khoản đăng ký từ trước: nhận ID của client nếu còn trống
    if ('stats' in body) { me.stats = cleanStats(body.stats); touch(); }
    const q = body.presence;
    if (q && typeof q === 'object') {
      const lan = q.lan && Number.isInteger(q.lan.port) ? { port: q.lan.port, ips: (q.lan.ips || []).filter((x) => typeof x === 'string').slice(0, 6), address: String(q.lan.address || '').slice(0, 80), relay: q.lan.relay === true } : null;
      const srv = q.server && typeof q.server.address === 'string' ? { address: q.server.address.slice(0, 80), kind: q.server.kind === 'lan' ? 'lan' : 'public' } : null;
      pres[me.id] = { at: Date.now(), ip, mode: ['online', 'idle', 'dnd', 'invisible'].includes(q.mode) ? q.mode : 'online', status: ['online', 'playing'].includes(q.status) ? q.status : 'online', version: String(q.version || '').slice(0, 16), server: srv, lan };
    } else delete pres[me.id];
    if (verified(me)) { const g = Coins.tickPlay(me, !!(q && typeof q === 'object' && q.status === 'playing'), Date.now()); if (g) touch(); }
    return [200, snapshot(me)];
  }
  if (p === '/api/premium/redeem' && m === 'POST') {
    if (!me.mcUuid) return [403, { error: 'need_microsoft' }];    // Rank / Premium gắn với tài khoản Microsoft (Minecraft bản quyền), không dùng được với Google hay offline
    const now = Date.now(), recent = (tries.get(me.id) || []).filter((t) => now - t < 600_000);
    if (recent.length >= 5) return [429, { error: 'too_many' }];
    const key = String(body.key || '').trim(), rec = KEY_RE.test(key) ? db.keys[sha(key)] : null;
    if (!rec) { recent.push(now); tries.set(me.id, recent); return [404, { error: 'bad_key' }]; }
    if (rec.used) return [409, { error: 'key_used' }];
    const ap = Ranks.apply(me, rec, now); if (!ap.ok) return [409, { error: ap.error }];   // cùng rank: cộng dồn; cao hơn: đổi rank; thấp hơn: từ chối
    rec.used = { by: me.id, at: now }; touch();
    return [200, { ...snapshot(me), plan: me.plan }];
  }
  if (p === '/api/coin/daily' && m === 'POST') { const r = Coins.claimDaily(me, Date.now()); if (!r.ok) return [409, { error: r.error }]; touch(); return [200, { ...r, coin: Coins.view(me, Date.now()) }]; }
  if (p === '/api/partners' && m === 'GET') return [200, { servers: Partners.list(db), canEdit: lvlOf(me) >= 2, types: Partners.TYPES }];
  if (p === '/api/partners/save' && m === 'POST') {
    if (lvlOf(me) < 2) return [403, { error: 'need_admin' }];
    const r = Partners.save(db, me, body, Date.now()); if (r.error) return [400, { error: r.error }];
    audit(me, 'partner.save', (body && body.name) || r.id); touch(); return [200, { ok: true, id: r.id, servers: Partners.list(db) }];
  }
  if (p === '/api/partners/del' && m === 'POST') {
    if (lvlOf(me) < 2) return [403, { error: 'need_admin' }];
    const r = Partners.remove(db, body && body.id); if (r.error) return [404, { error: r.error }];
    audit(me, 'partner.del', body.id); touch(); return [200, { ok: true, servers: Partners.list(db) }];
  }
  if (p === '/api/gshop' && m === 'GET') return [200, Shop.view(db, me, Date.now())];
  if (p === '/api/gshop/buy' && m === 'POST') {
    if (/^rank_/.test(String(body.id || '')) && !me.mcUuid) return [403, { error: 'need_microsoft' }];
    if (!/^rank_/.test(String(body.id || '')) && !rankCan(me, 'shopTrade')) return [403, { error: 'rank_need', need: 'iron' }];   // mua rank luôn được; title/boost cần Iron
    const now = Date.now(), r = Shop.buy(db, me, String(body.id || ''), now, (days, note, rank, life) => { let k, h; do { k = rank ? newRankKey(rank) : newKey(); h = sha(k); } while (db.keys[h]); db.keys[h] = { id: crypto.randomBytes(4).toString('hex'), days, rank: rank || '', life: !!life, created: now, used: null, hint: k.slice(0, 8) + '…', note }; return k; });
    if (!r.ok) return [r.error === 'no_item' ? 404 : 409, { error: r.error, need: r.need }]; touch(); return [200, { ...r, shop: Shop.view(db, me, now), shard: Shards.view(me) }];
  }
  if (p === '/api/gshop/title' && m === 'POST') { const now = Date.now(), r = Shop.setTitle(me, body.text, String(body.color || ''), now, body.fx, body.img); if (!r.ok) return [r.error === 'no_rental' ? 409 : 400, { error: r.error }]; touch(); return [200, { ok: true, shop: Shop.view(db, me, now) }]; }
  if (p === '/api/economy' && m === 'GET') { const now = Date.now(), lv = lvlOf(me); return [200, { rules: Eco.RULES, quests: Eco.state(me, db, now), staff: lv > 0 ? Eco.staffView(me, lv, now) : null, coin: Coins.view(me, now), shard: Shards.view(me) }]; }
  if (p === '/api/quest/claim' && m === 'POST') { if (!rankCan(me, 'quests')) return [403, { error: 'rank_need', need: 'copper' }]; const now = Date.now(), r = Eco.claim(me, db, String(body.id || ''), now); if (!r.ok) return [r.error === 'no_quest' ? 404 : 409, { error: r.error }]; touch(); return [200, { ...r, coin: Coins.view(me, now), quests: Eco.state(me, db, now) }]; }
  if (p === '/api/staff/stipend' && m === 'POST') { const now = Date.now(), lv = lvlOf(me); if (lv < 1) return [403, { error: 'forbidden' }]; const r = Eco.stipend(db, me, lv, now); if (!r.ok) return [409, { error: r.error }]; touch(); return [200, { ...r, shard: Shards.view(me), staff: Eco.staffView(me, lv, now) }]; }
  if (p === '/api/shard' && m === 'GET') return [200, { shard: Shards.view(me) }];
  if (p === '/api/shard/redeem' && m === 'POST') {            // nạp Glory Shard bằng mã
    const now = Date.now(), recent = (tries.get('s' + me.id) || []).filter((t) => now - t < 600_000);
    if (recent.length >= 5) return [429, { error: 'too_many' }];
    const code = String(body.code || '').trim().toUpperCase(), rec = SHARD_RE.test(code) ? db.scode[sha(code)] : null;
    if (!rec) { recent.push(now); tries.set('s' + me.id, recent); return [404, { error: 'bad_code' }]; }
    if (rec.used) return [409, { error: 'code_used' }];
    rec.used = { by: me.id, at: now }; Shards.add(me, rec.value, 'topup', '', now); touch();
    return [200, { ok: true, amount: rec.value, shard: Shards.view(me) }];
  }
  if (p === '/api/shop' && m === 'GET') return [200, { items: Coins.catalog(), coin: Coins.view(me, Date.now()) }];
  if (p === '/api/shop/buy' && m === 'POST') {
    const now = Date.now(), recent = (actTimes.get(me.id) || []).filter((x) => now - x < 10_000); if (recent.length >= 20) return [429, { error: 'slow_down' }]; recent.push(now); actTimes.set(me.id, recent);
    const r = Coins.buy(me, String(body.item || ''), now); if (!r.ok) return [r.error === 'no_item' ? 404 : 409, { error: r.error }]; touch(); return [200, { ok: true, coin: Coins.view(me, now) }];
  }
  if (p === '/api/shop/equip' && m === 'POST') { const r = Coins.equip(me, String(body.slot || ''), String(body.item || '')); if (!r.ok) return [400, { error: r.error }]; touch(); return [200, { ok: true, coin: Coins.view(me, Date.now()) }]; }
  if (p.startsWith('/api/cosm')) {                          // chợ cosmetic 3D
    const now = Date.now(), sp = url.searchParams, fail = (r) => [r.error === 'forbidden' || /^cm_rank_/.test(r.error) ? 403 : r.error === 'cm_gone' ? 404 : r.error === 'cm_poor' || r.error === 'cm_nofee' || r.error === 'cm_owned' || r.error === 'cm_limit' || r.error === 'cm_pending' || r.error === 'cm_fast' || r.error === 'cm_dupname' ? 409 : 400, { error: r.error }];
    if (p === '/api/cosm' && m === 'GET') return [200, { ...Cosm.list(db, me, { slot: sp.get('slot'), q: sp.get('q'), sort: sp.get('sort'), kind: sp.get('kind'), offset: sp.get('offset'), saved: sp.get('saved'), by: sp.get('by') }), min: Cosm.MIN_PRICE, max: Cosm.MAX_PRICE, cut: Cosm.CUT, fee: Cosm.FEE }];
    if (p === '/api/cosm/mine' && m === 'GET') return [200, Cosm.mine(db, me)];
    if (p === '/api/cosm/item' && m === 'GET') { const it = Cosm.item(db, me, String(sp.get('id') || ''), lvlOf(me) >= 1); return it ? [200, it] : [404, { error: 'cm_gone' }]; }
    if (p === '/api/cosm/pv' && m === 'GET') { const r = Cosm.preview(db, me, String(sp.get('id') || ''), lvlOf(me) >= 1); return r ? [200, r] : [404, { error: 'cm_gone' }]; }
    if (m !== 'POST') return [404, { error: 'not_found' }];
    const recent = (actTimes.get(me.id) || []).filter((x) => now - x < 10_000); if (recent.length >= 20) return [429, { error: 'slow_down' }]; recent.push(now); actTimes.set(me.id, recent);
    if (p === '/api/cosm/upload') { const rkk = rankNow(me), r = Cosm.upload(db, me, body, now, { free: lvlOf(me) > 0, lv: rkk.lv, publish: !!rkk.cap.publish, caps: Ranks.fpCaps(rkk) }); if (r.error) return fail(r); touch(); return [201, { ...r, shard: Shards.view(me) }]; }
    if (p === '/api/cosm/react') { const r = Cosm.react(db, me, String(body.id || ''), String(body.kind || ''), body.on !== false); if (r.error) return fail(r); touch(); return [200, r]; }
    if (p === '/api/cosm/buy') { const r = Cosm.buy(db, me, String(body.id || ''), now); if (r.error) return fail(r); touch(); return [200, { ok: true, shard: Shards.view(me), mine: Cosm.mine(db, me) }]; }
    if (p === '/api/cosm/equip') { const r = Cosm.equip(db, me, String(body.slot || ''), String(body.id || '')); if (r.error) return fail(r); touch(); return [200, { ok: true, equip: Cosm.mine(db, me).equip }]; }
    if (p === '/api/cosm/delete') { const r = Cosm.remove(db, me, String(body.id || ''), false, now); if (r.error) return fail(r); touch(); return [200, { ...r, shard: Shards.view(me) }]; }
    return [404, { error: 'not_found' }];
  }
  if (p === '/api/cape/set' && m === 'POST') {            // cape tự chọn của Premium: lưu lên máy chủ để nhân viên duyệt
    if (!canPremium(me)) return [403, { error: 'need_premium' }];
    if (me.capeBan) return [403, { error: 'cape_banned' }];
    const img = String(body.img || ''); if (!CAPE_RE.test(img) || Buffer.from(img.slice(22, 60), 'base64').subarray(0, 4).toString('hex') !== '89504e47') return [400, { error: 'bad_img' }];
    me.cape = { img, at: Date.now() }; touch(); return [200, { ok: true }];
  }
  if (p === '/api/cape/clear' && m === 'POST') { delete me.cape; touch(); return [200, { ok: true }]; }

  // ---- Cape Gallery: cape cộng đồng (tài khoản Google / Microsoft được đăng; ai cũng tải về dùng được) ----
  if (p === '/api/capes' && m === 'GET') {
    const q = (url.searchParams.get('q') || '').toLowerCase().trim().slice(0, 24), mine = url.searchParams.get('mine') === '1', favOnly = url.searchParams.get('fav') === '1';
    let sort = url.searchParams.get('sort') || 'new'; if (sort === 'pop') sort = 'dl';
    if (!['new', 'likes', 'favs', 'dl', 'rep'].includes(sort) || (sort === 'rep' && lvlOf(me) < 2)) sort = 'new';
    const off = Math.max(0, (url.searchParams.get('offset') | 0)), lim = 18;
    let all = Object.values(db.capes);
    if (mine) all = all.filter((c) => c.by === me.id);
    if (favOnly) all = all.filter((c) => (c.favs || []).includes(me.id));
    if (q) all = all.filter((c) => c.name.toLowerCase().includes(q) || (c.desc || '').toLowerCase().includes(q) || ((db.users[c.by] || {}).name || '').toLowerCase().includes(q));
    const n = { likes: (c) => (c.likes || []).length, favs: (c) => (c.favs || []).length, dl: (c) => c.dl || 0, rep: (c) => Object.keys(c.rep || {}).length };
    all.sort(sort === 'new' ? (x, y) => y.at - x.at : (x, y) => n[sort](y) - n[sort](x) || (y.likes || []).length - (x.likes || []).length || y.at - x.at);
    if (sort === 'rep') all = all.filter((c) => n.rep(c) > 0);
    return [200, { total: all.length, capes: all.slice(off, off + lim).map((c) => capeOut(c, me)) }];
  }
  // like / favourite: bật-tắt, mỗi tài khoản đã xác minh một lần cho mỗi cape (số liệu ai cũng thấy)
  if ((p === '/api/capes/like' || p === '/api/capes/fav') && m === 'POST') {
    if (!verified(me)) return [403, { error: 'need_verified' }];
    const c = db.capes[String(body.id)]; if (!c) return [404, { error: 'cape_not_found' }];
    const key = p.endsWith('like') ? 'likes' : 'favs';
    if (key === 'likes' && c.by === me.id) return [400, { error: 'own_cape' }];
    const arr = (c[key] ||= []), i = arr.indexOf(me.id);
    if (i >= 0) arr.splice(i, 1); else arr.push(me.id);
    touch(); return [200, { cape: { id: c.id, likes: (c.likes || []).length, favs: (c.favs || []).length, liked: (c.likes || []).includes(me.id), faved: (c.favs || []).includes(me.id) } }];
  }
  // báo cáo: mỗi người một lần cho mỗi cape; nhân viên thấy số báo cáo và xử lý (xoá cape / cấm đăng cape)
  if (p === '/api/capes/report' && m === 'POST') {
    if (!verified(me)) return [403, { error: 'need_verified' }];
    const c = db.capes[String(body.id)]; if (!c) return [404, { error: 'cape_not_found' }];
    if (c.by === me.id) return [400, { error: 'own_cape' }];
    const why = CAPE_REPORT_WHY.includes(body.why) ? body.why : 'other';
    c.rep ||= {}; if (c.rep[me.id]) return [409, { error: 'already_reported' }];
    if (Object.keys(c.rep).length >= 50) return [200, { ok: true }];
    c.rep[me.id] = why; audit(me, 'cape.report', `${c.name} (${(db.users[c.by] || {}).name || '?'}) · ${why}`); touch(); return [200, { ok: true }];
  }
  if (p === '/api/capes/upload' && m === 'POST') {
    if (!verified(me)) return [403, { error: 'need_verified' }];
    if (me.capeBan) return [403, { error: 'cape_banned' }];
    const name = String(body.name || '').replace(/\s+/g, ' ').trim(), img = String(body.img || '');
    const desc = String(body.desc || '').replace(/[\u0000-\u001f\u007f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120);   // mô tả cape: tối đa 120 ký tự, bỏ ký tự điều khiển và < >
    if (!CAPE_NAME_RE.test(name)) return [400, { error: 'bad_cape_name' }];
    const info = capePng(img); if (!info) return [400, { error: 'bad_img' }];
    const mineList = Object.values(db.capes).filter((c) => c.by === me.id);
    if (mineList.length >= 8) return [409, { error: 'cape_limit' }];
    if (mineList.some((c) => c.name.toLowerCase() === name.toLowerCase())) return [409, { error: 'cape_name_taken' }];
    if (Object.keys(db.capes).length >= 1500) return [507, { error: 'gallery_full' }];
    const id = crypto.randomBytes(5).toString('hex'); db.capes[id] = { id, name, desc, by: me.id, at: Date.now(), dl: 0, w: info.w, img }; touch();
    return [200, { cape: capeOut(db.capes[id], me) }];
  }
  if (p === '/api/capes/delete' && m === 'POST') {
    const c = db.capes[String(body.id)]; if (!c) return [404, { error: 'cape_not_found' }];
    if (c.by !== me.id && lvlOf(me) < 2) return [403, { error: 'forbidden' }];
    delete db.capes[c.id]; if (c.by !== me.id) audit(me, 'cape.remove', `${c.name} (${(db.users[c.by] || {}).name || '?'})`); touch(); return [200, { ok: true }];
  }
  if (p === '/api/capes/get' && m === 'POST') {            // tải về: trả ảnh đầy đủ và tính lượt tải (mỗi người một lần mỗi giờ)
    const c = db.capes[String(body.id)]; if (!c) return [404, { error: 'cape_not_found' }];
    const k = me.id + ':' + c.id, t = capeDl.get(k) || 0;
    if (Date.now() - t > 3_600_000) { capeDl.set(k, Date.now()); c.dl = (c.dl || 0) + 1; touch(); }
    return [200, { cape: { ...capeOut(c, me), img: c.img } }];
  }
  if (p === '/api/search' && m === 'GET') {
    const q = (url.searchParams.get('q') || '').toLowerCase().slice(0, 16);
    if (q.length < 2) return [200, { users: [] }];
    const r = rel(me.id);
    const users = Object.values(db.users).filter((u) => u.id !== me.id && verified(u) && u.name.toLowerCase().includes(q)).slice(0, 20)
      .map((u) => ({ ...brief(u), rel: r.friends.includes(u.id) ? 'friend' : r.in.includes(u.id) ? 'in' : r.out.includes(u.id) ? 'out' : 'none' }));
    return [200, { users }];
  }
  if (p === '/api/friends/request' && m === 'POST') {
    // Tài khoản offline chỉ tìm được bằng ID 12 số (tên offline ai cũng đặt được); tên chỉ dùng cho tài khoản Premium đã xác minh
    const t = body.fid != null ? byFid(body.fid) : body.id ? db.users[body.id] : (() => { const u = byName(body.name); return u && verified(u) ? u : undefined; })();
    if (!t || t.id === me.id) return [404, { error: 'not_found' }];
    const a = rel(me.id), b = rel(t.id);
    if (a.friends.includes(t.id)) return [200, snapshot(me)];
    { const fc = rankNow(me).cap.friends || 0; if (!fc) return [403, { error: 'rank_need', need: 'copper' }]; if (a.friends.length >= fc) return [403, { error: 'friends_full', max: fc }]; }
    if (a.in.includes(t.id)) { drop(a.in, t.id); drop(b.out, me.id); a.friends.push(t.id); b.friends.push(me.id); }
    else if (!a.out.includes(t.id)) { a.out.push(t.id); b.in.push(me.id); }
    touch(); return [200, snapshot(me)];
  }
  if (['/api/friends/accept', '/api/friends/decline', '/api/friends/remove'].includes(p) && m === 'POST') {
    const t = db.users[body.id]; if (!t) return [404, { error: 'not_found' }];
    const a = rel(me.id), b = rel(t.id);
    if (p.endsWith('accept')) { const fc = rankNow(me).cap.friends || 0; if (!fc) return [403, { error: 'rank_need', need: 'copper' }]; if (a.friends.length >= fc) return [403, { error: 'friends_full', max: fc }]; if (a.in.includes(t.id)) { drop(a.in, t.id); drop(b.out, me.id); a.friends.push(t.id); b.friends.push(me.id); } }
    else { for (const k of ['in', 'out', 'friends']) { drop(a[k], t.id); drop(b[k], me.id); } if (p.endsWith('remove')) { if (me.chat) delete me.chat[t.id]; if (t.chat) delete t.chat[me.id]; } } // decline = từ chối / hủy lời mời; remove = hủy kết bạn
    touch(); return [200, snapshot(me)];
  }
  if (p.startsWith('/api/room/')) {
    const now = Date.now();
    if (p === '/api/room/create' && m === 'POST') {
      const recent = (roomTimes.get(me.id) || []).filter((x) => now - x < 60_000);
      if (recent.length >= 10) return [429, { error: 'slow_down' }];
      recent.push(now); roomTimes.set(me.id, recent);
      sigOf(me.id).last = now;
      const cur = roomOf(me.id); if (cur) roomLeave(cur, me.id);
      const r = { id: crypto.randomBytes(8).toString('hex'), host: me.id, members: [me.id], invited: new Map(), at: now }; rooms.set(r.id, r);
      return [201, roomView(r)];
    }
    if (p === '/api/room/invite' && m === 'POST') {
      const r = rooms.get(String(body.room)), t = db.users[body.to];
      if (!r || !r.members.includes(me.id)) return [404, { error: 'no_room' }];
      if (!t || !rel(me.id).friends.includes(t.id)) return [403, { error: 'not_friends' }];
      if (r.members.includes(t.id)) return [200, roomView(r)];
      if (r.members.length + r.invited.size >= ROOM_MAX) return [409, { error: 'room_full' }];
      const recent = (roomTimes.get(me.id) || []).filter((x) => now - x < 60_000);
      if (recent.length >= 30) return [429, { error: 'slow_down' }];
      recent.push(now); roomTimes.set(me.id, recent);
      r.invited.set(t.id, now); pushSig(t.id, me.id, r.id, 'rinvite', { n: r.members.length });
      return [200, roomView(r)];
    }
    if (p === '/api/room/join' && m === 'POST') {
      const r = rooms.get(String(body.room));
      if (!r) return [404, { error: 'no_room' }];
      if (!r.members.includes(me.id)) {
        if (!r.invited.has(me.id)) return [403, { error: 'not_invited' }];
        if (r.members.length >= ROOM_MAX) return [409, { error: 'room_full' }];
        sigOf(me.id).last = now;
        const cur = roomOf(me.id); if (cur) roomLeave(cur, me.id);
        r.invited.delete(me.id); r.members.push(me.id);
        for (const x of r.members) if (x !== me.id) pushSig(x, me.id, r.id, 'rjoin');
      }
      return [200, roomView(r)];
    }
    if (p === '/api/room/leave' && m === 'POST') {
      const r = rooms.get(String(body.room)); if (r && r.members.includes(me.id)) roomLeave(r, me.id);
      return [200, { ok: true }];
    }
    if (p === '/api/room/state' && m === 'GET') {
      const r = rooms.get(String(url.searchParams.get('room')));
      if (!r || !r.members.includes(me.id)) return [404, { error: 'no_room' }];
      return [200, roomView(r)];
    }
    return [404, { error: 'not_found' }];
  }
  if (p === '/api/call/ice' && m === 'GET') return [200, { iceServers: iceServers() }];
  if (p === '/api/call/signal' && m === 'POST') {
    const t = db.users[body.to], isRoom = ROOM_SIG.includes(body.type);
    if (!t) return [403, { error: 'not_friends' }];
    if (isRoom) { const r = rooms.get(String(body.callId)); if (!r || !r.members.includes(me.id) || !r.members.includes(t.id)) return [403, { error: 'not_in_room' }]; }
    else if (!rel(me.id).friends.includes(t.id)) return [403, { error: 'not_friends' }];
    if (!(isRoom || SIG_TYPES.includes(body.type)) || typeof body.callId !== 'string' || !/^[A-Za-z0-9_-]{6,40}$/.test(body.callId)) return [400, { error: 'bad_signal' }];
    const data = body.data == null ? null : body.data;
    if (data != null && JSON.stringify(data).length > 40_000) return [413, { error: 'too_large' }];
    const now = Date.now(), recent = (sigTimes.get(me.id) || []).filter((x) => now - x < 10_000);
    if (recent.length >= (isRoom ? 300 : 80)) return [429, { error: 'slow_down' }];
    recent.push(now); sigTimes.set(me.id, recent);
    const box = sigOf(t.id); box.last = now;
    box.q.push({ s: ++box.seq, from: me.id, callId: body.callId, type: body.type, data, at: now });
    if (box.q.length > 200) box.q.splice(0, box.q.length - 200);
    if (box.wait) { const w = box.wait; box.wait = null; clearTimeout(w.timer); w.done(); }
    return [200, { ok: true }];
  }
  if (p === '/api/call/poll' && m === 'GET') {       // long-poll: giữ yêu cầu tới 25 giây cho tới khi có tín hiệu. after = mã tín hiệu cuối đã nhận (xác nhận để xoá)
    const after = +url.searchParams.get('after') || 0, box = sigOf(me.id); box.last = Date.now();
    const take = () => { box.q = box.q.filter((x) => x.s > after && Date.now() - x.at < 60_000); return { signals: box.q.map((x) => ({ s: x.s, from: x.from, callId: x.callId, type: x.type, data: x.data })), seq: box.seq }; };
    if (box.q.some((x) => x.s > after)) return [200, take()];
    return new Promise((resolve) => {
      if (box.wait) { clearTimeout(box.wait.timer); box.wait.done(); }       // chỉ giữ một yêu cầu chờ cho mỗi người
      const done = () => resolve([200, take()]);
      box.wait = { done, timer: setTimeout(() => { if (box.wait && box.wait.done === done) box.wait = null; done(); }, 25_000) };
    });
  }
  if (p === '/api/msg/send' && m === 'POST') {
    if (me.muted) return [403, { error: 'muted' }];
    const t = db.users[body.to], text = typeof body.text === 'string' ? body.text.replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n').trim() : '';
    if (!t || !rel(me.id).friends.includes(t.id)) return [403, { error: 'not_friends' }];
    const fl = body.file ? (fileOk(body.file) && db.files[body.file]) : null;
    if (body.file && (!fl || fl.o !== me.id || !fl.acl.includes(t.id))) return [400, { error: 'bad_file' }];
    const att = fl ? { f: body.file, n: fl.n, s: fl.s, k: kindOf(fl.t) } : null; if (att && att.k === 'img' && body.w > 0 && body.h > 0) { att.w = Math.min(20000, body.w | 0); att.h = Math.min(20000, body.h | 0); }
    if ((!text && !att) || [...text].length > MSG_MAX) return [400, { error: 'bad_msg' }];
    const now = Date.now(), recent = (sendTimes.get(me.id) || []).filter((x) => now - x < 10_000);
    if (recent.length >= 12) return [429, { error: 'slow_down' }];
    recent.push(now); sendTimes.set(me.id, recent);
    const a = chatOf(me, t.id), b = chatOf(t, me.id);
    const at = nextVer(a, b);
    a.push(att ? { t: at, m: 1, x: text, a: att } : { t: at, m: 1, x: text }); b.push(att ? { t: at, x: text, a: att } : { t: at, x: text });
    for (const [u, c] of [[me, a], [t, b]]) { if (c.length > MSG_PER_CHAT) c.splice(0, c.length - MSG_PER_CHAT); trimChats(u); }
    Eco.onChat(me, now); (me.readAt ||= {})[t.id] = at;                                   // gửi tin = đã đọc mọi thứ trước đó
    touch(); return [201, { msg: msgOut(a[a.length - 1]) }];
  }
  if (p === '/api/msg/list' && m === 'GET') {
    const id = url.searchParams.get('with') || '', after = +url.searchParams.get('after') || 0;
    if (!rel(me.id).friends.includes(id)) return [403, { error: 'not_friends' }];
    const c = (me.chat && me.chat[id]) || [];
    const out = c.filter((x) => verOf(x) > after).map(msgOut);
    if (url.searchParams.get('read') === '1' && c.length) { const last = c[c.length - 1].t; if (readAt(me, id) < last) { (me.readAt ||= {})[id] = last; touch(); } }
    return [200, { msgs: out }];
  }
  if (p === '/api/msg/recall' || p === '/api/msg/react' || p === '/api/msg/delete' || p === '/api/msg/clear' || p === '/api/msg/pin') {
    if (m !== 'POST') return [405, { error: 'method' }];
    const t = db.users[body.with];
    if (!t || !rel(me.id).friends.includes(t.id)) return [403, { error: 'not_friends' }];
    const now = Date.now(), recent = (actTimes.get(me.id) || []).filter((x) => now - x < 10_000);
    if (recent.length >= 30) return [429, { error: 'slow_down' }];
    recent.push(now); actTimes.set(me.id, recent);
    const a = chatOf(me, t.id), b = chatOf(t, me.id);
    if (p === '/api/msg/clear') {                                      // xóa cả cuộc trò chuyện chỉ ở phía mình
      const v = nextVer(a, b); let n = 0;
      for (const x of a) if (!x.h) { x.h = 1; x.x = ''; delete x.rm; delete x.rt; delete x.a; delete x.pn; x.v = v + n; n++; }
      touch(); return [200, { ok: true, n }];
    }
    const id = Math.floor(+body.t);
    const mine = a.find((x) => x.t === id); if (!mine || mine.h) return [404, { error: 'no_msg' }];
    const theirs = b.find((x) => x.t === id);
    const v = nextVer(a, b);
    if (p === '/api/msg/recall') {                                     // chỉ người gửi được thu hồi, mất ở cả hai phía
      if (!mine.m) return [403, { error: 'not_yours' }];
      if (mine.d) return [200, { msg: msgOut(mine) }];
      for (const [x, k] of [[mine, 1], [theirs, 2]]) if (x) { x.d = 1; x.x = ''; delete x.rm; delete x.rt; delete x.a; delete x.pn; x.v = v + k; }
      touch(); return [200, { msg: msgOut(mine) }];
    }
    if (p === '/api/msg/delete') {                                     // xóa chỉ ở phía mình
      mine.h = 1; mine.x = ''; delete mine.rm; delete mine.rt; delete mine.a; delete mine.pn; mine.v = v; touch(); return [200, { ok: true, msg: msgOut(mine) }];
    }
    if (p === '/api/msg/pin') {                                         // ghim tin nhắn: hiện ở cả hai phía, tối đa 5 tin mỗi cuộc trò chuyện
      if (mine.d) return [400, { error: 'recalled' }];
      const on = mine.pn ? 0 : 1; if (on && a.filter((x) => x.pn && !x.h && !x.d).length >= 5) return [400, { error: 'pin_limit' }];
      if (on) { mine.pn = 1; if (theirs) theirs.pn = 1; } else { delete mine.pn; if (theirs) delete theirs.pn; }
      mine.v = v; if (theirs) theirs.v = v + 1; touch(); return [200, { msg: msgOut(mine) }];
    }
    // thả emoji: mỗi người một emoji cho mỗi tin; gửi lại đúng emoji đang chọn hoặc chuỗi rỗng = gỡ
    if (mine.d) return [400, { error: 'recalled' }];
    const e = typeof body.e === 'string' ? body.e : '';
    if (e && (e.length > 16 || !/^\p{Extended_Pictographic}/u.test(e))) return [400, { error: 'bad_emoji' }];
    const next = e && mine.rm !== e ? e : '';
    if (next) { mine.rm = next; if (theirs) theirs.rt = next; } else { delete mine.rm; if (theirs) delete theirs.rt; }
    mine.v = v; if (theirs) theirs.v = v + 1;
    touch(); return [200, { msg: msgOut(mine) }];
  }
  if (p === '/api/msg/forward' && m === 'POST') {                      // chuyển tiếp một tin (kèm tệp) cho tối đa 5 người bạn
    if (me.muted) return [403, { error: 'muted' }];
    const src = db.users[body.with]; if (!src || !rel(me.id).friends.includes(src.id)) return [403, { error: 'not_friends' }];
    const orig = chatOf(me, src.id).find((x) => x.t === Math.floor(+body.t)); if (!orig || orig.h || orig.d) return [404, { error: 'no_msg' }];
    const targets = [...new Set(Array.isArray(body.to) ? body.to.map(String) : [])].slice(0, 5).map((id) => db.users[id]).filter((u) => u && u.id !== me.id && rel(me.id).friends.includes(u.id));
    if (!targets.length) return [400, { error: 'no_target' }];
    const now = Date.now(), recent = (sendTimes.get(me.id) || []).filter((x) => now - x < 10_000);
    if (recent.length + targets.length > 12) return [429, { error: 'slow_down' }];
    for (const u of targets) recent.push(now); sendTimes.set(me.id, recent);
    const f = orig.a && db.files[orig.a.f]; if (orig.a && !f) return [410, { error: 'file_gone' }];
    for (const u of targets) {
      if (f && !f.acl.includes(u.id)) f.acl.push(u.id);
      const a = chatOf(me, u.id), b = chatOf(u, me.id), at = nextVer(a, b), base = { x: orig.x, fw: 1 }; if (orig.a) base.a = { ...orig.a };
      a.push({ t: at, m: 1, ...base }); b.push({ t: at, ...base });
      for (const [w, c] of [[me, a], [u, b]]) { if (c.length > MSG_PER_CHAT) c.splice(0, c.length - MSG_PER_CHAT); trimChats(w); }
      (me.readAt ||= {})[u.id] = at;
    }
    touch(); return [201, { ok: true, n: targets.length }];
  }
  if (p === '/api/skin/set' && m === 'POST') {                         // skin tự chọn của tài khoản offline/Google: để bạn bè thấy đúng skin
    if (body.png == null) { delete me.skin; touch(); return [200, { ok: true, sk: 0 }]; }
    const buf = Buffer.from(String(body.png), 'base64');
    if (buf.length < 100 || buf.length > 200 * 1024 || buf.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a' || buf.readUInt32BE(16) !== 64 || buf.readUInt32BE(20) !== 64) return [400, { error: 'bad_skin' }];
    const h = crypto.createHash('sha1').update(buf).digest('hex').slice(0, 12);
    me.skin = { d: buf.toString('base64'), m: body.model === 'slim' ? 'slim' : 'classic', h }; touch(); return [200, { ok: true, sk: h }];
  }
  if (p === '/api/skin/get' && m === 'POST') {
    const t = db.users[body.id]; if (!t || !t.skin || (t.id !== me.id && !rel(me.id).friends.includes(t.id))) return [404, { error: 'no_skin' }];
    return [200, { png: t.skin.d, model: t.skin.m, sk: t.skin.h }];
  }
  if (p === '/api/chat/meta' && m === 'POST') {                        // ghim cuộc trò chuyện / gắn nhãn
    const t = db.users[body.with]; if (!t || !rel(me.id).friends.includes(t.id)) return [403, { error: 'not_friends' }];
    const cm = ((me.cm ||= {})[t.id] ||= {});
    if (body.pin != null) { if (body.pin) cm.pin = 1; else delete cm.pin; }
    if (body.label != null) { const id = String(body.label); if (!id) delete cm.lb; else if ((me.labels || []).some((l) => l.id === id)) cm.lb = id; else return [400, { error: 'bad_label' }]; }
    if (!Object.keys(cm).length) delete me.cm[t.id];
    touch(); return [200, snapshot(me)];
  }
  if (p === '/api/chat/labels' && m === 'POST') {                      // danh sách nhãn của riêng mình (tối đa 6)
    const src = Array.isArray(body.labels) ? body.labels.slice(0, 6) : [], old = me.labels || [], out = [];
    for (const l of src) {
      const n = typeof l.n === 'string' ? l.n.trim().slice(0, 16) : ''; if (!n) continue;
      const id = old.some((o) => o.id === l.id) ? l.id : crypto.randomBytes(3).toString('hex');
      out.push({ id, n, c: /^#[0-9a-f]{6}$/i.test(l.c) ? l.c : '#ffbe2e' });
    }
    me.labels = out; for (const cm of Object.values(me.cm || {})) if (cm.lb && !out.some((l) => l.id === cm.lb)) delete cm.lb;
    touch(); return [200, snapshot(me)];
  }
  if (p === '/api/profile' && m === 'PUT') { me.profile = cleanProfile(body, canPremium(me)); touch(); return [200, snapshot(me)]; }
  if (p.startsWith('/api/profile/') && m === 'GET') {
    const u = db.users[p.slice(13)]; if (!u) return [404, { error: 'not_found' }];
    return [200, { ...brief(u), isFriend: rel(me.id).friends.includes(u.id) }];
  }
  return [404, { error: 'not_found' }];
}

const server = http.createServer((req, res) => {
  const ip = ((process.env.TRUST_PROXY || process.env.RENDER) && String(req.headers['x-forwarded-for'] || '').split(',')[0].trim()) || req.socket.remoteAddress || '';
  const n = (hits.get(ip) || 0) + 1; hits.set(ip, n);
  const send = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
  if (n > 300) return send(429, { error: 'rate_limited' });
  if (req.method === 'POST' && req.url.startsWith('/api/file/up')) return void ready.then(() => fileUpload(req, res, send));
  if (req.method === 'GET' && req.url.startsWith('/api/file/get')) return void ready.then(() => fileDownload(req, res, send));
  let size = 0; const chunks = [];
  const bodyMax = req.method === 'POST' && req.url.startsWith('/api/cosm/upload') ? 1_200_000 : 400_000;   // đăng footprint có ảnh mẫu 1080p
  req.on('data', (c) => { size += c.length; if (size > bodyMax) { send(413, { error: 'too_large' }); req.destroy(); } else chunks.push(c); });
  req.on('end', () => {
    if (res.writableEnded) return;
    let body = {};
    if (chunks.length) { try { body = JSON.parse(Buffer.concat(chunks).toString()); } catch { return send(400, { error: 'bad_json' }); } }
    ready.then(() => route(req, body, ip)).then(([code, obj]) => send(code, obj)).catch(() => send(500, { error: 'server_error' }));
  });
});

// Chuyển tiếp LAN qua máy chủ (không cần VPN, không cần mở cổng router): chủ thế giới LAN giữ một kết nối điều khiển WebSocket tới đây;
// khi một người bạn bấm "Vào chơi", máy chủ báo cho chủ mở thêm một kết nối "accept" rồi nối thẳng hai kết nối đó với nhau (chỉ chuyển byte, không đọc nội dung).
let WebSocketServer = null; try { ({ WebSocketServer } = require('ws')); } catch {}
const hostCtl = new Map(), waiting = new Map(), pipeCount = new Map();   // userId -> ws điều khiển | mã kết nối -> chờ ghép | userId chủ -> số đường đang chạy
const MAX_PIPES = 8, BUF_MAX = 262144;
function relayConn(ws, url, me) {
  const kind = url.pathname;
  if (kind === '/relay/host') {
    const old = hostCtl.get(me.id); if (old && old !== ws) try { old.close(4000, 'replaced'); } catch {}
    hostCtl.set(me.id, ws); ws.alive = true; ws.on('pong', () => { ws.alive = true; });
    ws.on('close', () => { if (hostCtl.get(me.id) === ws) hostCtl.delete(me.id); });
    ws.on('error', () => {}); ws.on('message', () => {});
    return;
  }
  if (kind === '/relay/join') {
    const host = db.users[url.searchParams.get('to')], ctl = host && hostCtl.get(host.id);
    if (!host || !rel(me.id).friends.includes(host.id)) return ws.close(4403, 'not_friends');
    if (!ctl || ctl.readyState !== 1) return ws.close(4404, 'no_host');
    if ((pipeCount.get(host.id) || 0) >= MAX_PIPES) return ws.close(4429, 'busy');
    const id = crypto.randomBytes(8).toString('hex'), w = { joiner: ws, host: host.id, buf: [], size: 0, peer: null };
    waiting.set(id, w); pipeCount.set(host.id, (pipeCount.get(host.id) || 0) + 1);
    const timer = setTimeout(() => { if (!w.peer) ws.close(4408, 'timeout'); }, 10_000);
    ws.on('message', (d) => {
      if (w.peer) { if (w.peer.readyState === 1) w.peer.send(d, { binary: true }); return; }
      w.size += d.length; if (w.size > BUF_MAX) return ws.close(4413, 'too_large'); w.buf.push(d);
    });
    ws.on('close', () => { clearTimeout(timer); waiting.delete(id); pipeCount.set(host.id, Math.max(0, (pipeCount.get(host.id) || 1) - 1)); if (w.peer) try { w.peer.close(); } catch {} });
    ws.on('error', () => {});
    try { ctl.send(JSON.stringify({ t: 'open', id, from: me.id })); } catch { ws.close(4404, 'no_host'); }
    return;
  }
  if (kind === '/relay/accept') {
    const id = url.searchParams.get('id') || '', w = waiting.get(id);
    if (!w || w.host !== me.id || w.peer) return ws.close(4404, 'no_pending');
    waiting.delete(id); w.peer = ws;
    ws.on('message', (d) => { if (w.joiner.readyState === 1) w.joiner.send(d, { binary: true }); });
    ws.on('close', () => { try { w.joiner.close(); } catch {} });
    ws.on('error', () => {});
    for (const d of w.buf.splice(0)) ws.send(d, { binary: true });
    return;
  }
  ws.close(4400, 'bad_path');
}
if (WebSocketServer) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 1 << 20, perMessageDeflate: false });
  setInterval(() => { for (const ws of hostCtl.values()) { if (ws.alive === false) { try { ws.terminate(); } catch {} continue; } ws.alive = false; try { ws.ping(); } catch {} } }, 25_000).unref();
  server.on('upgrade', (req, socket, head) => {
    const ip = ((process.env.TRUST_PROXY || process.env.RENDER) && String(req.headers['x-forwarded-for'] || '').split(',')[0].trim()) || req.socket.remoteAddress || '';
    const n = (hits.get(ip) || 0) + 1; hits.set(ip, n);
    const deny = (c) => { try { socket.write(`HTTP/1.1 ${c}\r\nConnection: close\r\n\r\n`); } catch {} socket.destroy(); };
    let url; try { url = new URL(req.url, 'http://x'); } catch { return deny('400 Bad Request'); }
    if (!url.pathname.startsWith('/relay/') || n > 300) return deny(n > 300 ? '429 Too Many Requests' : '404 Not Found');
    const tok = (req.headers.authorization || '').replace(/^Bearer /, '');
    ready.then(() => {
      const me = tok && byToken(tok); if (!me) return deny('401 Unauthorized');
      wss.handleUpgrade(req, socket, head, (ws) => relayConn(ws, url, me));
    }).catch(() => deny('500 Server Error'));
  });
}
if (require.main === module) ready.then(() => server.listen(PORT, () => console.log(`Glory Social server: http://localhost:${PORT} (${remote ? 'Upstash' : 'file'})`)), () => process.exit(1));
module.exports = server;
module.exports.ready = ready;
module.exports.setVerifier = (f) => { verifyMc = f; };
if (process.env.GLORY_TEST) module.exports._db = () => db;   // chỉ dùng trong kiểm thử tự động
