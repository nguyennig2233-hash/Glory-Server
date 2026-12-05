// Glory Rank: 7 bậc đăng ký (Coal → Netherite). MỌI con số giá / thời hạn / quyền nằm ở file này; sửa ở đây là đủ.
// Máy chủ là nơi duy nhất quyết định rank hiệu lực; launcher chỉ hiển thị và khóa giao diện theo kết quả server trả về.
'use strict';
const DAY = 86_400_000;

// vnd: giá bán (hiển thị). shard: giá khi mua bằng Glory Shard trong Shop (≈ vnd / 250). days: thời hạn một lần mua.
// cap.fp = số lớp Footprint tối đa; cap.friends = số bạn tối đa; cap.* còn lại là cờ quyền (true/false).
const RANKS = [
  { id: 'coal',      lv: 1, vnd: 19000,  days: 14, shard: 76,   color: '#6b7280', cap: { fp: 0,  friends: 0,   fpTpl: true } },
  { id: 'copper',    lv: 2, vnd: 49000,  days: 30, shard: 196,  color: '#d9824a', cap: { fp: 2,  friends: 30,  fpView: true, titleColor: true, quests: true } },
  { id: 'iron',      lv: 3, vnd: 119000, days: 30, shard: 476,  color: '#c9ced8', cap: { fp: 3,  friends: 50,  fpView: true, fpRot: true, titleGrad: true, menuBasic: true, pose: true, shopTrade: true, profile: true } },
  { id: 'silver',    lv: 4, vnd: 149000, days: 30, shard: 596,  color: '#e6edf7', cap: { fp: 4,  friends: 60,  fpView: true, fpRot: true, fpFade: true, fp3d: true, titleGrad: true, titleFont: true, menuBg: true, pose: true, shopTrade: true, profile: true, questBonus: 1.15 } },
  { id: 'gold',      lv: 5, vnd: 249000, days: 30, shard: 996,  color: '#ffd24a', cap: { fp: 5,  friends: 100, fpView: true, fpRot: true, fpFade: true, fp3d: true, fpGlow: true, fpAnim: true, titleGrad: true, titleFont: true, titleAnim: true, menuBg: true, menuGif: true, pose: true, shopTrade: true, profile: true, publish: true, character: true, questBonus: 1.3 } },
  { id: 'diamond',   lv: 6, vnd: 499000, days: 30, shard: 1996, color: '#5be3ff', cap: { fp: 5,  friends: 150, fpView: true, fpRot: true, fpFade: true, fp3d: true, fpGlow: true, fpAnim: true, fpCube: true, titleGrad: true, titleFont: true, titleAnim: true, titleNeon: true, titleImg: true, menuBg: true, menuGif: true, menuVideo: true, pose: true, shopTrade: true, profile: true, publish: true, character: true, questBonus: 1.5, marketBoost: 1 } },
  { id: 'netherite', lv: 7, vnd: 799000, days: 30, shard: 3196, color: '#b07cff', cap: { fp: 12, friends: 300, fpView: true, fpRot: true, fpFade: true, fp3d: true, fpGlow: true, fpAnim: true, fpCube: true, titleGrad: true, titleFont: true, titleAnim: true, titleNeon: true, titleImg: true, menuBg: true, menuGif: true, menuVideo: true, pose: true, shopTrade: true, profile: true, publish: true, character: true, questBonus: 1.5, marketBoost: 2, publishPriority: true, support: true } },
];
// Gói mua đứt: tối đa 1 năm. Coal tính theo 2 tuần (14/28/84/168/364 ngày), các rank còn lại theo tháng (30/90/180/365 ngày). KHÔNG bán vĩnh viễn trực tiếp:
// vĩnh viễn chỉ là gói NÂNG CẤP, dành cho người đang có đúng rank đó và đã mua gói 1 năm. Giá vĩnh viễn = vnd × LIFE_MULT = 24 tháng giá (tạm đặt, chỉnh ở đây).
const LIFE_MULT = 24, MAX_DAYS = 365, SHARD_VND = 250;
const periodsOf = (r) => (r.id === 'coal' ? [1, 2, 6, 12, 26] : [1, 3, 6, 12]).map((m) => { const d = r.id === 'coal' ? r.days * m : m === 12 ? 365 : 30 * m; return { m, d, vnd: r.vnd * m, shard: Math.round((r.vnd * m) / SHARD_VND), year: d >= 364 }; });
const lifeOf = (r) => ({ vnd: r.vnd * LIFE_MULT, shard: Math.round((r.vnd * LIFE_MULT) / SHARD_VND) });
const BY = new Map(RANKS.map((r) => [r.id, r]));
const FREE = { id: 'free', lv: 0, cap: { fp: 0, friends: 0 } };
const BETA = { ...BY.get('netherite'), id: 'netherite', beta: true };

// Trang nào cần rank tối thiểu bao nhiêu (launcher dùng để khóa trang; 'cosm' mở từ Coal ở chế độ xem trước, Publish cần Gold).
const PAGE_MIN = { play: 1, mods: 1, tex: 1, accounts: 1, skins: 1, capes: 1, cosm: 1, stats: 2, friends: 2, quest: 2, pose: 3, menu: 3, character: 5 };

const levelOf = (id) => (BY.get(id) || FREE).lv;
// Rank hiệu lực của người dùng. Tài khoản Premium cũ (không có rank) được xếp Gold để không mất quyền lợi đang có.
function rankOf(u, now, beta) {
  if (beta) return BETA;
  const p = u && u.plan; if (!p || (p.until && p.until <= (now || Date.now()))) return FREE;
  return BY.get(p.rank || 'gold') || BY.get('gold');
}
const can = (r, k) => !!(r && r.cap && r.cap[k]);

// Giới hạn dùng cho Footprint (server ép lại khi lưu / đăng).
function fpCaps(r) {
  const c = r.cap; return { layers: c.fp || 0, rot: !!c.fpRot, fade: !!c.fpFade, d3: !!c.fp3d, glow: !!c.fpGlow, anim: !!c.fpAnim, cube: !!c.fpCube, view: !!c.fpView };
}
function view() {
  return { ranks: RANKS.map((r) => ({ id: r.id, lv: r.lv, vnd: r.vnd, days: r.days, shard: r.shard, color: r.color, cap: r.cap, periods: periodsOf(r), life: lifeOf(r) })), pageMin: PAGE_MIN };
}
function brief(r, u, now) {
  const p = u && u.plan; const real = r.lv > 0 && !r.beta && p;
  return { id: r.id, lv: r.lv, beta: !!r.beta, until: real && p.until ? p.until : null, life: !!(real && !p.until), yr: real && p.yr ? p.yr : {}, cap: r.cap };
}
// Kiểm tra trước khi mua / dùng. life = gói nâng cấp vĩnh viễn; days = số ngày của gói thường.
function check(u, rankId, days, life, now) {
  const want = BY.get(rankId); if (!want) return { ok: false, error: 'no_item' };
  const cur = rankOf(u, now, false), p = u.plan;
  if (cur.lv > want.lv) return { ok: false, error: 'rank_lower' };
  const same = cur.id === want.id;
  if (life) { if (!same || !(p && p.yr && p.yr[want.id])) return { ok: false, error: 'life_need_year' }; if (!p.until) return { ok: false, error: 'rank_life' }; return { ok: true }; }
  if (same && !p.until) return { ok: false, error: 'rank_life' };            // đã vĩnh viễn thì không mua thêm
  const left = same && p.until ? Math.max(0, p.until - now) : 0;
  if (left + days * DAY > MAX_DAYS * DAY + DAY) return { ok: false, error: 'rank_max_year' };   // tổng thời hạn còn lại không quá 1 năm
  return { ok: true };
}
// Áp một key vào tài khoản. Cùng rank → cộng dồn; rank cao hơn → đổi rank (tính từ bây giờ); thấp hơn khi đang có rank cao → từ chối.
// Key có rank mà days=0 hoặc life=true là gói nâng cấp vĩnh viễn. Key cũ (không rank) giữ nguyên hành vi cũ (tính Gold).
function apply(u, rec, now) {
  const want = BY.get(rec.rank || 'gold'), legacy = !rec.rank, life = !legacy && (rec.life || rec.days === 0), days = rec.days != null ? rec.days : want.days;
  if (!legacy) { const c = check(u, want.id, days, life, now); if (!c.ok) return c; }
  const cur = rankOf(u, now, false); if (cur.lv > want.lv) return { ok: false, error: 'rank_lower' };
  const base = cur.id === want.id && u.plan && u.plan.until ? u.plan.until : now;
  const yr = { ...(u.plan && cur.id === want.id && u.plan.yr ? u.plan.yr : {}) }; if (!life && days >= 364) yr[want.id] = true;
  u.plan = { rank: want.id, until: life || !days ? null : base + days * DAY, since: u.plan && u.plan.since ? u.plan.since : now, yr };
  return { ok: true, rank: want.id };
}
module.exports = { periodsOf, lifeOf, check, MAX_DAYS, RANKS, BY, FREE, PAGE_MIN, levelOf, rankOf, can, fpCaps, view, brief, apply };
