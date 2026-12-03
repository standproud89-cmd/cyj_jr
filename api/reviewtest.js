const crypto = require('crypto');
// 리뷰 테스트지 뽑기 API — 구글시트 탭 1개 (없으면 자동으로 만들어요)
//  RTLog : A시각 B아이디 C이름 D수업날짜 E동작(뽑음/취소/날짜완료/완료취소) F항목ID G내용(사람이 읽는 설명)
//  지금 상태(뽑음 체크 · 끝낸 날짜)는 이 기록의 마지막 동작으로 정해져요.
const SHEET_ID = process.env.GOOGLE_SHEET_ID;
const LOG = 'RTLog';
const RT_ACCESS = ['cyjdj00', 'cyjdj02', 'cyjdj05', 'cyjdjpt'];   // Tina · Ryan · Hazel · 알바 (review-test.html과 같은 목록)
const HEAD = ['시각', '아이디', '이름', '수업날짜', '동작', '항목ID', '내용'];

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
async function ensureTab(token) {
  const meta = await call(`${base()}?fields=sheets.properties.title`, token);
  if ((meta.sheets || []).some((x) => x.properties.title === LOG)) return;
  await call(`${base()}:batchUpdate`, token, { method: 'POST', body: JSON.stringify({ requests: [{ addSheet: { properties: { title: LOG } } }] }) });
  await call(`${base()}/values/${encodeURIComponent(`${LOG}!A1:G1`)}?valueInputOption=RAW`, token, { method: 'PUT', body: JSON.stringify({ values: [HEAD] }) });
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
  await call(`${base()}/values/${encodeURIComponent(`${LOG}!A${start}:G${end}`)}?valueInputOption=RAW`, token, { method: 'PUT', body: JSON.stringify({ values: rows }) });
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
    if (req.method === 'GET') {   // ?date=YYYY-MM-DD → 그날 뽑은 항목 + 끝낸 날짜 전체
      const date = s(req.query && req.query.date, 10);
      const st = state(await readLog(token));
      return res.status(200).json({ checks: isDate(date) ? [...(st.chk[date] || [])] : [], done: st.done });
    }
    if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
    const b = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
    const me = s(b.me, 30), name = s(b.meName, 30), date = s(b.date, 10);
    if (!RT_ACCESS.includes(me)) return res.status(403).json({ error: '이 기능을 쓸 수 없는 계정이에요' });
    if (!isDate(date)) return res.status(400).json({ error: '날짜가 올바르지 않아요' });
    const t = now();
    if (b.action === 'check') {   // 뽑음 / 취소 — items: [{id, desc}]
      const items = (Array.isArray(b.items) ? b.items : []).slice(0, 80);
      if (!items.length) return res.status(400).json({ error: '항목이 없어요' });
      await append(token, items.map((x) => [t, me, name, date, b.on ? '뽑음' : '취소', s(x.id, 80), s(x.desc, 120)]));
      return res.status(200).json({ ok: true });
    }
    if (b.action === 'done') {    // 끝낸 날짜 표시 / 취소
      await append(token, [[t, me, name, date, b.on ? '날짜완료' : '완료취소', '', s(b.desc, 120)]]);
      return res.status(200).json({ ok: true, at: t });
    }
    return res.status(400).json({ error: '알 수 없는 요청이에요' });
  } catch (e) {
    return res.status(500).json({ error: String(e.message || e) });
  }
};
