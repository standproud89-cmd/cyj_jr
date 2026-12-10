const crypto = require('crypto');
// 핸드북 문제은행 API — 선생님이 올린 핸드북 사진에서 읽은 글자(단어·문장·지문)만 저장해요. 사진 자체는 저장하지 않아요.
// 구글시트 탭 HandbookBank (없으면 자동으로 만들어요)
//  A키(교재|과목|레벨|Day|영역) B교재 C과목 D레벨 E Day F영역 G데이터(JSON) H만든ID I만든이름 J만든시각
// 한 번 만든 영역은 다른 선생님이 새로 올릴 수 없어요. 고치기·사진 다시 올리기는 만든 선생님 · Tina · Ryan · Hazel · 원장님만 (K고친이름 L고친시각).
// 지우기는 원장님 계정만.
const SHEET_ID = process.env.GOOGLE_SHEET_ID;
const TAB = 'HandbookBank';
const DIRECTORS = ['cyjdj00', 'cyjm214'];
const EDITORS = ['cyjdj00', 'cyjdj02', 'cyjdj05'];   // 누가 만든 영역이든 고칠 수 있는 계정 (Tina · Ryan · Hazel)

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
const HEAD = ['키', '교재', '과목', '레벨', 'Day', '영역', '데이터(JSON)', '만든ID', '만든이름', '만든시각'];
async function ensureTab(token) {
  const meta = await call(`${base()}?fields=sheets.properties.title`, token);
  if ((meta.sheets || []).some((x) => x.properties.title === TAB)) return;
  await call(`${base()}:batchUpdate`, token, { method: 'POST', body: JSON.stringify({ requests: [{ addSheet: { properties: { title: TAB } } }] }) });
  await call(`${base()}/values/${encodeURIComponent(`${TAB}!A1:J1`)}?valueInputOption=RAW`, token, { method: 'PUT', body: JSON.stringify({ values: [HEAD] }) });
}
async function rows(token) {
  const d = await call(`${base()}/values/${encodeURIComponent(`${TAB}!A2:L`)}`, token);
  return d.values || [];
}
const s = (v, n = 60) => String(v == null ? '' : v).slice(0, n);
const BOOKS = ['Discover', 'Miracle'], SUBJ = ['LF', 'FW', 'NS'], LEVELS = ['I3', 'I4', 'N1', 'N2', 'N3', 'N4', 'G1', 'G2', 'G3', 'G4'];
const AREAS = { LF: ['vocab', 'order', 'drill', 'gram'], FW: ['vocab', 'order', 'comp', 'write'], NS: ['vocab', 'write'] };
function keyOf(b) {
  const book = s(b.book, 10), subj = s(b.subj, 4), lv = s(b.lv, 4), day = parseInt(b.day, 10), area = s(b.area, 10);
  if (!BOOKS.includes(book) || !SUBJ.includes(subj) || !LEVELS.includes(lv) || !(day >= 1 && day <= 24) || !(AREAS[subj] || []).includes(area)) return null;
  return { key: [book, subj, lv, day, area].join('|'), book, subj, lv, day, area };
}

module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.status(200).end();
  try {
    if (!SHEET_ID) throw new Error('GOOGLE_SHEET_ID 환경변수가 없어요');
    const token = await getAccessToken();
    await ensureTab(token);
    if (req.method === 'GET') {
      const q = req.query || {};
      const all = await rows(token);
      if (q.key) {   // 영역 하나의 내용
        const r = all.find((x) => x[0] === q.key);
        if (!r) return res.status(404).json({ error: '아직 만들지 않은 영역이에요' });
        let data = null; try { data = JSON.parse(r[6] || 'null'); } catch (e) {}
        return res.status(200).json({ key: r[0], data, byId: r[7] || '', by: r[8] || '', at: r[9] || '' });
      }
      // 목록: 교재·과목·레벨로 거른 "만들어진 영역" 표시만 (내용 없이)
      const pre = [q.book, q.subj, q.lv].filter(Boolean).join('|');
      const made = all.filter((x) => x[0] && (!pre || x[0].startsWith(pre + '|'))).map((x) => ({ key: x[0], byId: x[7] || '', by: x[8] || '', at: x[9] || '', ed: x[10] || '', edAt: x[11] || '' }));
      return res.status(200).json({ made });
    }
    if (req.method === 'POST') {
      const b = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
      const k = keyOf(b);
      if (!k) return res.status(400).json({ error: '교재·과목·레벨·Day·영역 값이 올바르지 않아요' });
      const all = await rows(token);
      const idx = all.findIndex((x) => x[0] === k.key);
      if (b.action === 'save') {
        if (idx >= 0) return res.status(409).json({ error: `이미 ${all[idx][8] || '다른'} 선생님이 만든 영역이에요` });
        const json = JSON.stringify(b.data == null ? {} : b.data);
        if (json.length > 45000) return res.status(400).json({ error: '내용이 너무 길어요' });
        const now = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 16).replace('T', ' ');
        await call(`${base()}/values/${encodeURIComponent(`${TAB}!A:J`)}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`, token, {
          method: 'POST', body: JSON.stringify({ values: [[k.key, k.book, k.subj, k.lv, k.day, k.area, json, s(b.byId, 30), s(b.by, 30), now]] }) });
        return res.status(200).json({ ok: true, at: now });
      }
      if (b.action === 'update') {   // 고치기 · 사진 다시 올리기 — 같은 줄에 덮어씀 (만든 사람 정보는 그대로)
        if (idx < 0) return res.status(404).json({ error: '아직 만들지 않은 영역이에요' });
        const me = s(b.byId, 30);
        if (!(me && (me === all[idx][7] || EDITORS.includes(me) || DIRECTORS.includes(me)))) return res.status(403).json({ error: `${all[idx][8] || '만든'} 선생님만 고칠 수 있어요` });
        const json = JSON.stringify(b.data == null ? {} : b.data);
        if (json.length > 45000) return res.status(400).json({ error: '내용이 너무 길어요' });
        const now = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 16).replace('T', ' ');
        const r = all[idx];
        await call(`${base()}/values/${encodeURIComponent(`${TAB}!K1:L1`)}?valueInputOption=RAW`, token, { method: 'PUT', body: JSON.stringify({ values: [['고친이름', '고친시각']] }) });
        await call(`${base()}/values/${encodeURIComponent(`${TAB}!A${idx + 2}:L${idx + 2}`)}?valueInputOption=RAW`, token, {
          method: 'PUT', body: JSON.stringify({ values: [[k.key, k.book, k.subj, k.lv, k.day, k.area, json, r[7] || '', r[8] || '', r[9] || '', s(b.by, 30), now]] }) });
        return res.status(200).json({ ok: true, at: now });
      }
      if (b.action === 'delete') {   // 잘못 만든 영역 지우기 — 원장님 계정만
        if (!DIRECTORS.includes(s(b.byId, 30))) return res.status(403).json({ error: '지우기는 원장님 계정만 할 수 있어요' });
        if (idx < 0) return res.status(404).json({ error: '없는 영역이에요' });
        await call(`${base()}/values/${encodeURIComponent(`${TAB}!A${idx + 2}:J${idx + 2}`)}:clear`, token, { method: 'POST', body: '{}' });
        return res.status(200).json({ ok: true });
      }
      return res.status(400).json({ error: '알 수 없는 요청이에요' });
    }
    return res.status(405).json({ error: 'Method not allowed' });
  } catch (e) {
    return res.status(500).json({ error: String(e.message || e) });
  }
};
