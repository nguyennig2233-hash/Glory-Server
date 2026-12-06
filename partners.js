'use strict';
// Server cộng tác: chỉ Admin/Owner đăng; mọi người dùng launcher xem được.
const crypto = require('crypto');
const TYPES = ['pvp', 'smp', 'vanilla', 'other'];
const TAGS = ['vietnam', 'modded', 'pvp', 'smp', 'lifesteal', 'survival', 'skyblock', 'minigames', 'bedwars', 'prison', 'factions', 'creative', 'rpg', 'vanilla', 'economy', 'towny', 'pixelmon', 'practice', 'hardcore', 'anarchy', 'crossplay'];
const MAX_N = 24;
const IMG = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/;
const LOGO_MAX = 40_000, BANNER_MAX = 220_000;           // độ dài chuỗi data URL
const ADDR = /^[A-Za-z0-9.\-]{1,100}(:\d{1,5})?$/;
const URL_RE = /^https:\/\/[^\s<>"']{4,150}$/;
const VER = /^[0-9A-Za-z.+\- ]{1,14}$/;
const txt = (s, n) => String(s == null ? '' : s).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim().slice(0, n);

function clean(b) {
  b = b || {};
  const name = txt(b.name, 40), ip = txt(b.ip, 106);
  if (name.length < 2) return { error: 'ps_name' };
  if (!ADDR.test(ip)) return { error: 'ps_ip' };
  const type = TYPES.includes(b.type) ? b.type : 'other';
  const tags = [...new Set((Array.isArray(b.tags) ? b.tags : []).map((t) => String(t)).filter((t) => TAGS.includes(t)))].slice(0, 8);
  const crack = ['y', 'n'].includes(b.crack) ? b.crack : '?';
  const versions = [...new Set((Array.isArray(b.versions) ? b.versions : []).map((v) => txt(v, 14)).filter((v) => VER.test(v)))].slice(0, 12);
  const logo = b.logo ? String(b.logo) : '', banner = b.banner ? String(b.banner) : '';
  if (logo && (!IMG.test(logo) || logo.length > LOGO_MAX)) return { error: 'ps_logo' };
  if (banner && (!IMG.test(banner) || banner.length > BANNER_MAX)) return { error: 'ps_banner' };
  const web = b.web ? txt(b.web, 150) : '', discord = b.discord ? txt(b.discord, 150) : '';
  if ((web && !URL_RE.test(web)) || (discord && !URL_RE.test(discord))) return { error: 'ps_link' };
  const color = /^#[0-9a-fA-F]{6}$/.test(String(b.color || '')) ? String(b.color) : '';
  return { rec: { name, ip, type, tags, crack, versions, desc: txt(b.desc, 600), short: txt(b.short, 90), logo, banner, web, discord, color } };
}

function save(db, me, body, now) {
  db.partners ||= {};
  const c = clean(body); if (c.error) return c;
  let id = String((body && body.id) || '');
  const old = id && db.partners[id];
  if (id && !old) return { error: 'ps_gone' };
  if (!old && Object.keys(db.partners).length >= MAX_N) return { error: 'ps_full' };
  if (!old) { do id = crypto.randomBytes(4).toString('hex'); while (db.partners[id]); }
  db.partners[id] = { id, ...c.rec, order: old ? old.order : now, by: old ? old.by : me.name, created: old ? old.created : now, updated: now };
  return { ok: true, id };
}

function remove(db, id) {
  db.partners ||= {};
  id = String(id || ''); if (!db.partners[id]) return { error: 'ps_gone' };
  delete db.partners[id]; return { ok: true };
}

const list = (db) => Object.values(db.partners || {}).sort((a, b) => (a.order || 0) - (b.order || 0));

module.exports = { TAGS, TYPES, MAX_N, clean, save, remove, list };
