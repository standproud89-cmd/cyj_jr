const crypto = require('crypto');
// Speaking Top(전화영어) API — 구글시트 탭 2개 (없으면 자동으로 만들어요)
//  SpkSlots   : A일정ID B선생님ID C선생님 D날짜 E시간 F반명 G학생(한글) H학생(영어) I전화번호 J특이사항 K상태(ok/req) L신청ID M신청자 N묶음ID O노트 P수정시각 Q레벨 R승인할선생님ID
//  SpkScripts : A키(레벨|월) B레벨 C월 D스크립트 E수정ID F수정시각
//  SpkRoster  : A명단ID B올린선생님ID C스피킹탑담당 D반명 E학생(한글) F학생(영어) G학생폰 H엄마폰 I아빠폰 J레벨 K올린시각
//  SpkBlocks  : A휴가ID B선생님ID C시작일 D끝일 E메모 F올린ID G올린시각
//  SpkDays    : A원어민ID B날짜 C담당(한국인ID · ALL · - =비움) D지정ID E지정시각 — 원어민 달력 날짜별 담당 (Tina·Ryan이 지정, 기본표보다 우선)
//  (SpkSlots S명단ID T엄마폰 U아빠폰 V통화번호(s/m/d) W문자받는분(m/d) · 상태 K = ok/req/done(완료)/miss(미완료))
const SHEET_ID = process.env.GOOGLE_SHEET_ID;
const SLOTS = 'SpkSlots', SCRIPTS = 'SpkScripts', ROSTER = 'SpkRoster', BLOCKS = 'SpkBlocks', DAYS = 'SpkDays';
const DAY_ADMIN = ['cyjdj00', 'cyjdj02'];   // 원어민 달력 날짜 담당 지정: Tina · Ryan
const SCRIPT_EDITORS = ['cyjdj00', 'cyjdj02', 'cyjdj05'];          // Tina · Ryan · Hazel
const NATIVES = ['cyjdj09', 'cyjdj10', 'cyjdj11'];                 // Ella · Robin · Tiaan

function b64u(input) {
  return Buffer.from(input).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
async function getAccessToken() {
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
  [SLOTS]: ['일정ID', '선생님ID', '선생님', '날짜', '시간', '반명', '학생(한글)', '학생(영어)', '전화번호', '특이사항', '상태', '신청ID', '신청자', '묶음ID', '노트', '수정시각', '레벨', '승인할선생님ID', '명단ID', '엄마폰', '아빠폰', '통화번호', '문자받는분'],
  [ROSTER]: ['명단ID', '올린선생님ID', '스피킹탑담당', '반명', '학생(한글)', '학생(영어)', '학생폰', '엄마폰', '아빠폰', '레벨', '올린시각'],
  [BLOCKS]: ['휴가ID', '선생님ID', '시작일', '끝일', '메모', '올린ID', '올린시각'],
  [DAYS]: ['원어민ID', '날짜', '담당', '지정ID', '지정시각'],
  [SCRIPTS]: ['키', '레벨', '월', '스크립트', '수정ID', '수정시각'],
};
const COLS = { [SLOTS]: 'W', [SCRIPTS]: 'F', [ROSTER]: 'K', [BLOCKS]: 'G', [DAYS]: 'E' };
async function ensureTabs(token) {
  const meta = await call(`${base()}?fields=sheets.properties.title`, token);
  const have = new Set((meta.sheets || []).map((x) => x.properties.title));
  for (const t of [SLOTS, SCRIPTS, ROSTER, BLOCKS, DAYS]) {
    if (have.has(t)) { if (t === SLOTS) await call(`${base()}/values/${encodeURIComponent(`${t}!A1:W1`)}?valueInputOption=RAW`, token, { method: 'PUT', body: JSON.stringify({ values: [HEAD[t]] }) }); continue; }
    await call(`${base()}:batchUpdate`, token, { method: 'POST', body: JSON.stringify({ requests: [{ addSheet: { properties: { title: t } } }] }) });
    await call(`${base()}/values/${encodeURIComponent(`${t}!A1:${COLS[t]}1`)}?valueInputOption=RAW`, token, { method: 'PUT', body: JSON.stringify({ values: [HEAD[t]] }) });
  }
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
  phone: r[8] || '', memo: r[9] || '', st: r[10] || 'ok', rid: r[11] || '', rname: r[12] || '', series: r[13] || '', note: r[14] || '', at: r[15] || '', lv: r[16] || '', appr: r[17] || '', ros: r[18] || '', mph: r[19] || '', dph: r[20] || '', callTo: r[21] || '', msgTo: r[22] || '' });
const fromSlot = (o) => [o.id, o.tid, o.tname, o.date, o.time, o.cls, o.ko, o.en, o.phone, o.memo, o.st, o.rid, o.rname, o.series, o.note, now(), o.lv, o.appr || '', o.ros || '', o.mph || '', o.dph || '', o.callTo || '', o.msgTo || ''];
const toRos = (r) => ({ id: r[0], owner: r[1] || '', spk: r[2] || '', cls: r[3] || '', ko: r[4] || '', en: r[5] || '', sph: r[6] || '', mph: r[7] || '', dph: r[8] || '', lv: r[9] || '' });
const isDate = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d), isTime = (t) => /^\d{1,2}:\d{2}$/.test(t);
function clean(b) {
  return { tid: s(b.tid, 30), tname: s(b.tname, 30), date: s(b.date, 10), time: s(b.time, 5), cls: s(b.cls, 30), ko: s(b.ko, 30), en: s(b.en, 40),
    phone: s(b.phone, 30), memo: s(b.memo, 300), lv: s(b.lv, 4), ros: s(b.ros, 40), mph: s(b.mph, 30), dph: s(b.dph, 30), callTo: ['s', 'm', 'd'].includes(b.callTo) ? b.callTo : '', msgTo: ['m', 'd'].includes(b.msgTo) ? b.msgTo : '' };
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
      const [sl, sc, ro, bl, dy] = await Promise.all([read(token, SLOTS), read(token, SCRIPTS), read(token, ROSTER), read(token, BLOCKS), read(token, DAYS)]);
      return res.status(200).json({
        slots: sl.filter((r) => r[0]).map(toSlot),
        scripts: sc.filter((r) => r[0]).map((r) => ({ key: r[0], lv: r[1], month: r[2], text: r[3] || '', by: r[4] || '', at: r[5] || '' })),
        roster: ro.filter((r) => r[0]).map(toRos),
        blocks: bl.filter((r) => r[0]).map((r) => ({ id: r[0], tid: r[1] || '', from: normDate(r[2]), to: normDate(r[3]), memo: r[4] || '', by: r[5] || '' })),
        days: dy.filter((r) => r[0] && r[1]).map((r) => ({ tid: r[0], date: normDate(r[1]), owner: r[2] || '-' })),
      });
    }
    if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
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
      for (const i of targets.sort((a, z) => z - a)) { await clearRow(token, SLOTS, i); rows[i] = []; }
      replaced = targets.length;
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
      const out = [], skipped = [];
      list.forEach((o, i) => {
        if (!isDate(o.date) || !isTime(o.time) || o.tid !== tid) return;
        if (onVac(o.date)) { skipped.push(o.date + ' ' + o.time + ' (휴가)'); return; }
        if (taken(o.tid, o.date, o.time) || out.some((x) => x[3] === o.date && x[4] === o.time)) { skipped.push(o.date + ' ' + o.time); return; }
        const ai = apprI(i), di = dirOf(ai);
        out.push(fromSlot({ ...o, id: series + '-' + i, st: di ? 'ok' : 'req', rid: me, rname: meName,   /* 넣은(신청한) 선생님 — 원어민 SPK TOP 안내 문자 보내는 분 */ series, note: '', appr: di ? '' : (ai || '') }));
      });
      await append(token, SLOTS, out);
      const pendN = out.filter((r) => r[10] === 'req').length;
      return res.status(200).json({ ok: true, added: out.length, replaced, skipped, pending: pendN > 0, pendN, slots: out.map(toSlot) });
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
      const moved = o.date !== cur.date || o.time !== cur.time;
      if (asker && moved) { o.st = 'req'; o.appr = s(b.appr, 30); }   // 신청한 선생님이 시간을 옮기면 다시 승인받기
      await putRow(token, SLOTS, idx, fromSlot(o));
      if (asker && moved) return res.status(200).json({ ok: true, pending: true });
      return res.status(200).json({ ok: true });
    }
    if (b.action === 'delete') {   // scope: one(이 날만) / after(이 날부터 같은 묶음 모두)
      const own = canEdit(me, role, cur.tid) || (cur.rid === me && cur.st !== 'done');   // 신청한 선생님은 승인 뒤에도 지울 수 있음
      if (!own) return res.status(403).json({ error: '이 일정은 지울 수 없어요' });
      const targets = b.scope === 'after' && cur.series ? rows.map((r, i) => [r, i]).filter(([r]) => r[0] && r[13] === cur.series && normDate(r[3]) >= cur.date).map(([, i]) => i) : [idx];
      for (const i of targets.sort((a, z) => z - a)) await clearRow(token, SLOTS, i);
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
    if (b.action === 'block_add') {   // 휴가로 막기 — 본인 달력(또는 원장님)
      const tid = s(b.tid, 30), from = s(b.from, 10), to = s(b.to, 10);
      if (!(me === tid || role === 'director')) return res.status(403).json({ error: '내 달력만 막을 수 있어요' });
      if (!isDate(from) || !isDate(to) || from > to) return res.status(400).json({ error: '날짜를 다시 골라주세요' });
      await append(token, BLOCKS, [['B' + Date.now().toString(36), tid, from, to, s(b.memo, 60), me, now()]]);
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
