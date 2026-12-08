const crypto = require('crypto');
// Speaking Top(전화영어) API — 구글시트 탭 2개 (없으면 자동으로 만들어요)
//  SpkSlots   : A일정ID B선생님ID C선생님 D날짜 E시간 F반명 G학생(한글) H학생(영어) I전화번호 J특이사항 K상태(ok/req) L신청ID M신청자 N묶음ID O노트 P수정시각 Q레벨 R승인할선생님ID
//  SpkScripts : A키(레벨|월) B레벨 C월 D스크립트 E수정ID F수정시각
//  SpkRoster  : A명단ID B올린선생님ID C스피킹탑담당 D반명 E학생(한글) F학생(영어) G학생폰 H엄마폰 I아빠폰 J레벨 K올린시각
//  SpkBlocks  : A휴가ID B선생님ID C시작일 D끝일 E메모 F올린ID G올린시각
//  SpkDays    : A원어민ID B날짜 C담당(한국인ID · ALL · - =비움) D지정ID E지정시각 — 원어민 달력 날짜별 담당 (Tina·Ryan이 지정, 기본표보다 우선)
//  (SpkSlots S명단ID T엄마폰 U아빠폰 V통화번호(s/m/d) W문자받는분(m/d) · 상태 K = ok/req/done(완료)/miss(미완료))
const SHEET_ID = process.env.GOOGLE_SHEET_ID;
const SLOTS = 'SpkSlots', SCRIPTS = 'SpkScripts', ROSTER = 'SpkRoster', BLOCKS = 'SpkBlocks', DAYS = 'SpkDays', ALERTS = 'SpkAlerts';
//  SpkAlerts  : A알림ID B받는ID C보낸ID D보낸이름 E시각 F내용 G일정ID H확인(Y) — 다른 사람이 내 학생 일정을 옮기거나 지우면 담당 선생님께 알림
const DAY_ADMIN = ['cyjdj00', 'cyjdj02'];   // 원어민 달력 날짜 담당 지정: Tina · Ryan
const SCRIPT_EDITORS = ['cyjdj00', 'cyjdj02', 'cyjdj05'];          // Tina · Ryan · Hazel
const NATIVES = ['cyjdj09', 'cyjdj10', 'cyjdj11'];                 // Ella · Robin · Tiaan

function b64u(input) {
  return Buffer.from(input).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
let TOK = null, TOK_EXP = 0;   // 토큰은 50분 동안 다시 씀 (5초마다 새로고침해도 구글 호출을 줄이려고)
async function getAccessToken() {
  if (TOK && Date.now() < TOK_EXP) return TOK;
  const t = await newAccessToken(); TOK = t; TOK_EXP = Date.now() + 50 * 60e3; return t;
}
async function newAccessToken() {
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
  return data.access_token;
}
const base = () => `https://sheets.googleapis.com/v4/spreadsheets/${SHEET_ID}`;
async function call(url, token, opt = {}) {
  const res = await fetch(url, { ...opt, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' } });
  const data = await res.json();
  if (data.error) { const e = new Error(JSON.stringify(data.error)); e.gerr = data.error; throw e; }
  return data;
}
const HEAD = {
  [SLOTS]: ['일정ID', '선생님ID', '선생님', '날짜', '시간', '반명', '학생(한글)', '학생(영어)', '전화번호', '특이사항', '상태', '신청ID', '신청자', '묶음ID', '노트', '수정시각', '레벨', '승인할선생님ID', '명단ID', '엄마폰', '아빠폰', '통화번호', '문자받는분', '스크립트달'],
  [ROSTER]: ['명단ID', '올린선생님ID', '스피킹탑담당', '반명', '학생(한글)', '학생(영어)', '학생폰', '엄마폰', '아빠폰', '레벨', '올린시각'],
  [BLOCKS]: ['휴가ID', '선생님ID', '시작일', '끝일', '메모', '올린ID', '올린시각', '종류'],
  [DAYS]: ['원어민ID', '날짜', '담당', '지정ID', '지정시각'],
  [SCRIPTS]: ['키', '레벨', '월', '스크립트', '수정ID', '수정시각'],
  [ALERTS]: ['알림ID', '받는ID', '보낸ID', '보낸이름', '시각', '내용', '일정ID', '확인'],
};
const COLS = { [SLOTS]: 'X', [SCRIPTS]: 'F', [ROSTER]: 'K', [BLOCKS]: 'H', [DAYS]: 'E', [ALERTS]: 'H' };
let TABS_OK = false;   // 탭 확인은 서버가 켜질 때 한 번만
async function ensureTabs(token) {
  if (TABS_OK) return;
  const meta = await call(`${base()}?fields=sheets.properties.title`, token);
  const have = new Set((meta.sheets || []).map((x) => x.properties.title));
  for (const t of [SLOTS, SCRIPTS, ROSTER, BLOCKS, DAYS, ALERTS]) {
    if (have.has(t)) { if (t === BLOCKS) await call(`${base()}/values/${encodeURIComponent(`${t}!H1`)}?valueInputOption=RAW`, token, { method: 'PUT', body: JSON.stringify({ values: [['종류']] }) });   // 날짜 막기 '종류' 머리글 (기존 줄은 그대로)
      if (t === SLOTS) await call(`${base()}/values/${encodeURIComponent(`${t}!A1:X1`)}?valueInputOption=RAW`, token, { method: 'PUT', body: JSON.stringify({ values: [HEAD[t]] }) }); continue; }
    await call(`${base()}:batchUpdate`, token, { method: 'POST', body: JSON.stringify({ requests: [{ addSheet: { properties: { title: t } } }] }) });
    await call(`${base()}/values/${encodeURIComponent(`${t}!A1:${COLS[t]}1`)}?valueInputOption=RAW`, token, { method: 'PUT', body: JSON.stringify({ values: [HEAD[t]] }) });
  }
  TABS_OK = true;
}
// 화면 자동 새로고침(5초)용: 다섯 탭을 한 번에 읽고(batchGet), 4초 동안은 같은 결과를 다시 줌 · 저장하면 바로 비움
let GCACHE = null, GCACHE_AT = 0;
const fixShift = (rows) => rows.map((r) => { const k = r.findIndex((v) => /^S[a-z0-9]+-\d+$/.test(String(v || ''))); return k > 0 ? r.slice(k) : r; });
async function readAll(token) {
  const tabs = [SLOTS, SCRIPTS, ROSTER, BLOCKS, DAYS, ALERTS];
  const q = tabs.map((t) => 'ranges=' + encodeURIComponent(`${t}!A2:Z`)).join('&');
  const d = await call(`${base()}/values:batchGet?${q}`, token);
  const v = (d.valueRanges || []).map((x) => x.values || []);
  return [fixShift(v[0] || []), v[1] || [], v[2] || [], v[3] || [], v[4] || [], v[5] || []];
}
// ===== 담당 선생님 알림 =====
// 담당 = 그 학생을 명단에 올린 선생님(반 담당) → 없으면 신청해서 넣은 한국인 선생님 → 없으면 한국인 선생님 달력 주인
// 본인이 아닌 사람(다른 선생님 · 원어민 · Tina 원장님)이 옮기거나 지우거나 다른 학생으로 바꾸면 담당 선생님께 알림이 쌓여요
const isKor = (id) => !!id && /^cyjdj\d+$/.test(id) && !NATIVES.includes(id);
const WDK = ['일', '월', '화', '수', '목', '금', '토'];
const fd = (d) => { const x = new Date(d + 'T00:00:00Z'); return `${x.getUTCMonth() + 1}/${x.getUTCDate()} (${WDK[x.getUTCDay()]})`; };
const TNAME = { cyjdj00: 'Tina', cyjdj02: 'Ryan', cyjdj03: 'Chloe', cyjdj04: 'Lily', cyjdj05: 'Hazel', cyjdj06: 'Rachel', cyjdj07: 'Carla', cyjdj08: 'Justin', cyjdj09: 'Ella', cyjdj10: 'Robin', cyjdj11: 'Tiaan' };
async function notify(token, me, meName, items) {   // items: [{o: 일정, text: '…'}]
  try {
    if (!items.length) return;
    const ro = await read(token, ROSTER);
    const owner = (o) => { const r = o.ros && ro.find((x) => x[0] === o.ros); if (r && isKor(r[1])) return r[1]; if (isKor(o.rid)) return o.rid; if (isKor(o.tid)) return o.tid; return ''; };
    const t = now(), out = [];
    items.forEach(({ o, text }, k) => {
      const to = owner(o); if (!to || to === me) return;
      const who = `${o.en || o.ko}${o.en && o.ko ? ' ' + o.ko : ''} (${o.cls})`;
      out.push([`A${Date.now().toString(36)}-${k}`, to, me, meName || TNAME[me] || me, t, s(`${meName || TNAME[me] || me} ${me === 'cyjdj00' ? '원장님' : '선생님'}이 ${who} ${text} · ${TNAME[o.tid] || o.tname || o.tid} 달력`, 300), o.id, '']);
    });
    if (out.length) await append(token, ALERTS, out);
  } catch (e) { /* 알림 실패해도 일정 저장은 그대로 */ }
}
async function read(token, tab) {
  const d = await call(`${base()}/values/${encodeURIComponent(`${tab}!A2:Z`)}`, token);
  const rows = d.values || [];
  if (tab !== SLOTS) return rows;
  // 일정ID(S…-숫자)가 A열이 아닌 곳에 있으면(열이 밀려 저장된 줄) 제자리로 당겨 읽기
  return rows.map((r) => { const k = r.findIndex((v) => /^S[a-z0-9]+-\d+$/.test(String(v || ''))); return k > 0 ? r.slice(k) : r; });
}
async function putRow(token, tab, idx, vals) {   // idx: 0부터 (2행부터 시작)
  await call(`${base()}/values/${encodeURIComponent(`${tab}!A${idx + 2}:${COLS[tab]}${idx + 2}`)}?valueInputOption=RAW`, token, { method: 'PUT', body: JSON.stringify({ values: [vals] }) });
}
async function clearRow(token, tab, idx) {
  await call(`${base()}/values/${encodeURIComponent(`${tab}!A${idx + 2}:${COLS[tab]}${idx + 2}`)}:clear`, token, { method: 'POST', body: '{}' });
}
async function append(token, tab, rows) {   // 구글 append는 표를 잘못 짚으면 엉뚱한 열에 써요 → 마지막 줄 다음 칸을 직접 지정해서 씀
  if (!rows.length) return;
  const d = await call(`${base()}/values/${encodeURIComponent(`${tab}!A1:Z`)}`, token);
  const all = d.values || [];
  let last = all.length; while (last > 0 && !(all[last - 1] || []).some((v) => String(v || '').trim())) last--;
  const start = Math.max(last, 1) + 1;   // 1행은 머리글
  const end = start + rows.length - 1;
  await call(`${base()}/values/${encodeURIComponent(`${tab}!A${start}:${COLS[tab]}${end}`)}?valueInputOption=RAW`, token, { method: 'PUT', body: JSON.stringify({ values: rows }) });
}
const s = (v, n = 80) => String(v == null ? '' : v).slice(0, n);
const now = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 16).replace('T', ' ');
function normDate(v) {
  const t = String(v == null ? '' : v).trim();
  let m = t.match(/^(\d{4})\D+(\d{1,2})\D+(\d{1,2})/);
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  m = t.match(/^(\d{1,2})\D+(\d{1,2})\D+(\d{4})/);
  if (m) return `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`;
  if (/^\d{5}(\.\d+)?$/.test(t)) { const d = new Date(Date.UTC(1899, 11, 30) + Math.floor(+t) * 864e5); return d.toISOString().slice(0, 10); }
  return t;
}
function normTime(v) {
  const t = String(v == null ? '' : v).trim();
  const m = t.match(/(오전|오후|AM|PM)?\s*(\d{1,2}):(\d{2})/i);
  if (m) { let h = +m[2]; if (/오후|PM/i.test(m[1] || '') && h < 12) h += 12; return `${h}:${m[3]}`; }
  if (/^0?\.\d+$/.test(t)) { const mins = Math.round(+t * 1440); return `${Math.floor(mins / 60)}:${String(mins % 60).padStart(2, '0')}`; }
  return t;
}
const toSlot = (r) => ({ id: r[0], tid: r[1] || '', tname: r[2] || '', date: normDate(r[3]), time: normTime(r[4]), cls: r[5] || '', ko: r[6] || '', en: r[7] || '',
  phone: r[8] || '', memo: r[9] || '', st: r[10] || 'ok', rid: r[11] || '', rname: r[12] || '', series: r[13] || '', note: r[14] || '', at: r[15] || '', lv: r[16] || '', appr: r[17] || '', ros: r[18] || '', mph: r[19] || '', dph: r[20] || '', callTo: r[21] || '', msgTo: r[22] || '' , smon: /^\d{4}-\d{2}$/.test(r[23] || '') ? r[23] : '' });
const fromSlot = (o) => [o.id, o.tid, o.tname, o.date, o.time, o.cls, o.ko, o.en, o.phone, o.memo, o.st, o.rid, o.rname, o.series, o.note, now(), o.lv, o.appr || '', o.ros || '', o.mph || '', o.dph || '', o.callTo || '', o.msgTo || '', /^\d{4}-\d{2}$/.test(o.smon || '') ? o.smon : ''];
const toRos = (r) => ({ id: r[0], owner: r[1] || '', spk: r[2] || '', cls: r[3] || '', ko: r[4] || '', en: r[5] || '', sph: r[6] || '', mph: r[7] || '', dph: r[8] || '', lv: r[9] || '' });
// 같은 학생 판정 (화면 stuKey와 같은 규칙): 명단ID, 없으면 반+한글+영어 이름
const sKey = (o) => o.ros || [o.cls, o.ko, o.en].map((x) => String(x || '').trim().toUpperCase()).join('|');
// 같은 달력·같은 날짜·같은 시간·같은 학생이 두 줄 이상이면 → 첫 줄만 남기고 나머지 줄 번호 (동시에 두 번 넣어져 생긴 중복)
function dupRows(rows) {
  const seen = new Set(), dup = [];
  rows.forEach((r, i) => { if (!r[0]) return; const o = toSlot(r); const k = [o.tid, o.date, o.time, sKey(o)].join('#'); if (seen.has(k)) dup.push(i); else seen.add(k); });
  return dup;
}
// Tina가 '칸 막기'(X)로 막은 날짜 (SpkDays 탭, 원어민 달력)
async function dayOwnerOf(token, tid, date) {   // 원어민 달력 날짜 담당: 선생님ID · ALL · X(막음) · OFF · ''(지정 없음)
  const dy = await read(token, DAYS);
  const r = dy.find((x) => x[0] === tid && normDate(x[1]) === date);
  return r ? String(r[2] || '').trim() : '';
}
async function closedDays(token, tid) {
  const dy = await read(token, DAYS);
  return new Set(dy.filter((r) => r[0] === tid && String(r[2] || '').trim() === 'X').map((r) => normDate(r[1])));
}
const isDate = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d), isTime = (t) => /^\d{1,2}:\d{2}$/.test(t);
function clean(b) {
  return { tid: s(b.tid, 30), tname: s(b.tname, 30), date: s(b.date, 10), time: s(b.time, 5), cls: s(b.cls, 30), ko: s(b.ko, 30), en: s(b.en, 40),
    phone: s(b.phone, 30), memo: s(b.memo, 300), lv: s(b.lv, 4), ros: s(b.ros, 40), mph: s(b.mph, 30), dph: s(b.dph, 30), callTo: ['s', 'm', 'd'].includes(b.callTo) ? b.callTo : '', msgTo: ['m', 'd'].includes(b.msgTo) ? b.msgTo : '' , smon: /^\d{4}-\d{2}$/.test(String(b.smon || '')) ? String(b.smon) : '' };
}
// 권한: 본인 · (원어민 페이지는 한국인 선생님 모두) · 원장님 계정
function canEdit(me, role, tid) {
  if (!me) return false;
  if (me === tid || role === 'director') return true;
  return NATIVES.includes(tid) && !NATIVES.includes(me);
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
    if (req.method === 'GET' && req.query && req.query.diag) {   // 점검용: 시트가 어떻게 읽히는지 (전화번호 가림)
      const raw = await call(`${base()}/values/${encodeURIComponent(`${SLOTS}!A1:Z8`)}`, token);
      const sl = await read(token, SLOTS);
      return res.status(200).json({ rowsRead: sl.length, withId: sl.filter((r) => r[0]).length,
        raw: (raw.values || []).map((r) => r.map((v, i) => (i === 8 && /\d{3}/.test(v) ? '***' : v))),
        parsed: sl.filter((r) => r[0]).slice(0, 5).map(toSlot).map((x) => ({ id: x.id, tid: x.tid, date: x.date, time: x.time, st: x.st })) });
    }
    if (req.method === 'GET') {
      if (GCACHE && Date.now() - GCACHE_AT < 4000) return res.status(200).json(GCACHE);
      const [sl, sc, ro, bl, dy, al] = await readAll(token);
      // 중복 줄 정리: 같은 학생이 같은 달력·같은 날·같은 시간에 두 번 → 뒤의 줄을 시트에서 지우고 화면에도 안 보냄
      const dup = dupRows(sl);
      if (dup.length) { for (const i of dup.sort((a, z) => z - a)) { try { await clearRow(token, SLOTS, i); } catch (e) { /* 다음에 다시 */ } } dup.forEach((i) => { sl[i] = []; }); }
      GCACHE = {
        slots: sl.filter((r) => r[0]).map(toSlot),
        scripts: sc.filter((r) => r[0]).map((r) => ({ key: r[0], lv: r[1], month: r[2], text: r[3] || '', by: r[4] || '', at: r[5] || '' })),
        roster: ro.filter((r) => r[0]).map(toRos),
        blocks: bl.filter((r) => r[0]).map((r) => ({ id: r[0], tid: r[1] || '', from: normDate(r[2]), to: normDate(r[3]), memo: r[4] || '', by: r[5] || '', kind: r[7] || '휴가' })),
        days: dy.filter((r) => r[0] && r[1]).map((r) => ({ tid: r[0], date: normDate(r[1]), owner: r[2] || '-' })),
        alerts: al.filter((r) => r[0] && r[1] && r[7] !== 'Y').slice(-300).map((r) => ({ id: r[0], to: r[1], from: r[2] || '', fromName: r[3] || '', at: r[4] || '', text: r[5] || '', sid: r[6] || '' })),
      };
      GCACHE_AT = Date.now();
      return res.status(200).json(GCACHE);
    }
    if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
    GCACHE = null;   // 저장·수정이 들어오면 다음 새로고침은 시트에서 새로 읽음
    const b = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
    const me = s(b.me, 30), role = s(b.role, 20), meName = s(b.meName, 30);
    const rows = await read(token, SLOTS);
    const taken = (tid, date, time, skipId) => rows.some((r) => r[0] && r[0] !== skipId && r[1] === tid && normDate(r[3]) === date && normTime(r[4]) === normTime(time));

    let replaced = 0;
    if (b.action === 'replace') {   // 학생이 있는 칸에 다른 학생 넣기 — 원래 학생은 이 날부터 같은 묶음 모두 빼고(목록으로 돌아감) 새 학생을 넣음
      const oi = rows.findIndex((r) => r[0] === s(b.oldId, 40));
      if (oi < 0) return res.status(404).json({ error: '원래 있던 학생 일정을 못 찾았어요 (다른 선생님이 지웠을 수 있어요)' });
      const old = toSlot(rows[oi]);
      if (!['ok', 'req'].includes(old.st)) return res.status(409).json({ error: '통화가 끝난 칸(완료·미완료)은 바꿀 수 없어요' });
      if (!((old.rid || old.tid) === me || role === 'director')) return res.status(403).json({ error: '다른 선생님이 넣은 학생이라 바꿀 수 없어요' });
      const first = clean((Array.isArray(b.items) && b.items[0]) || {});
      if (first.tid !== old.tid || first.date !== old.date || normTime(first.time) !== old.time) return res.status(400).json({ error: '바꿀 칸이 맞지 않아요' });
      const targets = old.series ? rows.map((r, i) => [r, i]).filter(([r]) => r[0] && r[13] === old.series && normDate(r[3]) >= old.date && ['ok', 'req'].includes(r[10] || 'ok')).map(([, i]) => i) : [oi];
      const gone = targets.map((i) => toSlot(rows[i]));
      for (const i of targets.sort((a, z) => z - a)) { await clearRow(token, SLOTS, i); rows[i] = []; }
      replaced = targets.length;
      await notify(token, me, meName, gone.length ? [{ o: gone[0], text: `${gone.map((x) => fd(x.date) + ' ' + x.time).join(', ')} 일정을 다른 학생으로 바꿔서 빠졌어요` }] : []);
      b.action = 'add';
    }
    if (b.action === 'add') {   // 여러 달 한꺼번에 (같은 묶음ID) — 본인/권한 있는 페이지는 바로, 아니면 '신청'
      const raw = (Array.isArray(b.items) ? b.items : []).slice(0, 6), list = raw.map(clean);
      if (!list.length) return res.status(400).json({ error: '넣을 일정이 없어요' });
      const tid = list[0].tid, appr = s(b.appr, 30);
      // 원어민 달력에서 다른 한국인 선생님 날이면 → 그 선생님께 신청 (원장님은 바로)
      const dirOf = (a) => canEdit(me, role, tid) && !(a && a !== me && role !== 'director');
      const apprI = (i) => (raw[i] && typeof raw[i].appr === 'string') ? s(raw[i].appr, 30) : appr;   // 원어민 달력: 달마다 그 날 담당 선생님이 다를 수 있음
      const direct = dirOf(appr);
      if (NATIVES.includes(me) && list.some((o, i) => !dirOf(apprI(i)))) return res.status(403).json({ error: '다른 선생님 일정은 신청할 수 없어요' });
      const series = 'S' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
      const bl = (await read(token, BLOCKS)).filter((r) => r[0] && r[1] === tid);
      const onVac = (d) => bl.some((r) => normDate(r[2]) <= d && d <= normDate(r[3]));
      const shut = await closedDays(token, tid);   // Tina가 막은 날 (원어민 달력)
      const out = [], skipped = [];
      const sameDay = (rs, o) => rs.some((r) => r[0] && r[1] === o.tid && normDate(r[3]) === o.date && sKey(toSlot(r)) === sKey(o));   // 같은 학생이 같은 달력 같은 날에 이미 있음
      list.forEach((o, i) => {
        if (!isDate(o.date) || !isTime(o.time) || o.tid !== tid) return;
        if (onVac(o.date)) { skipped.push(o.date + ' ' + o.time + ' (휴가)'); return; }
        if (shut.has(o.date)) { skipped.push(o.date + ' ' + o.time + ' (막힌 날)'); return; }
        if (taken(o.tid, o.date, o.time) || out.some((x) => x[3] === o.date && x[4] === o.time)) { skipped.push(o.date + ' ' + o.time); return; }
        if (sameDay(rows, o) || out.some((x) => x[3] === o.date)) { skipped.push(o.date + ' ' + o.time + ' (이 학생은 이 날 이미 있음)'); return; }
        const ai = apprI(i), di = dirOf(ai);
        out.push(fromSlot({ ...o, id: series + '-' + i, st: di ? 'ok' : 'req', rid: me, rname: meName,   /* 넣은(신청한) 선생님 — 원어민 SPK TOP 안내 문자 보내는 분 */ series, note: '', appr: di ? '' : (ai || '') }));
      });
      // 쓰기 직전에 시트를 한 번 더 읽어서, 그 사이(동시에 두 번 누름 등) 들어간 줄과 겹치면 뺌
      if (out.length) {
        const fresh = await read(token, SLOTS);
        for (let k = out.length - 1; k >= 0; k--) {
          const o = toSlot(out[k]);
          if (fresh.some((r) => r[0] && r[1] === o.tid && normDate(r[3]) === o.date && (normTime(r[4]) === o.time || sKey(toSlot(r)) === sKey(o)))) { skipped.push(o.date + ' ' + o.time); out.splice(k, 1); }
        }
      }
      await append(token, SLOTS, out);
      // 쓴 뒤 확인: 동시에 들어온 다른 요청과 같은 칸(같은 날·같은 시간) 또는 같은 학생 같은 날이 겹치면, 시트에서 뒤에 있는 쪽(나중에 쓴 쪽)이 빠짐
      if (out.length) {
        const after = await read(token, SLOTS), mine = new Set(out.map((r) => r[0]));
        const lost = [];
        for (let k = out.length - 1; k >= 0; k--) {
          const id = out[k][0], at = after.findIndex((r) => r[0] === id), o = toSlot(out[k]);
          if (at < 0) { lost.push(k); continue; }   // 다른 요청이 같은 줄에 덮어씀
          const clash = after.some((r, i) => i < at && r[0] && !mine.has(r[0]) && r[1] === o.tid && normDate(r[3]) === o.date && (normTime(r[4]) === o.time || sKey(toSlot(r)) === sKey(o)));
          if (clash) { await clearRow(token, SLOTS, at); lost.push(k); }
        }
        lost.forEach((k) => { const o = toSlot(out[k]); skipped.push(o.date + ' ' + o.time); out.splice(k, 1); });
      }
      const pendN = out.filter((r) => r[10] === 'req').length;
      return res.status(200).json({ ok: true, added: out.length, replaced, skipped, pending: pendN > 0, pendN, slots: out.map(toSlot) });
    }
    if (b.action === 'alert_read') {   // 알림 확인 — 받는 사람 본인만
      const ids = new Set((Array.isArray(b.ids) ? b.ids : []).map((x) => s(x, 40)));
      const al = await read(token, ALERTS);
      const data = al.map((r, i) => [r, i]).filter(([r]) => r[0] && ids.has(r[0]) && r[1] === me && r[7] !== 'Y').map(([, i]) => ({ range: `${ALERTS}!H${i + 2}`, values: [['Y']] }));
      if (data.length) await call(`${base()}/values:batchUpdate`, token, { method: 'POST', body: JSON.stringify({ valueInputOption: 'RAW', data }) });
      return res.status(200).json({ ok: true, read: data.length });
    }
    const idx = rows.findIndex((r) => r[0] === s(b.id, 40));
    if (['update', 'delete', 'decide', 'note'].includes(b.action) && idx < 0) return res.status(404).json({ error: '없는 일정이에요 (다른 선생님이 지웠을 수 있어요)' });
    const cur = idx >= 0 ? toSlot(rows[idx]) : null;

    if (b.action === 'update') {   // 내용 고치기 · 끌어서 시간 옮기기
      const owner = canEdit(me, role, cur.tid), asker = !owner && cur.rid === me && !NATIVES.includes(me);   // 신청해서 넣은 선생님 (승인 뒤에도 본인 학생은 고칠 수 있음)
      if (!owner && !asker) return res.status(403).json({ error: '이 선생님 일정은 고칠 수 없어요' });
      if (asker && cur.st === 'done') return res.status(400).json({ error: '완료한 통화는 고칠 수 없어요' });
      const o = { ...cur, ...Object.fromEntries(Object.entries(clean({ ...cur, ...b.fields })).filter(([k]) => k !== 'tid' && k !== 'tname')) };
      if (cur.st === 'miss' && (o.date !== cur.date || o.time !== cur.time)) o.st = 'ok';   // 미완료 학생을 다른 시간으로 옮기면 다시 예정으로
      if (!isDate(o.date) || !isTime(o.time)) return res.status(400).json({ error: '날짜·시간이 올바르지 않아요' });
      if (taken(cur.tid, o.date, o.time, cur.id)) return res.status(409).json({ error: '그 시간에는 이미 다른 학생이 있어요' });
      if (o.date !== cur.date && (await closedDays(token, cur.tid)).has(o.date)) return res.status(409).json({ error: '그 날은 막힌 날이라 옮길 수 없어요' });
      if (o.date !== cur.date) {   // 날짜 막기(휴가·WOW·멘토링)로 막은 날로는 못 옮김 (막힌 날에 있던 학생을 빼내는 건 가능)
        const bl = (await read(token, BLOCKS)).filter((r) => r[0] && r[1] === cur.tid);
        if (bl.some((r) => normDate(r[2]) <= o.date && o.date <= normDate(r[3]))) return res.status(409).json({ error: '그 날은 날짜 막기로 막힌 날이라 옮길 수 없어요' });
        if (NATIVES.includes(cur.tid) && (await dayOwnerOf(token, cur.tid, o.date)) === 'OFF') return res.status(409).json({ error: '그 날은 쉬는 날이라 옮길 수 없어요' });
      }
      if (o.date !== cur.date && rows.some((r) => r[0] && r[0] !== cur.id && r[1] === cur.tid && normDate(r[3]) === o.date && sKey(toSlot(r)) === sKey(o))) return res.status(409).json({ error: '이 학생은 그 날 이미 일정이 있어요' });
      const moved = o.date !== cur.date || o.time !== cur.time;
      // 신청한 선생님이 옮길 때 승인 다시 정하기 (승인 전 '신청 중'이어도 옮길 수 있음)
      //  · 원어민 달력: 옮긴 날이 다른 한국인 선생님 날이면 그 선생님 승인 / 내 날 · Open to all · 지정 없음이면 바로 확정
      //  · 한국인 선생님 달력: 그 선생님 승인
      let needAppr = false;
      if (moved && cur.rid === me && role !== 'director' && cur.tid !== me) {
        let ap = '';
        if (NATIVES.includes(cur.tid)) { const ow = await dayOwnerOf(token, cur.tid, o.date); if (isKor(ow) && ow !== me) ap = ow; }
        else ap = cur.tid;
        if (ap) { needAppr = true; o.st = 'req'; o.appr = ap; }
        else if (cur.st === 'req') { o.st = 'ok'; o.appr = ''; }
      }
      await putRow(token, SLOTS, idx, fromSlot(o));
      if (moved) await notify(token, me, meName, [{ o, text: `${fd(cur.date)} ${cur.time} → ${fd(o.date)} ${o.time}(으)로 옮겼어요` }]);
      if (needAppr) return res.status(200).json({ ok: true, pending: true });
      return res.status(200).json({ ok: true });
    }
    if (b.action === 'delete') {   // scope: one(이 날만) / after(이 날부터 같은 묶음 모두)
      const own = canEdit(me, role, cur.tid) || (cur.rid === me && cur.st !== 'done');   // 신청한 선생님은 승인 뒤에도 지울 수 있음
      if (!own) return res.status(403).json({ error: '이 일정은 지울 수 없어요' });
      const targets = b.scope === 'after' && cur.series ? rows.map((r, i) => [r, i]).filter(([r]) => r[0] && r[13] === cur.series && normDate(r[3]) >= cur.date).map(([, i]) => i) : [idx];
      const gone = targets.map((i) => toSlot(rows[i]));
      for (const i of targets.sort((a, z) => z - a)) await clearRow(token, SLOTS, i);
      await notify(token, me, meName, gone.length ? [{ o: gone[0], text: `${gone.map((x) => fd(x.date) + ' ' + x.time).join(', ')} 일정을 지웠어요` }] : []);
      return res.status(200).json({ ok: true, removed: targets.length });
    }
    if (b.action === 'decide') {   // 신청 승인/거절 — 페이지 주인(또는 원장님)만, 같은 묶음 전체에 적용
      const approver = cur.appr || cur.tid;
      if (!(me === approver || role === 'director')) return res.status(403).json({ error: '담당 선생님만 승인할 수 있어요' });
      const group = rows.map((r, i) => [r, i]).filter(([r]) => r[0] && r[13] === cur.series && (r[10] || '') === 'req');
      for (const [r, i] of group) {
        if (b.approve) { const o = toSlot(r); o.st = 'ok'; o.appr = ''; await putRow(token, SLOTS, i, fromSlot(o)); }
        else await clearRow(token, SLOTS, i);
      }
      return res.status(200).json({ ok: true, count: group.length });
    }
    if (b.action === 'note') {   // 학생 노트 — 그 일정을 볼 수 있는 한국인/본인 선생님
      if (!(canEdit(me, role, cur.tid) || cur.rid === me)) return res.status(403).json({ error: '이 노트는 고칠 수 없어요' });
      const o = { ...cur, note: s(b.note, 20000) };
      await putRow(token, SLOTS, idx, fromSlot(o));
      return res.status(200).json({ ok: true });
    }
    if (b.action === 'msgpref') {   // 안내 문자: 통화할 번호 · 받는 분 (그 학생 일정들에 같이 저장)
      const ids = new Set((Array.isArray(b.ids) ? b.ids : []).slice(0, 20).map((x) => s(x, 40)));
      const callTo = ['s', 'm', 'd'].includes(b.callTo) ? b.callTo : '', msgTo = ['m', 'd'].includes(b.msgTo) ? b.msgTo : '';
      let n = 0;
      for (let i = 0; i < rows.length; i++) {
        if (!rows[i][0] || !ids.has(rows[i][0])) continue;
        const o = toSlot(rows[i]); if (!canEdit(me, role, o.tid) && o.rid !== me) continue;   // 내가 신청한 학생도 저장
        await putRow(token, SLOTS, i, fromSlot({ ...o, callTo, msgTo })); n++;
      }
      return res.status(200).json({ ok: true, saved: n });
    }
    if (b.action === 'status') {   // 완료(done) · 미완료(miss) · 되돌리기(ok)
      if (idx < 0) return res.status(404).json({ error: '없는 일정이에요' });
      if (!canEdit(me, role, cur.tid) && cur.rid !== me) return res.status(403).json({ error: '이 선생님 일정은 고칠 수 없어요' });
      if (cur.st === 'req') return res.status(400).json({ error: '아직 승인 전인 신청이에요' });
      if (!['ok', 'done', 'miss'].includes(b.st)) return res.status(400).json({ error: '상태가 올바르지 않아요' });
      await putRow(token, SLOTS, idx, fromSlot({ ...cur, st: b.st }));
      return res.status(200).json({ ok: true });
    }
    if (b.action === 'roster_add') {   // 학생 명단 올리기 — 올린 선생님 본인 목록. 같은 학생(이름)이 있으면 바뀐 칸(반·담당·전화번호)만 고쳐 저장
      if (!me) return res.status(403).json({ error: '로그인이 필요해요' });
      const ro = await read(token, ROSTER);
      const nk = (ko, en) => String(ko || '').replace(/\s+/g, '').toLowerCase() + '|' + String(en || '').replace(/\s+/g, ' ').trim().toLowerCase();
      const mine = ro.map((r, i) => [r, i]).filter(([r]) => r[0] && r[1] === me);
      const list = (Array.isArray(b.items) ? b.items : []).slice(0, 400);
      const stamp = 'R' + Date.now().toString(36), out = [], upd = [], seen = new Set(); let dup = 0;
      list.forEach((o, i) => {
        const v = [stamp + '-' + i, me, s(o.spk, 30), s(o.cls, 30), s(o.ko, 30), s(o.en, 40), s(o.sph, 30), s(o.mph, 30), s(o.dph, 30), s(o.lv, 4), now()];
        if (!v[4] && !v[5]) return;
        const k = nk(v[4], v[5]); if (seen.has(k)) { dup++; return; } seen.add(k);
        const cand = mine.filter(([r]) => nk(r[4], r[5]) === k), hit = cand.find(([r]) => (r[3] || '') === v[3]) || cand[0];
        if (!hit) { out.push(v); return; }
        const [r, idx] = hit, nv = [r[0], me, v[2], v[3], v[4], v[5], v[6], v[7], v[8], v[9] || r[9] || '', now()];
        if ([2, 3, 6, 7, 8, 9].some((c) => String(r[c] || '') !== String(nv[c] || ''))) upd.push({ idx, vals: nv, id: r[0] }); else dup++;
      });
      // 고친 학생: 명단 줄 + 이미 달력에 넣은 일정(완료 전)의 반·전화번호도 같이 고침 — 한 번에 묶어서 씀
      const data = upd.map((u) => ({ range: `${ROSTER}!A${u.idx + 2}:${COLS[ROSTER]}${u.idx + 2}`, values: [u.vals] }));
      let slotFix = 0;
      if (upd.length) {
        const byId = {}; upd.forEach((u) => { byId[u.id] = u.vals; });
        const sl = await read(token, SLOTS);
        sl.forEach((row, i) => { if (!row[0]) return; const o = toSlot(row), nv = byId[o.ros]; if (!nv || o.st === 'done') return;
          const n = { ...o, cls: nv[3], ko: nv[4], en: nv[5], phone: nv[6], mph: nv[7], dph: nv[8], lv: nv[9] || o.lv };
          data.push({ range: `${SLOTS}!A${i + 2}:${COLS[SLOTS]}${i + 2}`, values: [fromSlot(n)] }); slotFix++; });
        for (let k = 0; k < data.length; k += 200) await call(`${base()}/values:batchUpdate`, token, { method: 'POST', body: JSON.stringify({ valueInputOption: 'RAW', data: data.slice(k, k + 200) }) });
      }
      await append(token, ROSTER, out);
      return res.status(200).json({ ok: true, added: out.length, updated: upd.length, slotFix, dup, roster: out.map(toRos) });
    }
    if (b.action === 'roster_del') {   // 명단에서 빼기 — 올린 선생님만
      const ro = await read(token, ROSTER), ids = new Set((Array.isArray(b.ids) ? b.ids : [b.id]).map((x) => s(x, 40)));
      const idxs = ro.map((r, i) => [r, i]).filter(([r]) => r[0] && ids.has(r[0]) && (r[1] === me || role === 'director')).map(([, i]) => i);
      for (const i of idxs.sort((a, z) => z - a)) await clearRow(token, ROSTER, i);
      return res.status(200).json({ ok: true, removed: idxs.length });
    }
    if (b.action === 'dayset') {   // 원어민 달력 날짜 담당 지정 · 회수(-) — Tina · Ryan만
      if (!DAY_ADMIN.includes(me)) return res.status(403).json({ error: 'Tina · Ryan 선생님만 지정할 수 있어요' });
      const tid = s(b.tid, 30), date = s(b.date, 10), owner = s(b.owner, 30) || '-';
      if (!tid || !isDate(date)) return res.status(400).json({ error: '날짜를 다시 골라주세요' });
      const dy = await read(token, DAYS), i = dy.findIndex((r) => r[0] === tid && normDate(r[1]) === date);
      const vals = [tid, date, owner, me, now()];
      if (i >= 0) await putRow(token, DAYS, i, vals); else await append(token, DAYS, [vals]);
      return res.status(200).json({ ok: true });
    }
    if (b.action === 'block_add') {   // 날짜 막기(휴가·WOW·멘토링) — 본인 달력(또는 원장님)
      const tid = s(b.tid, 30), from = s(b.from, 10), to = s(b.to, 10);
      if (!(me === tid || role === 'director')) return res.status(403).json({ error: '내 달력만 막을 수 있어요' });
      if (!isDate(from) || !isDate(to) || from > to) return res.status(400).json({ error: '날짜를 다시 골라주세요' });
      const kind = ['휴가', 'WOW', '멘토링'].includes(b.kind) ? b.kind : '휴가';   // 날짜 막기 종류 (예전에 막은 줄은 종류 칸이 비어 있어 '휴가'로 봄)
      await append(token, BLOCKS, [['B' + Date.now().toString(36), tid, from, to, s(b.memo, 60), me, now(), kind]]);
      return res.status(200).json({ ok: true });
    }
    if (b.action === 'block_del') {
      const bl = await read(token, BLOCKS), i = bl.findIndex((r) => r[0] === s(b.id, 40));
      if (i < 0) return res.status(404).json({ error: '없는 휴가예요' });
      if (!(bl[i][1] === me || role === 'director')) return res.status(403).json({ error: '내 휴가만 지울 수 있어요' });
      await clearRow(token, BLOCKS, i);
      return res.status(200).json({ ok: true });
    }
    if (b.action === 'script') {   // 레벨별 스크립트 — Tina · Hazel · Ryan 만
      if (!SCRIPT_EDITORS.includes(me)) return res.status(403).json({ error: '스크립트는 Tina · Hazel · Ryan 선생님만 고칠 수 있어요' });
      const lv = s(b.lv, 4), month = s(b.month, 7), key = lv + '|' + month;
      if (!/^[ING][1-4]$/.test(lv) || !/^\d{4}-\d{2}$/.test(month)) return res.status(400).json({ error: '레벨·월이 올바르지 않아요' });
      const sc = await read(token, SCRIPTS), si = sc.findIndex((r) => r[0] === key);
      const vals = [key, lv, month, s(b.text, 40000), me, now()];
      if (si >= 0) await putRow(token, SCRIPTS, si, vals); else await append(token, SCRIPTS, [vals]);
      return res.status(200).json({ ok: true });
    }
    return res.status(400).json({ error: '알 수 없는 요청이에요' });
  } catch (e) {
    return res.status(500).json({ error: String(e.message || e) });
  }
};
