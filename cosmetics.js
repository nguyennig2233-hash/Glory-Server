// Chợ cosmetic 3D: người chơi (đã đăng nhập Microsoft/Google) đăng mô hình, người khác mua bằng Glory Shard.
// Hai cách đăng: (1) MIỄN PHÍ: giá 0, ai cũng lấy được, không tốn phí; (2) THU PHÍ: trả phí đăng 10 Glory Shard, tự đặt giá bằng shard,
// mỗi lượt bán tác giả nhận 70%, 30% còn lại thuộc về hệ thống. Mô hình phải được nhân viên duyệt; bị từ chối / xóa khi còn chờ duyệt thì được hoàn phí đăng.
// Dữ liệu: db.cosm[id]; người dùng: u.kown (đã sở hữu), u.kequip { head, back, armR, armL, legR, legL } (đang đeo).
// Món đăng từ bản cũ (trả bằng Glory Coin, không có c.cur) tự động thành món MIỄN PHÍ.
'use strict';
const Eco = require('./economy.js');
const crypto = require('crypto'), Shards = require('./shards.js'), CM = require('./cosmodel.js');
const MIN_PRICE = 5, MAX_PRICE = 5000, CUT = 0.7, FEE = 10, MAX_UPLOADS = 12, MAX_PENDING = 3, GAP_MS = 30_000, PAGE = 24;
const NAME_RE = /^[\p{L}\p{N} _'’\-.!]{2,30}$/u;

// Hiệu ứng dấu chân (slot 'foot'): không có mô hình 3D, chỉ có ảnh dấu (PNG ≤ 32x32) + thông số `fp`. Dùng chung chợ / mua / duyệt / đeo với cosmetic 3D.
const FOOT = 'foot', ALL = [...CM.SLOTS, FOOT];
const BURSTS = ['none', 'spark', 'smoke', 'flame', 'heart', 'snow', 'bubble', 'note'], FADES = ['none', 'out', 'shrink'], WHENS = ['walk', 'sprint', 'all'], STAMP_MAX = 32;
const LAYER_MAX = 12, LAYER_IMG_MAX = 40000, MODEL_IMG_MAX = 137000, TOTAL_IMG_MAX = 260000, EM_TOTAL_MAX = 240, FACE_TOTAL_MAX = 800, MODEL_ELS = 100, MODEL_FACES = 600, PV_W = 1920, PV_H = 1080, PV_MAX = 280000, TH_W = 480, TH_H = 270, TH_MAX = 40000, FRAME_MAX = 16, KEY_MAX = 8, SEQ_MAX = 48, EASES = ['lin', 'in', 'out', 'io'], BLENDS = ['normal', 'add'], MODES = ['flat', 'billboard', 'spin', 'cross'];
// Khung khóa (keyframe) của một lớp: tối đa 8 khóa, thời gian 0..1 (tỉ lệ đời sống của dấu chân), mọi số bị kẹp trong giới hạn.
function cleanKeys(ks) {
  if (!Array.isArray(ks) || ks.length < 2) return undefined;
  const num = (v, lo, hi, d) => { v = Number(v); return Number.isFinite(v) ? Math.max(lo, Math.min(hi, Math.round(v * 100) / 100)) : d; };
  const hex = (v) => (typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v) ? v.toLowerCase() : '');
  const out = ks.slice(0, KEY_MAX).map((k) => ({ t: num(k && k.t, 0, 1, 0), size: num(k && k.size, 0.05, 3, 1), op: num(k && k.op, 0, 1, 1), rot: num(k && k.rot, -720, 720, 0),
    ox: num(k && k.ox, -1.5, 1.5, 0), oy: num(k && k.oy, -1.5, 1.5, 0), h: num(k && k.h, -0.5, 3, 0), col: hex(k && k.col), ease: EASES.includes(k && k.ease) ? k.ease : 'lin' }));
  out.sort((a, b) => a.t - b.t);
  return out;
}
// Thứ tự hiển thị khung hình (cho phép lặp để kéo dài một khung): chỉ số 0..frames-1, tối đa 48 phần tử.
function cleanSeq(sq, fr) {
  if (!Array.isArray(sq) || !sq.length) return undefined;
  const out = sq.slice(0, SEQ_MAX).map((v) => Math.max(0, Math.min(fr - 1, Math.round(Number(v)) || 0)));
  return out;
}
// Máy phát hạt kiểu Geometry Dash: hạt sinh ra theo thời gian, mỗi hạt có vận tốc, trọng lực, đổi cỡ / độ sáng / màu theo đời sống. Vị trí tính từ công thức nên không cần lưu trạng thái.
function cleanEm(e, hex) {
  e = e && typeof e === 'object' ? e : {};
  const num = (v, lo, hi, d) => { v = Number(v); return Number.isFinite(v) ? Math.max(lo, Math.min(hi, Math.round(v * 100) / 100)) : d; };
  return { rate: num(e.rate, 1, 40, 10), life: num(e.life, 0.2, 3, 1), speed: num(e.speed, 0, 4, 0.6), spread: num(e.spread, 0, 360, 360), dir: num(e.dir, -180, 180, 0), up: num(e.up, -2, 4, 0.8), grav: num(e.grav, -4, 4, 1.5),
    rad: num(e.rad, 0, 1, 0.2), s0: num(e.s0, 0.02, 1.5, 0.3), s1: num(e.s1, 0.02, 1.5, 0.05), o0: num(e.o0, 0, 1, 1), o1: num(e.o1, 0, 1, 0), c0: hex(e.c0), c1: hex(e.c1), spin: num(e.spin, -720, 720, 0), max: Math.round(num(e.max, 1, 24, 16)) };
}

// Hộp hạt kiểu Geometry Dash (em.v === 2). Mọi giới hạn khớp FpMath.Em2.fromJson trong mod.
function cleanEm2(e) {
  e = e && typeof e === 'object' ? e : {};
  const num = (k, d, lo, hi) => { const v = Number(e[k]); return Number.isFinite(v) ? Math.max(lo, Math.min(hi, Math.round(v * 1000) / 1000)) : d; };
  const bool = (k, d) => (typeof e[k] === 'boolean' ? e[k] : e[k] === 1 || e[k] === 0 ? !!e[k] : d);
  const arr = (k, d) => { const a = Array.isArray(e[k]) ? e[k] : []; return [0, 1, 2, 3].map((i) => { const v = Number(a[i]); return Number.isFinite(v) ? Math.max(0, Math.min(1, Math.round(v * 1000) / 1000)) : d[i]; }); };
  return { v: 2, max: Math.round(num('max', 30, 1, 80)), dur: num('dur', -1, -1, 30), life: num('life', 1, 0.1, 4), lifev: num('lifev', 0.3, 0, 2), rate: num('rate', 30, 1, 120),
    dir: num('dir', 0, -180, 180), dirv: num('dirv', 180, 0, 180), pitch: num('pitch', 45, -90, 90), pitchv: num('pitchv', 0, 0, 90), speed: num('speed', 0.6, 0, 6), speedv: num('speedv', 0, 0, 4),
    pvx: num('pvx', 0.2, 0, 2), pvy: num('pvy', 0, 0, 2), pvz: num('pvz', 0.2, 0, 2), shape: ['box', 'sphere', 'ring'].includes(e.shape) ? e.shape : 'box',
    gx: num('gx', 0, -8, 8), gy: num('gy', 1.5, -8, 8), gz: num('gz', 0, -8, 8), ar: num('ar', 0, -8, 8), arv: num('arv', 0, 0, 8), at: num('at', 0, -8, 8), atv: num('atv', 0, 0, 8),
    fpos: num('fpos', 0, 0, 5), fsiz: num('fsiz', 0, 0, 4), frot: num('frot', 0, 0, 4), rm: bool('rm', false), r0: num('r0', 0.3, 0, 3), r0v: num('r0v', 0, 0, 3), r1: num('r1', 0.3, 0, 3), r1v: num('r1v', 0, 0, 3), r1eq: bool('r1eq', false),
    rps: num('rps', 0.5, -4, 4), rpsv: num('rpsv', 0, 0, 4), s0: num('s0', 0.3, 0.02, 2), s0v: num('s0v', 0.05, 0, 2), s1: num('s1', 0.05, 0.02, 2), s1v: num('s1v', 0, 0, 2), s1eq: bool('s1eq', false),
    sp0: num('sp0', 0, -720, 720), sp0v: num('sp0v', 0, 0, 720), sp1: num('sp1', 0, -720, 720), sp1v: num('sp1v', 0, 0, 720), sp1eq: bool('sp1eq', false), rdir: bool('rdir', false),
    s: arr('s', [1, 1, 1, 1]), sv: arr('sv', [0, 0, 0, 0]), e: arr('e', [1, 1, 1, 0]), ev: arr('ev', [0, 0, 0, 0]), fi: num('fi', 0, 0, 4), fiv: num('fiv', 0, 0, 2), fo: num('fo', 0, 0, 4), fov: num('fov', 0, 0, 2), floor: bool('floor', true) };
}
// Ảnh xem trước: JPEG thật, đúng kích thước (đọc từ khung SOF), kích thước chuỗi base64 bị chặn.
function jpegDims(buf) {
  if (!buf || buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  let i = 2;
  while (i + 9 < buf.length) {
    if (buf[i] !== 0xff) { i++; continue; }
    const m = buf[i + 1];
    if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7) || m === 0xff) { i += m === 0xff ? 1 : 2; continue; }
    const len = buf.readUInt16BE(i + 2);
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { h: buf.readUInt16BE(i + 5), w: buf.readUInt16BE(i + 7) };
    i += 2 + len;
  }
  return null;
}
function cleanShot(s, W, H, maxChars) {
  if (typeof s !== 'string') return { error: 'cm_pv' };
  const m = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(s); if (!m) return { error: 'cm_pv' };
  if (s.length > maxChars) return { error: 'cm_pv_big' };
  const d = jpegDims(Buffer.from(m[1], 'base64')); if (!d) return { error: 'cm_pv' };
  if (d.w !== W || d.h !== H) return { error: 'cm_pv_dim' };
  return { img: s };
}
function cleanFp(x, caps) {
  x = x && typeof x === 'object' ? x : {};
  const num = (v, lo, hi, d) => { v = Number(v); return Number.isFinite(v) ? Math.max(lo, Math.min(hi, Math.round(v * 100) / 100)) : d; };
  const pick = (v, list, d) => (list.includes(v) ? v : d);
  const hex = (v) => (typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v) ? v.toLowerCase() : '');
  const out = { size: num(x.size, 0.5, 2, 1), gap: num(x.gap, 0.4, 1.6, 0.8), life: num(x.life, 1, 10, 4), op: num(x.op, 0.3, 1, 0.9), fade: pick(x.fade, FADES, 'out'),
    alt: x.alt !== false, tint: hex(x.tint), glow: Math.round(num(x.glow, 0, 3, 0)), burst: pick(x.burst, BURSTS, 'none'), when: pick(x.when, WHENS, 'walk') };
  // Lớp VFX xếp chồng (tối đa 5): mỗi lớp là một ảnh PNG nhỏ + thông số chuyển động; server chỉ nhận số trong giới hạn và PNG hợp lệ ≤ 32x32.
  if (Array.isArray(x.layers) && x.layers.length) {
    if (x.layers.length > LAYER_MAX) return { error: 'cm_fp_layers' };
    if (caps && x.layers.length > caps.layers) return { error: 'cm_rank_layers' };   // vượt số lớp của rank
    out.layers = []; let imgTotal = 0, emTotal = 0, faceTotal = 0;
    for (const l of x.layers) {
      if (!l || typeof l !== 'object') return { error: 'cm_fp_layers' };
      const type = l.type === 'emit' ? 'emit' : l.type === 'model' ? 'model' : 'sprite';
      const t = CM.cleanTex(l.img); if (t.error) return t;
      const fr = type === 'model' ? 1 : Math.round(num(l.frames, 1, FRAME_MAX, 1));   // ảnh dạng dải ngang: fr khung, mỗi khung <= 32x32
      if (type !== 'model' && (t.h > STAMP_MAX || t.w > STAMP_MAX * fr || t.w % fr)) return { error: 'cm_fp_dim' };
      if (t.tex.length > (type === 'model' ? MODEL_IMG_MAX : LAYER_IMG_MAX)) return { error: 'cm_tex_big' };
      if ((imgTotal += t.tex.length) > TOTAL_IMG_MAX) return { error: 'cm_tex_big' };
      const ly = { img: t.tex, name: typeof l.name === 'string' ? l.name.replace(/[^\p{L}\p{N} _'’\-.!]/gu, '').slice(0, 20) : '', tint: hex(l.tint), tint2: hex(l.tint2), size0: num(l.size0, 0.1, 3, 1), size1: num(l.size1, 0.1, 3, 1), ox: num(l.ox, -1, 1, 0), oy: num(l.oy, -1, 1, 0),
        rot: num(l.rot, -180, 180, 0), spin: num(l.spin, -720, 720, 0), op0: num(l.op0, 0, 1, 1), op1: num(l.op1, 0, 1, 0), blend: pick(l.blend, BLENDS, 'normal'),
        frames: fr, fps: num(l.fps, 1, 30, 8), loop: l.loop !== false, mode: pick(l.mode, MODES, 'flat'), h0: num(l.h0, -0.5, 3, 0), h1: num(l.h1, -0.5, 3, 0), type, keys: cleanKeys(l.keys), seq: cleanSeq(l.seq, fr),
        mirror: l.mirror !== false, pulse: num(l.pulse, 0, 0.5, 0), flick: num(l.flick, 0, 1, 0), delay: num(l.delay, 0, 3, 0),
        bx: num(l.bx, -3, 3, 0), by: num(l.by, -1, 4, 0), bz: num(l.bz, -3, 3, 0), rotY: num(l.rotY, -180, 180, 0), bsc: num(l.bsc, 0.2, 3, 1),
        px: l.px === true, cm: pick(l.cm, ['up', 'spin', 'rand'], 'rand'), cube: type === 'emit' ? pick(l.cube, ['solid', 'glow', 'slime'], '') : '', gl: num(l.gl, 0, 1, l.blend === 'add' ? 0.55 : 0), gs: num(l.gs, 1, 4, 1.7), gn: Math.round(num(l.gn, 1, 8, 4)) };
      if (caps) {   // quyền theo rank: server tự cắt, không tin client
        if (type === 'model' && !caps.d3) return { error: 'cm_rank_feature' };
        if (fr > 1 && !caps.anim) return { error: 'cm_rank_feature' };
        if (!caps.rot) { ly.rotY = 0; ly.by = 0; ly.rot = 0; ly.spin = 0; ly.h0 = 0; ly.h1 = 0; }
        if (!caps.fade) ly.tint2 = '';
        if (!caps.glow) ly.gl = 0;
        if (!caps.cube) ly.cube = '';
      }
      if (type === 'emit') {
        ly.em = l.em && l.em.v === 2 ? cleanEm2(l.em) : cleanEm(l.em, hex);
        if (ly.em.v === 2 && (emTotal += ly.em.max) > EM_TOTAL_MAX) return { error: 'cm_fp_many' };
      } else if (type === 'model') {
        const mm = CM.clean(l.model); if (mm.error) return mm;
        if (mm.model.els.length > MODEL_ELS) return { error: 'cm_many' };
        let fc = 0; for (const e of mm.model.els) fc += Object.keys(e.fc).length;
        if (fc > MODEL_FACES || (faceTotal += fc) > FACE_TOTAL_MAX) return { error: 'cm_many' };
        ly.model = mm.model;
      }
      out.layers.push(ly);
    }
  }
  return out;
}
// Danh sách / thẻ chợ chỉ cần thông số nhẹ: bỏ ảnh của từng lớp (ảnh chỉ trả về khi xem chi tiết một món).
const fpLite = (f) => (f && f.layers ? { ...f, layers: f.layers.map(({ img, ...r }) => r) } : f || null);
const live = (c) => c && c.status === 'live';
// ---- Thích / Lưu / Chia sẻ: lưu theo từng người dùng (u.klike, u.ksave, u.kshare = danh sách id) nên bản ghi của món không đổi mỗi lần bấm.
// Bộ đếm nằm trong bộ nhớ, dựng lại từ danh sách của người dùng khi máy chủ khởi động.
const CNT = new WeakMap(), KEY = { like: 'klike', save: 'ksave', share: 'kshare' }, CAP = { like: 1000, save: 200, share: 400 }, SHORT = { like: 'l', save: 's', share: 'h' };
function counts(db) {
  let c = CNT.get(db.users);
  if (!c) { c = {}; for (const u of Object.values(db.users || {})) for (const k of ['like', 'save', 'share']) for (const id of Array.isArray(u[KEY[k]]) ? u[KEY[k]] : []) { (c[id] ||= { l: 0, s: 0, h: 0 })[SHORT[k]]++; } CNT.set(db.users, c); }
  return c;
}
function social(db, c, me) {
  const n = db ? (counts(db)[c.id] || { l: 0, s: 0, h: 0 }) : { l: 0, s: 0, h: 0 }, has = (k) => !!me && Array.isArray(me[KEY[k]]) && me[KEY[k]].includes(c.id);
  return { likes: n.l, saves: n.s, shares: n.h, liked: has('like'), saved: has('save'), shared: has('share') };
}
// kind: like | save (bật / tắt theo `on`), share (mỗi người chỉ tính một lần)
function react(db, me, id, kind, on) {
  const c = db.cosm[id]; if (!live(c)) return { error: 'cm_gone' };
  if (!KEY[kind]) return { error: 'cm_kind' };
  const arr = (me[KEY[kind]] ||= []), has = arr.includes(id), n = (counts(db)[id] ||= { l: 0, s: 0, h: 0 }), sh = SHORT[kind];
  if (kind === 'share') { if (!has) { arr.push(id); n[sh]++; } }
  else if (on && !has) { if (arr.length >= CAP[kind]) { const old = arr.shift(), o = counts(db)[old]; if (o && o[sh] > 0) o[sh]--; } arr.push(id); n[sh]++; }
  else if (!on && has) { arr.splice(arr.indexOf(id), 1); if (n[sh] > 0) n[sh]--; }
  return { ok: true, id, ...social(db, c, me) };
}
function preview(db, me, id, staff) {
  const c = db.cosm[id]; if (!c || !c.pv) return null;
  if (!live(c) && !(me && (c.by === me.id || staff))) return null;
  return { id, pv: c.pv, th: c.th || null };
}

const owns = (u, id) => Array.isArray(u.kown) && u.kown.includes(id);
const priceOf = (c) => (c.cur === 'shard' ? Math.max(0, c.price | 0) : 0);
const meta = (c, me, th, db) => ({ ...social(db, c, me), ...(th && c.th ? { th: c.th } : {}), hasPv: !!c.pv, id: c.id, name: c.name, desc: c.desc || '', slot: c.slot, price: priceOf(c), free: priceOf(c) === 0, by: c.byName, byId: c.by, at: c.at, sales: c.sales || 0, status: c.status, why: c.why || '',
  owned: !!me && (owns(me, c.id) || c.by === me.id), mine: !!me && c.by === me.id, els: c.model.els.length, fp: fpLite(c.fp) });

function upload(db, me, body, now, rk) {   // rk = { caps, lv, publish } của người đăng
  const mine = Object.values(db.cosm).filter((c) => c.by === me.id && c.status !== 'removed');
  if (mine.length >= MAX_UPLOADS) return { error: 'cm_limit' };
  if (mine.filter((c) => c.status === 'pending').length >= MAX_PENDING) return { error: 'cm_pending' };
  if (now - (me.kLast || 0) < GAP_MS) return { error: 'cm_fast' };
  const name = String(body.name || '').trim().replace(/\s+/g, ' '); if (!NAME_RE.test(name)) return { error: 'cm_name' };
  const desc = String(body.desc || '').trim().replace(/\s+/g, ' ').slice(0, CM.LIM.desc);
  const slot = String(body.slot || ''); if (!ALL.includes(slot)) return { error: 'cm_slot' };
  const paid = body.paid === true;
  if (rk && !rk.free) {   // quyền theo rank: footprint cần ≥ Coal; món 3D khác và bán thu phí cần quyền Publish (Gold)
    if (slot === FOOT ? rk.lv < 1 : !rk.publish) return { error: 'cm_rank_need' };
    if (paid && !rk.publish) return { error: 'cm_rank_need' };
  }
  let price = 0;
  if (paid) { price = Math.floor(+body.price); if (!(price >= MIN_PRICE)) return { error: 'cm_price_min' }; if (price > MAX_PRICE) return { error: 'cm_price_max' }; }
  let m, t, fp = null;
  if (slot === FOOT) { t = CM.cleanTex(body.tex); if (t.error) return t; if (t.w > STAMP_MAX || t.h > STAMP_MAX) return { error: 'cm_fp_dim' }; fp = cleanFp(body.fp, rk && !rk.free ? rk.caps : null); if (fp.error) return fp; m = { model: { els: [] } }; }
  else { m = CM.clean(body.model); if (m.error) return m; t = CM.cleanTex(body.tex); if (t.error) return t; }
  let pv = null, th = null;
  if (slot === FOOT && (body.hd === true || body.pv)) {
    const a = cleanShot(body.pv, PV_W, PV_H, PV_MAX); if (a.error) return a; const b = cleanShot(body.th, TH_W, TH_H, TH_MAX); if (b.error) return b; pv = a.img; th = b.img;
  }
  const dup = Object.values(db.cosm).find((c) => c.by === me.id && c.status !== 'removed' && c.name.toLowerCase() === name.toLowerCase()); if (dup) return { error: 'cm_dupname' };
  if (paid && Shards.ledger(me).bal < FEE) return { error: 'cm_nofee' };
  const c = { id: crypto.randomBytes(5).toString('hex'), name, desc, slot, price, cur: 'shard', fee: paid ? FEE : 0, by: me.id, byName: me.name, at: now, status: 'pending', sales: 0, model: { ...m.model, w: t.w, h: t.h }, tex: t.tex, ...(fp ? { fp } : {}), ...(pv ? { pv, th } : {}) };
  if (paid) { Shards.add(me, -FEE, 'cfee', name, now); eco(db).fees += FEE; }
  db.cosm[c.id] = c; me.kLast = now; return { ok: true, item: meta(c, me, true, db), fee: c.fee };
}
// Hoàn phí đăng nếu món chưa từng được duyệt (bị từ chối, hoặc bị xóa khi còn chờ duyệt)
const eco = (db) => (db.econ ||= { fees: 0, cut: 0, sales: 0, n: 0 });
function refund(db, c, now) {
  if (!c.fee || c.refunded) return 0; const a = db.users[c.by]; if (!a) return 0;
  c.refunded = true; eco(db).fees -= c.fee; return Shards.add(a, c.fee, 'crefund', c.name, now);
}

function list(db, me, q) {
  let all = Object.values(db.cosm).filter(live);
  if (q.slot && ALL.includes(q.slot)) all = all.filter((c) => c.slot === q.slot); else all = all.filter((c) => c.slot !== FOOT);
  if (q.kind === 'free') all = all.filter((c) => priceOf(c) === 0); else if (q.kind === 'paid') all = all.filter((c) => priceOf(c) > 0);
  if (q.saved === '1' || q.saved === 1) { const sv = new Set(Array.isArray(me && me.ksave) ? me.ksave : []); all = all.filter((c) => sv.has(c.id)); }
  if (q.by) all = all.filter((c) => c.by === String(q.by));
  const s = String(q.q || '').trim().toLowerCase(); if (s) all = all.filter((c) => c.name.toLowerCase().includes(s) || c.byName.toLowerCase().includes(s));
  const cn = counts(db), lk = (c) => (cn[c.id] ? cn[c.id].l : 0);
  const sort = q.sort === 'likes' ? (a, b) => lk(b) - lk(a) || b.sales - a.sales || b.at - a.at : q.sort === 'top' ? (a, b) => b.sales - a.sales || b.at - a.at : q.sort === 'cheap' ? (a, b) => priceOf(a) - priceOf(b) || b.at - a.at : (a, b) => b.at - a.at;
  all.sort(sort); const off = Math.max(0, q.offset | 0);
  return { items: all.slice(off, off + PAGE).map((c) => meta(c, me, true, db)), more: all.length > off + PAGE, total: all.length };
}
function mine(db, me) {
  const all = Object.values(db.cosm), eq = me.kequip || {};
  const own = (c) => (owns(me, c.id) || c.by === me.id) && c.status !== 'removed' || owns(me, c.id), up = (c) => c.by === me.id && c.status !== 'removed';
  const d3 = all.filter((c) => c.slot !== FOOT), ft = all.filter((c) => c.slot === FOOT);
  return { owned: d3.filter(own).map((c) => meta(c, me, false, db)), uploads: d3.filter(up).map((c) => meta(c, me, false, db)), equip: Object.fromEntries(CM.SLOTS.map((k) => [k, eq[k] || null])),
    foot: { owned: ft.filter(own).map((c) => meta(c, me, true, db)), uploads: ft.filter(up).map((c) => meta(c, me, true, db)), equip: eq[FOOT] || null,
      saved: (Array.isArray(me.ksave) ? me.ksave : []).map((id) => db.cosm[id]).filter((c) => live(c) && c.slot === FOOT).map((c) => meta(c, me, true, db)) } };
}
// Mô hình đầy đủ (nặng): chỉ người tác giả / chủ sở hữu / nhân viên / bất kỳ ai khi đã lên chợ
function item(db, me, id, staff) {
  const c = db.cosm[id]; if (!c) return null;
  if (!live(c) && !(me && (c.by === me.id || owns(me, c.id) || staff))) return null;
  return { ...meta(c, me, false, db), model: c.model, tex: c.tex, fp: c.fp || null };
}
function buy(db, me, id, now) {
  const c = db.cosm[id]; if (!live(c)) return { error: 'cm_gone' };
  if (c.by === me.id || owns(me, id)) return { error: 'cm_owned' };
  const p = priceOf(c);
  if (p > 0 && Shards.ledger(me).bal < p) return { error: 'cm_poor' };
  let cut = 0;
  if (p > 0) { Shards.add(me, -p, 'cbuy', c.name, now); cut = Math.floor(p * CUT); const author = db.users[c.by]; if (author && cut > 0) Shards.add(author, cut, 'csale', c.name, now); }
  if (p > 0) { const e = eco(db); e.sales += p; e.cut += p - (db.users[c.by] ? cut : 0); e.n++; }
  (me.kown ||= []).push(id); c.sales = (c.sales || 0) + 1;
  const bonus = p === 0 ? Eco.creatorBonus(db, c, now) : 0; return { ok: true, cut, price: p, bonus };
}
function equip(db, me, slot, id) {
  if (!ALL.includes(slot)) return { error: 'cm_slot' };
  const eq = (me.kequip ||= {}); if (!id) { delete eq[slot]; return { ok: true }; }
  const c = db.cosm[id]; if (!c || c.slot !== slot || !(owns(me, id) || c.by === me.id) || c.status === 'removed' && !owns(me, id)) return { error: 'cm_notyours' };
  if (c.status === 'pending' && c.by !== me.id) return { error: 'cm_notyours' };
  eq[slot] = id; return { ok: true };
}
// Tác giả gỡ khỏi chợ (người đã mua vẫn dùng được) hoặc nhân viên gỡ vì vi phạm
function remove(db, me, id, isStaff, now) {
  const c = db.cosm[id]; if (!c) return { error: 'cm_gone' };
  if (c.by !== me.id && !isStaff) return { error: 'forbidden' };
  const back = c.status === 'pending' ? refund(db, c, now || Date.now()) : 0;
  if (!c.sales) { delete db.cosm[id]; for (const u of Object.values(db.users)) { if (u.kequip) for (const k of Object.keys(u.kequip)) if (u.kequip[k] === id) delete u.kequip[k]; } return { ok: true, gone: true, name: c.name, by: c.byName, refund: back }; }
  c.status = 'removed'; return { ok: true, name: c.name, by: c.byName, refund: back };
}
function review(db, id, ok, why, now) {
  const c = db.cosm[id]; if (!c || c.status !== 'pending') return { error: 'cm_gone' };
  c.status = ok ? 'live' : 'rejected'; c.why = ok ? '' : String(why || '').slice(0, 100); c.reviewedAt = Date.now();
  const back = ok ? 0 : refund(db, c, now || Date.now());
  return { ok: true, name: c.name, by: c.byName, refund: back };
}
const queue = (db) => Object.values(db.cosm).filter((c) => c.status === 'pending').sort((a, b) => a.at - b.at).slice(0, 50).map((c) => ({ ...meta(c, null, true, db), model: c.model, tex: c.tex }));
// Cosmetic người khác thấy (gắn vào thẻ bạn bè): chỉ id của món đang đeo và còn hợp lệ
function worn(db, u) {
  const eq = u.kequip; if (!eq) return null; const o = {};
  for (const s of ALL) { const c = eq[s] && db.cosm[eq[s]]; if (c && c.slot === s && (c.status === 'live' || owns(u, c.id) || c.by === u.id) && c.status !== 'rejected') o[s] = c.id; }
  return Object.keys(o).length ? o : null;
}
module.exports = { cleanFp, cleanEm2, jpegDims, react, preview, social, counts, MIN_PRICE, MAX_PRICE, CUT, FEE, upload, list, mine, item, buy, equip, remove, review, queue, worn, meta };
