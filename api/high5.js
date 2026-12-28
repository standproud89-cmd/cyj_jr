const crypto = require('crypto');
// High5 Draw(월간 High5 뽑기판) API — 구글시트 탭 (없으면 자동으로 만들어요) · 학생 명단은 Speaking Top 명단(SpkRoster)을 읽고, 없는 학생은 H5Stu에 직접 넣어요
//  H5Boards  : A키(월|반) B월 C반 D판(쿠폰 25개, 쉼표) E섞은ID F섞은분 G섞은시각
//  H5Coupons : A쿠폰ID B월 C반 D학생(한글) E학생(영어) F칸(0~24) G쿠폰 H뽑은ID I뽑은분 J뽑은시각 K사용시각 L사용ID M사용분 N메모 O지움(1)
//  H5Hw      : A키(월|반|학생) B월 C반 D학생 E숙제 못 한 Day(쉼표) F고친ID G고친분 H고친시각
//  H5Stu     : A반 B학생(한글) C영어 D추가ID E추가분 F추가시각 G지움(1)   — Speaking Top 명단이 없는 반에서 선생님이 직접 넣은 학생
//  H5Hide    : A반 B학생(한글) C누가ID D누가 E시각 F되살림(1)   — High5에서만 명단에서 뺀 학생 (Speaking Top 명단은 그대로)
//  H5Log     : A시각 B한일 C월 D반 E학생 F칸 G쿠폰 H쿠폰ID I누가ID J누가 K내용   — 모든 동작을 한 줄씩 쌓음 (지우지 않음)
const SHEET_ID = process.env.GOOGLE_SHEET_ID;
const BRD = 'H5Boards', CPN = 'H5Coupons', HW = 'H5Hw', LOG = 'H5Log', ROSTER = 'SpkRoster', STU = 'H5Stu', HIDE = 'H5Hide';
const HEAD = {
  [BRD]: ['키', '월', '반', '판', '섞은ID', '섞은분', '섞은시각'],
  [CPN]: ['쿠폰ID', '월', '반', '학생', '영어이름', '칸', '쿠폰', '뽑은ID', '뽑은분', '뽑은시각', '사용시각', '사용ID', '사용분', '메모', '지움'],
  [HW]: ['키', '월', '반', '학생', '못한Day', '고친ID', '고친분', '고친시각'],
  [LOG]: ['시각', '한일', '월', '반', '학생', '칸', '쿠폰', '쿠폰ID', '누가ID', '누가', '내용'],
  [STU]: ['반', '학생', '영어이름', '추가ID', '추가분', '추가시각', '지움'],
  [HIDE]: ['반', '학생', '누가ID', '누가', '시각', '되살림'],
};
const COLS = { [BRD]: 'G', [CPN]: 'O', [HW]: 'H', [LOG]: 'K', [STU]: 'G', [HIDE]: 'F' };
// 시간표(2026 Winter 20261123)의 High 5 담당 — M(T)·T(T) 반만
const H5_CLASSES = ['M(T)N1-A', 'M(T)N1-B', 'M(T)N3-A', 'M(T)N3-B', 'M(T)N4-A', 'M(T)G1-A',
  'T(T)N1-A', 'T(T)N1-B', 'T(T)N2-A', 'T(T)N2-B', 'T(T)N3-A', 'T(T)N3-B', 'T(T)N4-A', 'T(T)G1-A', 'T(T)G3-A'];
const MONTHS = ['2026-12', '2027-01', '2027-02'];   // 12월 Day 8 · 1월 Day 16 · 2월 Day 24
const KN = { wrong: '오답노트 PASS', st1: '스티커 1개', st3: '스티커 3개', snack: '간식' };
const DECK = [...Array(10).fill('wrong'), ...Array(5).fill('st3'), ...Array(10).fill('snack')];   // 2026-12-28: 스티커 1개 쿠폰 없앰 → 간식 7→10

function b64u(input) {
  return Buffer.from(input).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
let TOKEN = null, TOKEN_EXP = 0;   // 토큰은 50분 동안 다시 씀 (요청마다 새로 받지 않게)
async function getAccessToken() {
  if (TOKEN && Date.now() < TOKEN_EXP) return TOKEN;
  let creds;
  try { creds = JSON.parse(process.env.GOOGLE_SERVICE_ACCOUNT_JSON || '{}'); }
  catch (e) { throw new Error('GOOGLE_SERVICE_ACCOUNT_JSON 환경변수가 올바른 JSON 형식이 아니에요: ' + e.message); }
  const email = creds.client_email, privateKey = (creds.private_key || '').replace(/\\n/g, '\n');
  if (!email || !privateKey) throw new Error('GOOGLE_SERVICE_ACCOUNT_JSON 안에 client_email 또는 private_key가 없어요');
  const now = Math.floor(Date.now() / 1000);
  const unsigned = b64u(JSON.stringify({ alg: 'RS256', typ: 'JWT' })) + '.' + b64u(JSON.stringify({
    iss: email, scope: 'https://www.googleapis.com/auth/spreadsheets', aud: 'https://oauth2.googleapis.com/token', exp: now + 3600, iat: now }));
  const sign = crypto.createSign('RSA-SHA256'); sign.update(unsigned); sign.end();
  const jwt = unsigned + '.' + sign.sign(privateKey).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: jwt }) });
  const data = await res.json();
  if (!data.access_token) throw new Error('구글 토큰 발급 실패: ' + JSON.stringify(data));
  TOKEN = data.access_token; TOKEN_EXP = Date.now() + 50 * 60e3;
  return data.access_token;
}
const base = () => `https://sheets.googleapis.com/v4/spreadsheets/${SHEET_ID}`;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function call(url, token, opt = {}) {   // 구글 한도(분당 60회)에 걸리면 잠깐 쉬었다가 다시 (최대 4번)
  for (let k = 0; ; k++) {
    const res = await fetch(url, { ...opt, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' } });
    const data = await res.json().catch(() => ({ error: { code: res.status, message: 'bad json' } }));
    if (!data.error) return data;
    const code = data.error.code || res.status;
    if (k < 4 && (code === 429 || code >= 500)) { await wait(700 * 2 ** k + Math.random() * 400); continue; }
    throw Object.assign(new Error(JSON.stringify(data.error)), { code });
  }
}
let TABS_OK = false;
async function ensureTabs(token) {
  if (TABS_OK) return;
  const meta = await call(`${base()}?fields=sheets.properties.title`, token);
  const have = new Set((meta.sheets || []).map((x) => x.properties.title));
  for (const t of [BRD, CPN, HW, LOG, STU, HIDE]) {
    if (have.has(t)) continue;
    await call(`${base()}:batchUpdate`, token, { method: 'POST', body: JSON.stringify({ requests: [{ addSheet: { properties: { title: t } } }] }) });
    await call(`${base()}/values/${encodeURIComponent(`${t}!A1:${COLS[t]}1`)}?valueInputOption=RAW`, token, { method: 'PUT', body: JSON.stringify({ values: [HEAD[t]] }) });
  }
  TABS_OK = true;
}
async function read(token, tab) {
  try { const d = await call(`${base()}/values/${encodeURIComponent(`${tab}!A2:Z`)}`, token); return d.values || []; }
  catch (e) { if (tab === ROSTER || tab === HIDE) return []; throw e; }   // 스피킹탑 명단 탭이 아직 없으면 빈 명단
}
async function putRow(token, tab, idx, vals) {   // idx: 0부터 (2행부터 시작)
  await call(`${base()}/values/${encodeURIComponent(`${tab}!A${idx + 2}:${COLS[tab]}${idx + 2}`)}?valueInputOption=RAW`, token, { method: 'PUT', body: JSON.stringify({ values: [vals] }) });
}
async function append(token, tab, rows) {   // 2026-12-24: 구글 append로 한 번에 — 여러 반이 동시에 써도 서로 덮어쓰지 않음
  if (!rows.length) return;
  await call(`${base()}/values/${encodeURIComponent(`${tab}!A1:${COLS[tab]}`)}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`, token, { method: 'POST', body: JSON.stringify({ values: rows }) });
}
async function readMany(token, tabs) {   // 여러 탭을 읽기 1번으로 (화면 새로고침마다 6번 → 1번)
  const q = tabs.map((t) => 'ranges=' + encodeURIComponent(`${t}!A2:Z`)).join('&');
  try {
    const d = await call(`${base()}/values:batchGet?${q}`, token);
    return (d.valueRanges || []).map((v) => v.values || []);
  } catch (e) {   // 스피킹탑 명단 탭이 아직 없을 때 등 — 탭마다 따로
    return Promise.all(tabs.map((t) => read(token, t)));
  }
}
const CACHE = new Map();   // 같은 반을 여러 화면이 보고 있을 때 3초 동안은 같은 결과를 씀 (뽑기·저장하면 바로 지움)
const s = (v, n = 80) => String(v == null ? '' : v).slice(0, n);
const now = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 16).replace('T', ' ');
const clsNorm = (c) => String(c || '').toUpperCase().replace(/\s+/g, '').replace(/（/g, '(').replace(/）/g, ')');
const limitOf = (cls) => (cls.startsWith('M(') ? 2 : 1);   // 숙제 안 해 온 날: 월수금 2회 · 화목 1회까지는 뽑기 OK (오답노트 PASS 쿠폰과는 관계없음)
const toCpn = (r) => ({ id: r[0], month: r[1] || '', cls: r[2] || '', ko: r[3] || '', en: r[4] || '', idx: parseInt(r[5], 10), k: r[6] || '',
  byId: r[7] || '', by: r[8] || '', at: r[9] || '', used: r[10] || '', usedBy: r[12] || '', memo: r[13] || '' });
const missOf = (v) => String(v || '').split(',').map((x) => parseInt(x, 10)).filter((x) => x >= 1 && x <= 24);
function shuffled() {
  const d = DECK.slice();
  for (let i = d.length - 1; i > 0; i--) { const j = crypto.randomInt(i + 1); [d[i], d[j]] = [d[j], d[i]]; }
  return d;
}

module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.status(200).end();
  try {
    if (!SHEET_ID) throw new Error('GOOGLE_SHEET_ID 환경변수가 없어요');
    const token = await getAccessToken();
    await ensureTabs(token);

    if (req.method === 'GET') {
      const q = req.query || {};
      const month = s(q.month, 7), cls = clsNorm(q.cls);
      if (!MONTHS.includes(month) || !H5_CLASSES.includes(cls)) return res.status(400).json({ error: '월·반을 골라요' });
      const ck = month + '|' + cls, hit = CACHE.get(ck);
      if (hit && Date.now() - hit.t < 3000) return res.status(200).json(hit.j);
      const [br, cp, hw, ro, st, hd] = await readMany(token, [BRD, CPN, HW, ROSTER, STU, HIDE]);
      const b = br.find((r) => r[0] === month + '|' + cls);
      const seen = new Set(), roster = [];
      hd.forEach((r) => { if (r[0] && r[5] !== '1' && clsNorm(r[0]) === cls) seen.add(String(r[1] || '').trim()); });   // High5에서 뺀 학생은 안 보임
      ro.forEach((r) => {   // SpkRoster: D반명 E학생(한글) F학생(영어) — 같은 반·같은 이름은 한 번만
        if (!r[0] || clsNorm(r[3]) !== cls) return;
        const ko = s(r[4], 40).trim(); if (!ko || seen.has(ko)) return;
        seen.add(ko); roster.push({ ko, en: s(r[5], 40).trim() });
      });
      st.forEach((r) => {   // 선생님이 직접 넣은 학생 (H5Stu)
        if (!r[0] || r[6] === '1' || clsNorm(r[0]) !== cls) return;
        const ko = s(r[1], 40).trim(); if (!ko || seen.has(ko)) return;
        seen.add(ko); roster.push({ ko, en: s(r[2], 40).trim(), manual: true });
      });
      roster.sort((a, b2) => a.ko.localeCompare(b2.ko, 'ko'));
      const hwMap = {};
      hw.forEach((r) => { if (r[1] === month && r[2] === cls && r[3]) hwMap[r[3]] = missOf(r[4]); });
      const out = {
        board: b ? { deck: String(b[3] || '').split(','), by: b[5] || '', at: b[6] || '' } : null,
        coupons: cp.filter((r) => r[0] && r[14] !== '1' && r[2] === cls).map(toCpn),
        hw: hwMap, roster, limit: limitOf(cls),
      };
      CACHE.set(ck, { t: Date.now(), j: out });
      return res.status(200).json(out);
    }
    if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
    const b = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
    CACHE.clear();
    const me = s(b.me, 30), meName = s(b.meName, 30);
    if (!me) return res.status(401).json({ error: '로그인이 필요해요' });
    const log = (act, o, detail) => append(token, LOG, [[now(), act, o.month || '', o.cls || '', o.ko || '', o.idx >= 0 ? String(o.idx + 1) + '번' : '', KN[o.k] || '', o.id || '', me, meName, s(detail, 400)]]).catch(() => {});

    if (b.action === 'use') {   // 쿠폰 사용 (forHw: 그 달 숙제 못 한 날 대신 쓰는 PASS)
      const rows = await read(token, CPN);
      const idx = rows.findIndex((r) => r[0] === s(b.id, 40) && r[14] !== '1');
      if (idx < 0) return res.status(404).json({ error: '없는 쿠폰이에요' });
      const r = rows[idx].slice(); while (r.length < 15) r.push('');
      if (r[10]) return res.status(409).json({ error: '이미 사용한 쿠폰이에요', coupon: toCpn(r) });
      const forHw = s(b.forHw, 7);
      if (forHw && (r[6] !== 'wrong' || !MONTHS.includes(forHw))) return res.status(400).json({ error: '오답노트 PASS 쿠폰만 숙제 대신 쓸 수 있어요' });
      r[10] = now(); r[11] = me; r[12] = meName; r[13] = forHw ? 'HW:' + forHw : s(b.memo, 100);
      await putRow(token, CPN, idx, r);
      await log(forHw ? 'PASS 숙제 대신 사용' : '쿠폰 사용', toCpn(r), forHw ? `${forHw} 숙제 못 한 날 대신` : '');
      return res.status(200).json({ ok: true, coupon: toCpn(r) });
    }

    const month = s(b.month, 7), cls = clsNorm(b.cls);
    if (!MONTHS.includes(month) || !H5_CLASSES.includes(cls)) return res.status(400).json({ error: '월·반을 골라요' });

    if (b.action === 'hw') {   // 숙제 못 한 Day 저장 (학생 한 명)
      const ko = s(b.ko, 40).trim(); if (!ko) return res.status(400).json({ error: '학생이 필요해요' });
      const miss = [...new Set(missOf((Array.isArray(b.miss) ? b.miss : []).join(',')))].sort((x, y) => x - y).join(',');
      const rows = await read(token, HW), key = month + '|' + cls + '|' + ko, idx = rows.findIndex((r) => r[0] === key);
      const before = idx >= 0 ? String(rows[idx][4] || '') : '';
      const vals = [key, month, cls, ko, miss, me, meName, now()];
      if (idx >= 0) await putRow(token, HW, idx, vals); else await append(token, HW, [vals]);
      if (before !== miss) await log('숙제 확인', { month, cls, ko }, `못 한 Day: ${before || '없음'} → ${miss || '없음'}`);
      return res.status(200).json({ ok: true, miss: missOf(miss) });
    }

    async function unhide(c, ko) {   // High5에서 뺐던 학생을 다시 보이게
      const hd = await read(token, HIDE); let n = 0;
      for (let i = 0; i < hd.length; i++) {
        const r = hd[i]; if (!r[0] || r[5] === '1' || clsNorm(r[0]) !== c || String(r[1] || '').trim() !== ko) continue;
        const v = r.slice(); while (v.length < 6) v.push(''); v[5] = '1'; await putRow(token, HIDE, i, v); n++;
      }
      return n > 0;
    }
    async function takeOut(c, ko) {   // 반 명단에서 빼기: 직접 넣은 학생은 지움, Speaking Top 학생은 High5에서만 숨김
      const st = await read(token, STU), si = st.findIndex((r) => r[0] && r[6] !== '1' && clsNorm(r[0]) === c && String(r[1] || '').trim() === ko);
      if (si >= 0) { const r = st[si].slice(); while (r.length < 7) r.push(''); r[6] = '1'; await putRow(token, STU, si, r); }
      const spk = (await read(token, ROSTER)).some((r) => r[0] && clsNorm(r[3]) === c && String(r[4] || '').trim() === ko);
      if (spk) await append(token, HIDE, [[c, ko, me, meName, now(), '']]);
      return si >= 0 || spk;
    }
    async function putIn(c, ko, en) {   // 반 명단에 넣기 (이미 있으면 그대로)
      const spk = (await read(token, ROSTER)).some((r) => r[0] && clsNorm(r[3]) === c && String(r[4] || '').trim() === ko);
      if (spk) { await unhide(c, ko); return; }
      const st = await read(token, STU);
      if (st.some((r) => r[0] && r[6] !== '1' && clsNorm(r[0]) === c && String(r[1] || '').trim() === ko)) return;
      await append(token, STU, [[c, ko, en, me, meName, now(), '']]);
    }
    if (b.action === 'st_remove') {   // 학생 삭제 (High5 명단에서만 · 받은 쿠폰 기록은 그대로)
      const ko = s(b.ko, 20).trim();
      if (!ko) return res.status(400).json({ error: '학생을 골라요' });
      if (!(await takeOut(cls, ko))) return res.status(404).json({ error: '이 반 명단에 없는 학생이에요' });
      await log('학생 삭제', { month, cls, ko }, 'High5 명단에서만 뺌 · 받은 쿠폰 기록은 그대로 둠');
      return res.status(200).json({ ok: true });
    }
    if (b.action === 'st_move') {   // 학생 반 이동 (High5 명단에서만)
      const ko = s(b.ko, 20).trim(), en = s(b.en, 30).trim(), to = clsNorm(b.to);
      if (!ko) return res.status(400).json({ error: '학생을 골라요' });
      if (!H5_CLASSES.includes(to) || to === cls) return res.status(400).json({ error: '옮길 반을 골라요' });
      if (!(await takeOut(cls, ko))) return res.status(404).json({ error: '이 반 명단에 없는 학생이에요' });
      await putIn(to, ko, en);
      await log('학생 반 이동', { month, cls, ko }, `${cls} → ${to} · 받은 쿠폰 기록은 ${cls}에 그대로 둠`);
      return res.status(200).json({ ok: true });
    }
    if (b.action === 'st_add' || b.action === 'st_del') {   // 학생 직접 넣기·빼기 (Speaking Top 명단에 없는 반)
      const ko = s(b.ko, 20).trim().replace(/\s+/g, ' '), en = s(b.en, 30).trim().replace(/\s+/g, ' ');
      if (!ko) return res.status(400).json({ error: '학생 이름(한글)을 넣어 주세요' });
      const st = await read(token, STU), si = st.findIndex((r) => r[0] && r[6] !== '1' && clsNorm(r[0]) === cls && String(r[1] || '').trim() === ko);
      if (b.action === 'st_add') {
        const spk = (await read(token, ROSTER)).some((r) => r[0] && clsNorm(r[3]) === cls && String(r[4] || '').trim() === ko);
        if (spk && await unhide(cls, ko)) { await log('학생 다시 넣기', { month, cls, ko }, ''); return res.status(200).json({ ok: true }); }
        if (spk || si >= 0) return res.status(409).json({ error: `${ko} 학생은 이미 이 반 명단에 있어요` });
        await append(token, STU, [[cls, ko, en, me, meName, now(), '']]);
        await log('학생 추가', { month, cls, ko }, en ? `영어 이름: ${en}` : '');
        return res.status(200).json({ ok: true });
      }
      if (si < 0) return res.status(404).json({ error: '직접 넣은 학생만 뺄 수 있어요' });
      const r = st[si].slice(); while (r.length < 7) r.push(''); r[6] = '1';
      await putRow(token, STU, si, r);
      await log('학생 빼기', { month, cls, ko }, '받은 쿠폰 기록은 그대로 둠');
      return res.status(200).json({ ok: true });
    }

    const brows = await read(token, BRD), key = month + '|' + cls, bi = brows.findIndex((r) => r[0] === key);
    const cps = (await read(token, CPN)).filter((r) => r[0] && r[14] !== '1' && r[1] === month && r[2] === cls);

    if (b.action === 'shuffle') {   // 이 달 판 새로 섞기 — 아직 아무도 안 뽑았을 때만
      if (cps.length) return res.status(409).json({ error: '이번 달은 이미 뽑은 학생이 있어서 섞을 수 없어요' });
      const deck = shuffled(), vals = [key, month, cls, deck.join(','), me, meName, now()];
      if (bi >= 0) await putRow(token, BRD, bi, vals); else await append(token, BRD, [vals]);
      await log(bi >= 0 ? '판 다시 섞기' : '판 섞기', { month, cls }, deck.map((k, i) => `${i + 1}:${KN[k]}`).join(' · ') + (bi >= 0 ? ` | 이전 판: ${String(brows[bi][3] || '').split(',').map((k, i) => `${i + 1}:${KN[k] || k}`).join(' · ')}` : ''));
      return res.status(200).json({ ok: true, board: { deck, by: meName, at: vals[6] } });
    }
    if (b.action === 'draw') {   // 학생이 카드 한 장 뽑기
      if (bi < 0) return res.status(409).json({ error: '이번 달 판을 먼저 섞어 주세요' });
      const deck = String(brows[bi][3] || '').split(','), i = parseInt(b.idx, 10);
      const ko = s(b.ko, 40).trim(), en = s(b.en, 40).trim();
      if (!(i >= 0 && i < 25) || !deck[i]) return res.status(400).json({ error: '칸 번호가 이상해요' });
      if (!ko) return res.status(400).json({ error: '뽑을 학생을 먼저 골라요' });
      const no = async (msg, extra = {}) => { await log('뽑기 막힘', { month, cls, ko, idx: i }, msg); return res.status(409).json({ error: msg, ...extra }); };
      if (cps.some((r) => parseInt(r[5], 10) === i)) return no(`${i + 1}번은 이미 뽑은 칸이에요`, { taken: true });
      if (cps.some((r) => r[3] === ko)) return no(`${ko} 학생은 이번 달에 이미 뽑았어요`, { taken: true });
      const hrow = (await read(token, HW)).find((r) => r[0] === key + '|' + ko), miss = hrow ? missOf(hrow[4]).length : 0;
      if (miss > limitOf(cls)) return no(`${ko} 학생은 숙제 안 해 온 날이 ${miss}번이라 이번엔 못 뽑아요 (${limitOf(cls) === 2 ? '월수금 2회' : '화목 1회'}까지 OK)`);
      const id = 'H' + Date.now().toString(36) + crypto.randomBytes(3).toString('hex');
      const vals = [id, month, cls, ko, en, String(i), deck[i], me, meName, now(), '', '', '', '', ''];
      await append(token, CPN, [vals]);
      // 두 기기에서 같은 순간 같은 칸(또는 같은 학생)을 뽑았으면 시트에 먼저 들어간 것만 남기고 내 것은 지움
      const all = await read(token, CPN), live = all.map((r, k) => ({ r, k })).filter((x) => x.r[0] && x.r[14] !== '1' && x.r[1] === month && x.r[2] === cls);
      const mine = live.find((x) => x.r[0] === id);
      const first = live.find((x) => parseInt(x.r[5], 10) === i || x.r[3] === ko);
      if (mine && first && first.r[0] !== id) {
        const v = mine.r.slice(); while (v.length < 15) v.push(''); v[14] = '1';
        await putRow(token, CPN, mine.k, v);
        return no(parseInt(first.r[5], 10) === i ? `${i + 1}번은 방금 다른 기기에서 먼저 뽑았어요` : `${ko} 학생은 방금 다른 기기에서 먼저 뽑았어요`, { taken: true });
      }
      await log('뽑기', toCpn(vals), `Day ${{ '2026-12': 8, '2027-01': 16, '2027-02': 24 }[month]} 뽑기`);
      return res.status(200).json({ ok: true, coupon: toCpn(vals) });
    }
    return res.status(400).json({ error: 'unknown action' });
  } catch (e) {
    return res.status(500).json({ error: e.message || String(e) });
  }
};
