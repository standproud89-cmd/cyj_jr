const crypto = require('crypto');
// 리뷰 테스트지 뽑기 API — 구글시트 탭 1개 (없으면 자동으로 만들어요)
//  RTLog : A시각 B아이디 C이름 D수업날짜 E동작(뽑음/취소/날짜완료/완료취소) F항목ID G내용(사람이 읽는 설명)
//  지금 상태(뽑음 체크 · 끝낸 날짜)는 이 기록의 마지막 동작으로 정해져요.
const SHEET_ID = process.env.GOOGLE_SHEET_ID;
const LOG = 'RTLog';
const RT_ACCESS = ['cyjdj00', 'cyjdj02', 'cyjdj05', 'cyjdjpt'];   // Tina · Ryan · Hazel · 알바 (review-test.html과 같은 목록)
const HEAD = ['시각', '아이디', '이름', '수업날짜', '동작', '항목ID', '내용'];

// ===== 학생 수 관리 (Tina · Ryan만 고침) — 학생 이름은 저장하지 않고 반별 명수만 =====
//  RTRoster 탭: 1행 머리글, 2행 A저장시각 B아이디 C이름 D반별 명수(JSON {"MF|I3-A":8, ...})
//  아직 저장한 적이 없으면 아래 BASE_QTY(대표님 확인 2026-12-04)를 써요. 키: 존|반 (MF·MM·MT = 월수금 앞·중간·뒤, TF·TT = 화목 앞·뒤)
const ROSTER = 'RTRoster';
const ROSTER_ADMIN = ['cyjdj00', 'cyjdj02'];   // Tina 원장님 · Ryan
const RHEAD = ['저장시각', '아이디', '이름', '반별 명수(JSON)'];
const BASE_QTY = {"MF|W1-A": 2, "MF|I1-A": 12, "MF|I2-A": 9, "MF|I2-B": 8, "MF|I3-A": 10, "MF|I3-B": 12, "MF|I4-A": 10, "MM|I2-A": 11, "MM|I3-A": 8, "MM|I3-B": 8, "MM|I4-A": 8, "MM|I4-B": 9, "MM|N1-A": 12, "MM|N1-B": 12, "MM|N2-A": 9, "MT|N1-A": 8, "MT|N1-B": 7, "MT|N3-A": 10, "MT|N3-B": 9, "MT|N4-A": 8, "MT|G1-A": 6, "TF|W2-A": 5, "TF|I1-A": 11, "TF|I2-A": 8, "TF|I2-B": 10, "TF|I3-A": 12, "TF|I3-B": 11, "TF|I4-A": 10, "TF|I4-B": 10, "TT|N1-A": 12, "TT|N1-B": 11, "TT|N2-A": 10, "TT|N2-B": 10, "TT|N3-A": 7, "TT|N3-B": 10, "TT|N4-A": 7, "TT|G1-A": 9, "TT|G3-A": 8};
const KEYS = Object.keys(BASE_QTY);
async function ensureRosterTab(token) {
  const meta = await call(`${base()}?fields=sheets.properties.title`, token);
  if ((meta.sheets || []).some((x) => x.properties.title === ROSTER)) return;
  await call(`${base()}:batchUpdate`, token, { method: 'POST', body: JSON.stringify({ requests: [{ addSheet: { properties: { title: ROSTER } } }] }) });
  await call(`${base()}/values/${encodeURIComponent(`${ROSTER}!A1:D1`)}?valueInputOption=RAW`, token, { method: 'PUT', body: JSON.stringify({ values: [RHEAD] }) });
}
async function readQty(token) {
  await ensureRosterTab(token);
  const d = await call(`${base()}/values/${encodeURIComponent(`${ROSTER}!A2:D2`)}`, token);
  const r = (d.values || [])[0] || [];
  let saved = null; try { saved = r[3] ? JSON.parse(r[3]) : null; } catch (e) { saved = null; }
  const qty = { ...BASE_QTY };
  if (saved && typeof saved === 'object' && !Array.isArray(saved)) KEYS.forEach((k) => { const n = +saved[k]; if (Number.isInteger(n) && n >= 0) qty[k] = n; });
  return { qty, at: saved ? r[0] || '' : '', by: saved ? r[2] || '' : '' };
}
function cleanQty(q) {   // 아는 반만, 0~40 정수만
  if (!q || typeof q !== 'object') return null;
  const out = {};
  for (const k of KEYS) { const n = +q[k]; if (!Number.isInteger(n) || n < 0 || n > 40) return null; out[k] = n; }
  return out;
}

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
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function call(url, token, opt = {}) {   // 구글 1분 한도(429)에 걸리면 잠깐 쉬었다가 최대 3번 다시 해요
  for (let n = 0; ; n++) {
    const res = await fetch(url, { ...opt, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' } });
    const data = await res.json().catch(() => ({ error: { code: res.status, message: '구글 응답을 읽지 못했어요' } }));
    if (!data.error) return data;
    const busy = res.status === 429 || data.error.code === 429 || /RATE_LIMIT|RESOURCE_EXHAUSTED|Quota exceeded/i.test(JSON.stringify(data.error));
    if (busy && n < 3) { await sleep(1200 * (n + 1) + Math.random() * 600); continue; }
    const e = new Error(busy ? '구글 시트가 잠깐 바빠요 (1분 사용 한도) · 조금 뒤 자동으로 다시 저장해요' : JSON.stringify(data.error)); e.gerr = data.error; e.busy = busy; throw e;
  }
}
let TAB_OK = false;   // 탭 확인은 서버가 켜져 있는 동안 한 번만 (읽기 횟수 줄이기)
async function ensureTab(token) {
  if (TAB_OK) return;
  const meta = await call(`${base()}?fields=sheets.properties.title`, token);
  if ((meta.sheets || []).some((x) => x.properties.title === LOG)) { TAB_OK = true; return; }
  await call(`${base()}:batchUpdate`, token, { method: 'POST', body: JSON.stringify({ requests: [{ addSheet: { properties: { title: LOG } } }] }) });
  await call(`${base()}/values/${encodeURIComponent(`${LOG}!A1:G1`)}?valueInputOption=RAW`, token, { method: 'PUT', body: JSON.stringify({ values: [HEAD] }) });
  TAB_OK = true;
}
async function readLog(token) {
  const d = await call(`${base()}/values/${encodeURIComponent(`${LOG}!A2:G`)}`, token);
  return (d.values || []).filter((r) => r && r[3] && r[4]);
}
async function append(token, rows) {   // 마지막 줄 다음 칸을 직접 지정해서 씀 (열 밀림 방지)
  if (!rows.length) return;
  const d = await call(`${base()}/values/${encodeURIComponent(`${LOG}!A1:A`)}`, token);
  const all = d.values || [];
  let last = all.length; while (last > 0 && !String((all[last - 1] || [])[0] || '').trim()) last--;
  const start = Math.max(last, 1) + 1, end = start + rows.length - 1;
  const put = () => call(`${base()}/values/${encodeURIComponent(`${LOG}!A${start}:G${end}`)}?valueInputOption=RAW`, token, { method: 'PUT', body: JSON.stringify({ values: rows }) });
  try { await put(); }
  catch (e) {   // 시트 칸(기본 1000줄)이 다 차면 줄을 2000개 늘리고 다시 써요
    if (!/exceeds grid limits|grid limits/i.test(String(e.message))) throw e;
    await growRows(token, LOG, end);
    await put();
  }
}
async function growRows(token, tab, need) {
  const meta = await call(`${base()}?fields=sheets.properties(sheetId,title,gridProperties.rowCount)`, token);
  const sh = (meta.sheets || []).find((x) => x.properties.title === tab); if (!sh) throw new Error(tab + ' 탭이 없어요');
  const have = (sh.properties.gridProperties || {}).rowCount || 0;
  await call(`${base()}:batchUpdate`, token, { method: 'POST', body: JSON.stringify({ requests: [{ appendDimension: { sheetId: sh.properties.sheetId, dimension: 'ROWS', length: Math.max(2000, need - have + 500) } }] }) });
}
const s = (v, n = 80) => String(v == null ? '' : v).slice(0, n);
const now = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 19).replace('T', ' ');
function normDate(v) {
  const t = String(v == null ? '' : v).trim();
  let m = t.match(/^(\d{4})\D+(\d{1,2})\D+(\d{1,2})/);
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  if (/^\d{5}(\.\d+)?$/.test(t)) return new Date(Date.UTC(1899, 11, 30) + Math.floor(+t) * 864e5).toISOString().slice(0, 10);
  return t;
}
const isDate = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d);
// 기록 → 지금 상태: 날짜별 뽑은 항목 · 끝낸 날짜(누가 · 언제)
function state(log) {
  const chk = {}, done = {};
  log.forEach((r) => {
    const d = normDate(r[3]), act = r[4], id = r[5] || '';
    if (act === '뽑음' || act === '취소') { const set = (chk[d] = chk[d] || new Set()); act === '뽑음' ? set.add(id) : set.delete(id); }
    else if (act === '날짜완료') done[d] = { id: r[1] || '', name: r[2] || '', at: r[0] || '' };
    else if (act === '완료취소') delete done[d];
  });
  return { chk, done };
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
    await ensureTab(token);
    if (req.method === 'GET' && req.query && req.query.roster) {   // ?roster=1&me=아이디 → 반별 학생 수
      const me = s(req.query.me, 30);
      if (!RT_ACCESS.includes(me)) return res.status(403).json({ error: '이 기능을 쓸 수 없는 계정이에요' });
      return res.status(200).json(await readQty(token));
    }
    if (req.method === 'GET') {   // ?date=YYYY-MM-DD → 그날 뽑은 항목 + 끝낸 날짜 전체
      const date = s(req.query && req.query.date, 10);
      const st = state(await readLog(token));
      return res.status(200).json({ checks: isDate(date) ? [...(st.chk[date] || [])] : [], done: st.done });
    }
    if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
    const b = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
    const me = s(b.me, 30), name = s(b.meName, 30), date = s(b.date, 10);
    if (!RT_ACCESS.includes(me)) return res.status(403).json({ error: '이 기능을 쓸 수 없는 계정이에요' });
    if (b.action === 'roster') {   // 학생 수 관리 저장 — Tina · Ryan만
      if (!ROSTER_ADMIN.includes(me)) return res.status(403).json({ error: '학생 수 관리는 Tina 원장님 · Ryan만 고칠 수 있어요' });
      const q = cleanQty(b.qty);
      if (!q) return res.status(400).json({ error: '반별 명수가 올바르지 않아요 (0~40 숫자)' });
      const cur = await readQty(token);
      if (!b.force && (b.base || '') !== (cur.at || '')) return res.status(409).json({ error: `그 사이 ${cur.by || '다른 사람'}님이 ${cur.at}에 먼저 저장했어요`, conflict: true, at: cur.at, by: cur.by });
      const t = now();
      await call(`${base()}/values/${encodeURIComponent(`${ROSTER}!A2:D2`)}?valueInputOption=RAW`, token, { method: 'PUT', body: JSON.stringify({ values: [[t, me, name, JSON.stringify(q)]] }) });
      const diff = KEYS.filter((k) => cur.qty[k] !== q[k]).map((k) => `${k} ${cur.qty[k]}→${q[k]}`).join(', ');
      await append(token, [[t, me, name, t.slice(0, 10), '학생수저장', '', s(diff || '변화 없음', 300)]]);
      return res.status(200).json({ ok: true, at: t, by: name, qty: q });
    }
    if (!isDate(date)) return res.status(400).json({ error: '날짜가 올바르지 않아요' });
    const t = now();
    if (b.action === 'check') {   // 뽑음 / 취소 — items: [{id, desc}]
      const items = (Array.isArray(b.items) ? b.items : []).slice(0, 80);
      if (!items.length) return res.status(400).json({ error: '항목이 없어요' });
      await append(token, items.map((x) => [t, me, name, date, b.on ? '뽑음' : '취소', s(x.id, 80), s(x.desc, 120)]));
      return res.status(200).json({ ok: true });
    }
    if (b.action === 'checks') {  // 뽑음 / 취소 여러 개를 한 번에 — items: [{id, desc, on}] (화면에서 1초쯤 모아서 보냄)
      const items = (Array.isArray(b.items) ? b.items : []).slice(0, 200);
      if (!items.length) return res.status(400).json({ error: '항목이 없어요' });
      await append(token, items.map((x) => [t, me, name, date, x.on ? '뽑음' : '취소', s(x.id, 80), s(x.desc, 120)]));
      return res.status(200).json({ ok: true, n: items.length });
    }
    if (b.action === 'done') {    // 끝낸 날짜 표시 / 취소
      await append(token, [[t, me, name, date, b.on ? '날짜완료' : '완료취소', '', s(b.desc, 120)]]);
      return res.status(200).json({ ok: true, at: t });
    }
    return res.status(400).json({ error: '알 수 없는 요청이에요' });
  } catch (e) {
    return res.status(e.busy ? 503 : 500).json({ error: String(e.message || e), busy: !!e.busy });
  }
};
