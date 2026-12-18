const crypto = require('crypto');
// Market Day API — 학생 포인트 부과·결제 기록. 구글시트 탭 1개 (없으면 자동으로 만들어요) · 학생 명단은 Speaking Top 명단(SpkRoster)을 읽기만 해요
//  MktTx : A기록ID B시각 C반 D학생(한글) E학생(영어) F종류 G포인트(+/-) H내용 I누가ID J누가 K취소한 기록ID L취소됨(1) M취소시각
//          종류: add(부과 +) · pay(결제 -) · undo_add(부과 취소 -) · undo_pay(결제 취소 +)
//          게임: game(OX 게임 정답 +20) · undo_game(게임 포인트 취소 -)
//          환불: refund(결제 안의 품목 하나 환불 +) — H에 품목 번호(0부터), K에 원래 결제 기록ID
//          결제 전체 취소(undo_pay)는 이미 환불한 품목을 빼고 남은 만큼만 돌려줌
//  MktGame    : A선생님ID B게임 상태(JSON: 명단·문제 번호·고른 답) C고친시각   — 선생님마다 한 판씩, 화면 여러 대가 5초마다 같이 맞춤
//  MktGameLog : A시각 B선생님ID C선생님 D문제번호 E문제 F반 G학생 H영어 I고른답 J정답 K결과 L포인트
//  남은 포인트 = 그 학생(반+한글 이름)의 G를 모두 더한 값 — 기록은 지우지 않고 쌓기만 해요 (나중에 게임 포인트도 같은 탭에 쌓을 예정)
const SHEET_ID = process.env.GOOGLE_SHEET_ID;
const TX = 'MktTx', ROSTER = 'SpkRoster', GAME = 'MktGame', GLOG = 'MktGameLog';
const GAME_PT = 20, MAX_PLAYERS = 14;
const HEAD = { [TX]: ['기록ID', '시각', '반', '학생', '영어이름', '종류', '포인트', '내용', '누가ID', '누가', '취소한기록', '취소됨', '취소시각'],
  [GAME]: ['선생님ID', '게임상태', '고친시각'],
  [GLOG]: ['시각', '선생님ID', '선생님', '문제번호', '문제', '반', '학생', '영어이름', '고른답', '정답', '결과', '포인트'] };
const COLS = { [TX]: 'M', [GAME]: 'C', [GLOG]: 'L' };
const NO_ACCESS = ['cyjdjpt'];   // 알바 계정은 못 씀
const MAX_ADD = 100000;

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
  if (data.error) throw new Error(JSON.stringify(data.error));
  return data;
}
let TABS_OK = false;
async function ensureTabs(token) {
  if (TABS_OK) return;
  const meta = await call(`${base()}?fields=sheets.properties.title`, token);
  const have = new Set((meta.sheets || []).map((x) => x.properties.title));
  for (const t of [TX, GAME, GLOG]) {
    if (have.has(t)) continue;
    await call(`${base()}:batchUpdate`, token, { method: 'POST', body: JSON.stringify({ requests: [{ addSheet: { properties: { title: t } } }] }) });
    await call(`${base()}/values/${encodeURIComponent(`${t}!A1:${COLS[t]}1`)}?valueInputOption=RAW`, token, { method: 'PUT', body: JSON.stringify({ values: [HEAD[t]] }) });
  }
  TABS_OK = true;
}
async function read(token, tab) {
  try { const d = await call(`${base()}/values/${encodeURIComponent(`${tab}!A2:Z`)}`, token); return d.values || []; }
  catch (e) { if (tab === ROSTER) return []; throw e; }   // 스피킹탑 명단 탭이 아직 없으면 빈 명단
}
async function putRow(token, tab, idx, vals) {   // idx: 0부터 (2행부터 시작)
  await call(`${base()}/values/${encodeURIComponent(`${tab}!A${idx + 2}:${COLS[tab]}${idx + 2}`)}?valueInputOption=RAW`, token, { method: 'PUT', body: JSON.stringify({ values: [vals] }) });
}
async function append(token, tab, rows) {   // 마지막 줄 다음 칸을 직접 지정해서 씀
  if (!rows.length) return;
  const d = await call(`${base()}/values/${encodeURIComponent(`${tab}!A1:A`)}`, token);
  const all = d.values || [];
  let last = all.length; while (last > 0 && !String((all[last - 1] || [])[0] || '').trim()) last--;
  const start = Math.max(last, 1) + 1;
  await call(`${base()}/values/${encodeURIComponent(`${tab}!A${start}:${COLS[tab]}${start + rows.length - 1}`)}?valueInputOption=RAW`, token, { method: 'PUT', body: JSON.stringify({ values: rows }) });
}
const s = (v, n = 80) => String(v == null ? '' : v).slice(0, n);
const now = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 16).replace('T', ' ');
const clsNorm = (c) => String(c || '').toUpperCase().replace(/\s+/g, '').replace(/（/g, '(').replace(/）/g, ')');
const keyOf = (cls, ko) => clsNorm(cls) + '|' + String(ko || '').trim();
const toTx = (r) => ({ id: r[0], at: r[1] || '', cls: r[2] || '', ko: r[3] || '', en: r[4] || '', kind: r[5] || '', pt: parseInt(r[6], 10) || 0,
  memo: r[7] || '', byId: r[8] || '', by: r[9] || '', undoOf: r[10] || '', undone: r[11] === '1', undoneAt: r[12] || '' });
function balances(rows) {
  const m = {};
  rows.forEach((r) => { if (!r[0]) return; const k = keyOf(r[2], r[3]); m[k] = (m[k] || 0) + (parseInt(r[6], 10) || 0); });
  return m;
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

    if (req.method === 'GET' && (req.query || {}).game) {   // OX 게임 판 (선생님 한 명당 하나)
      const me = s((req.query || {}).game, 30), rows = await read(token, GAME), r = rows.find((x) => x[0] === me);
      let st = null; try { st = r && r[1] ? JSON.parse(r[1]) : null; } catch (e) { st = null; }
      return res.status(200).json({ game: st });
    }
    if (req.method === 'GET') {   // 전체 학생 명단 + 남은 포인트 (k를 주면 그 학생 기록도)
      const q = req.query || {};
      const [ro, tx] = await Promise.all([read(token, ROSTER), read(token, TX)]);
      const bal = balances(tx), seen = new Set(), roster = [];
      ro.forEach((r) => {   // SpkRoster: D반명 E학생(한글) F학생(영어) — 같은 반·같은 이름은 한 번만
        if (!r[0]) return;
        const cls = clsNorm(r[3]), ko = s(r[4], 40).trim(); if (!cls || !ko) return;
        const k = keyOf(cls, ko); if (seen.has(k)) return;
        seen.add(k); roster.push({ k, cls, ko, en: s(r[5], 40).trim(), pt: bal[k] || 0 });
      });
      // 명단에서 빠졌어도 포인트 기록이 있는 학생은 그대로 보여 줌
      tx.forEach((r) => { if (!r[0]) return; const k = keyOf(r[2], r[3]); if (seen.has(k)) return; seen.add(k); roster.push({ k, cls: clsNorm(r[2]), ko: r[3], en: r[4] || '', pt: bal[k] || 0, gone: true }); });
      roster.sort((a, b) => a.cls.localeCompare(b.cls) || a.ko.localeCompare(b.ko, 'ko'));
      const k = s(q.k, 80);
      const list = k ? tx.filter((r) => r[0] && keyOf(r[2], r[3]) === k).map(toTx).reverse() : [];
      return res.status(200).json({ roster, tx: list });
    }
    if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
    const b = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
    const me = s(b.me, 30), meName = s(b.meName, 30);
    if (!me) return res.status(401).json({ error: '로그인이 필요해요' });
    if (NO_ACCESS.includes(me)) return res.status(403).json({ error: '이 계정은 Market Day를 쓸 수 없어요' });
    const tx = await read(token, TX);
    const bal = balances(tx);
    const newId = () => 'M' + Date.now().toString(36) + crypto.randomBytes(3).toString('hex');

    if (b.action === 'add' || b.action === 'pay') {
      const cls = clsNorm(b.cls), ko = s(b.ko, 40).trim(), en = s(b.en, 40).trim(), k = keyOf(cls, ko);
      if (!cls || !ko) return res.status(400).json({ error: '학생을 먼저 골라요' });
      const have = bal[k] || 0;
      if (b.action === 'add') {
        const amt = parseInt(b.amt, 10);
        if (!(amt > 0) || amt > MAX_ADD) return res.status(400).json({ error: `부과할 포인트를 1~${MAX_ADD.toLocaleString()} 사이로 넣어 주세요` });
        const vals = [newId(), now(), cls, ko, en, 'add', String(amt), s(b.memo, 100), me, meName, '', '', ''];
        await append(token, TX, [vals]);
        return res.status(200).json({ ok: true, tx: toTx(vals), pt: have + amt });
      }
      const items = (Array.isArray(b.items) ? b.items : []).map((x) => parseInt(x, 10)).filter((x) => x >= 100 && x <= 1000 && x % 100 === 0).slice(0, 200);
      const total = items.reduce((a, x) => a + x, 0);
      if (!total) return res.status(400).json({ error: '금액 버튼을 먼저 눌러 주세요' });
      if (total > have) return res.status(409).json({ error: `포인트가 모자라요 (남은 ${have.toLocaleString()} · 결제 ${total.toLocaleString()})`, pt: have });
      const vals = [newId(), now(), cls, ko, en, 'pay', String(-total), items.join('+'), me, meName, '', '', ''];
      await append(token, TX, [vals]);
      return res.status(200).json({ ok: true, tx: toTx(vals), pt: have - total });
    }
    if (b.action === 'g_save' || b.action === 'g_reveal') {
      const st = b.game && typeof b.game === 'object' ? b.game : null;
      if (!st || !Array.isArray(st.players)) return res.status(400).json({ error: '게임 정보가 이상해요' });
      st.players = st.players.slice(0, MAX_PLAYERS).map((p) => ({ k: keyOf(p.cls, p.ko), cls: clsNorm(p.cls), ko: s(p.ko, 40).trim(), en: s(p.en, 40).trim() })).filter((p) => p.ko);
      const grows = await read(token, GAME), gi = grows.findIndex((x) => x[0] === me);
      let old = null; try { old = gi >= 0 ? JSON.parse(grows[gi][1] || 'null') : null; } catch (e) { old = null; }
      if (b.action === 'g_reveal') {
        const ans = b.answer === 'O' || b.answer === 'X' ? b.answer : '';
        if (!ans) return res.status(400).json({ error: '정답(O/X)을 골라 주세요' });
        if (old && old.revealed && old.revealed.qid === st.qid) return res.status(409).json({ error: '이 문제는 이미 정답을 공개했어요', game: old });
        const q = s(st.q, 200), at = now(), win = [], logs = [], txs = [];
        st.players.forEach((p) => {
          const pick = (st.ans || {})[p.k] || '';
          const ok = pick === ans;
          logs.push([at, me, meName, String((st.qi || 0) + 1), q, p.cls, p.ko, p.en, pick || '안 고름', ans, ok ? '정답' : (pick ? '오답' : '안 고름'), ok ? String(GAME_PT) : '0']);
          if (ok) { win.push(p.k); txs.push([newId(), at, p.cls, p.ko, p.en, 'game', String(GAME_PT), 'OX ' + ((st.qi || 0) + 1) + '번 · ' + q, me, meName, '', '', '']); }
        });
        if (txs.length) await append(token, TX, txs);
        await append(token, GLOG, logs);
        st.revealed = { qid: st.qid, ans, win, at };
      }
      st.v = Date.now(); st.by = meName;
      const vals = [me, JSON.stringify(st).slice(0, 45000), now()];
      if (gi >= 0) await putRow(token, GAME, gi, vals); else await append(token, GAME, [vals]);
      return res.status(200).json({ ok: true, game: st });
    }
    if (b.action === 'refund') {   // 결제 한 건 안의 품목 하나만 환불 — 원래 결제 기록은 그대로, 환불 기록(+)을 하나 더 쌓음
      const id = s(b.id, 40), i = parseInt(b.idx, 10);
      const r = tx.find((x) => x[0] === id);
      if (!r || r[5] !== 'pay') return res.status(404).json({ error: '없는 결제 기록이에요' });
      if (r[11] === '1') return res.status(409).json({ error: '이미 전체 취소한 결제예요' });
      const items = String(r[7] || '').split('+').map((x) => parseInt(x, 10) || 0);
      if (!(i >= 0 && i < items.length) || !items[i]) return res.status(400).json({ error: '없는 품목이에요' });
      if (tx.some((x) => x[5] === 'refund' && x[10] === id && String(x[7]) === String(i))) return res.status(409).json({ error: '이미 환불한 품목이에요' });
      const k = keyOf(r[2], r[3]), have = bal[k] || 0;
      const vals = [newId(), now(), r[2], r[3], r[4], 'refund', String(items[i]), String(i), me, meName, id, '', ''];
      await append(token, TX, [vals]);
      return res.status(200).json({ ok: true, tx: toTx(vals), pt: have + items[i] });
    }
    if (b.action === 'undo') {   // 부과 취소 · 결제 취소 — 원래 기록은 남기고 '취소됨' 표시 + 되돌리는 기록을 하나 더 쌓음
      const idx = tx.findIndex((r) => r[0] === s(b.id, 40));
      if (idx < 0) return res.status(404).json({ error: '없는 기록이에요' });
      const r = tx[idx].slice(); while (r.length < 13) r.push('');
      if (r[5] !== 'add' && r[5] !== 'pay' && r[5] !== 'game') return res.status(400).json({ error: '부과·결제·게임 기록만 취소할 수 있어요' });
      if (r[11] === '1') return res.status(409).json({ error: '이미 취소한 기록이에요' });
      const k = keyOf(r[2], r[3]), have = bal[k] || 0;
      let pt = parseInt(r[6], 10) || 0;
      if (r[5] === 'pay') {   // 결제 전체 취소: 이미 품목별로 환불한 만큼은 빼고 남은 것만 돌려줌
        pt += tx.filter((x) => x[5] === 'refund' && x[10] === r[0]).reduce((a, x) => a + (parseInt(x[6], 10) || 0), 0);
        if (pt >= 0) return res.status(409).json({ error: '품목을 이미 다 환불했어요', pt: have });
      }
      if (have - pt < 0) return res.status(409).json({ error: `취소하면 포인트가 마이너스가 돼요 (남은 ${have.toLocaleString()}) — 이미 쓴 포인트예요`, pt: have });
      r[11] = '1'; r[12] = now();
      await putRow(token, TX, idx, r);
      const vals = [newId(), now(), r[2], r[3], r[4], ({ add: 'undo_add', pay: 'undo_pay', game: 'undo_game' })[r[5]], String(-pt), s(b.memo, 100), me, meName, r[0], '', ''];
      await append(token, TX, [vals]);
      return res.status(200).json({ ok: true, tx: toTx(vals), pt: have - pt });
    }
    return res.status(400).json({ error: 'unknown action' });
  } catch (e) {
    return res.status(500).json({ error: e.message || String(e) });
  }
};
