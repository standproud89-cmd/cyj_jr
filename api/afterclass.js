const crypto = require('crypto');
// After Class(랩실·보강) API — 구글시트 탭 3개 (없으면 자동으로 만들어요)
//  AcRecords  : A기록ID B종류(lab/mk) C날짜 D시간 E반명 F학생 G담임ID H담임 I교재(JSON) J온라인(JSON) K요청·가이드 L하원 M결석한날
//               N등원(1) O완료(1) P넣은ID Q넣은분 R넣은시각 S고친ID T고친분 U고친시각 V완료ID W완료한분 X완료시각 Y지움(1)
//  AcSessions : A키(날짜|시간) B날짜 C시간 D강의실 E담당ID F담당 G고친ID H고친시각   — 보강 회차별 강의실·담당
//  AcLog      : A시각 B한일 C기록ID D날짜 E종류 F학생 G반명 H누가ID I누가 J내용
const SHEET_ID = process.env.GOOGLE_SHEET_ID;
const REC = 'AcRecords', SES = 'AcSessions', LOG = 'AcLog', ONL = 'AcOnline', OMAP = 'AcOnlineMap';
//  AcOnlineMap: A반|학생 B한글이름 C누가 D시각 — 영어 이름이 같은 학생을 선생님이 한 번 골라 두면 그 반 학생은 계속 그 사람으로
//  AcOnline   : A한글이름 B영문이름 C빅박스ID D빅박스PW E톡트리ID F톡트리PW G올린시각 — 학생 온라인 로그인 정보 (Ryan이 엑셀로 올림)
const ONLINE_ADMIN = ['cyjdj02'];
const HEAD = {
  [REC]: ['기록ID', '종류', '날짜', '시간', '반명', '학생', '담임ID', '담임', '교재', '온라인', '요청·가이드', '하원', '결석한날', '등원', '완료', '넣은ID', '넣은분', '넣은시각', '고친ID', '고친분', '고친시각', '완료ID', '완료한분', '완료시각', '지움'],
  [SES]: ['키', '날짜', '시간', '강의실', '담당ID', '담당', '고친ID', '고친시각'],
  [LOG]: ['시각', '한일', '기록ID', '날짜', '종류', '학생', '반명', '누가ID', '누가', '내용'],
  [ONL]: ['한글이름', '영문이름', '빅박스ID', '빅박스PW', '톡트리ID', '톡트리PW', '올린시각'],
  [OMAP]: ['반|학생', '한글이름', '누가', '시각'],
};
const COLS = { [REC]: 'Y', [SES]: 'H', [LOG]: 'J', [ONL]: 'G', [OMAP]: 'D' };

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
async function ensureTabs(token) {
  const meta = await call(`${base()}?fields=sheets.properties.title`, token);
  const have = new Set((meta.sheets || []).map((x) => x.properties.title));
  for (const t of [REC, SES, LOG, ONL, OMAP]) {
    if (have.has(t)) continue;
    await call(`${base()}:batchUpdate`, token, { method: 'POST', body: JSON.stringify({ requests: [{ addSheet: { properties: { title: t } } }] }) });
    await call(`${base()}/values/${encodeURIComponent(`${t}!A1:${COLS[t]}1`)}?valueInputOption=RAW`, token, { method: 'PUT', body: JSON.stringify({ values: [HEAD[t]] }) });
  }
}
async function read(token, tab) {
  const d = await call(`${base()}/values/${encodeURIComponent(`${tab}!A2:Z`)}`, token);
  return d.values || [];
}
async function putRow(token, tab, idx, vals) {   // idx: 0부터 (2행부터 시작)
  await call(`${base()}/values/${encodeURIComponent(`${tab}!A${idx + 2}:${COLS[tab]}${idx + 2}`)}?valueInputOption=RAW`, token, { method: 'PUT', body: JSON.stringify({ values: [vals] }) });
}
async function append(token, tab, rows) {   // 마지막 줄 다음 칸을 직접 지정해서 씀 (append가 엉뚱한 열에 쓰는 것 방지)
  if (!rows.length) return;
  const d = await call(`${base()}/values/${encodeURIComponent(`${tab}!A1:A`)}`, token);
  const all = d.values || [];
  let last = all.length; while (last > 0 && !String((all[last - 1] || [])[0] || '').trim()) last--;
  const start = Math.max(last, 1) + 1;
  await call(`${base()}/values/${encodeURIComponent(`${tab}!A${start}:${COLS[tab]}${start + rows.length - 1}`)}?valueInputOption=RAW`, token, { method: 'PUT', body: JSON.stringify({ values: rows }) });
}
const s = (v, n = 80) => String(v == null ? '' : v).slice(0, n);
const now = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 16).replace('T', ' ');
function normDate(v) {
  const t = String(v == null ? '' : v).trim();
  let m = t.match(/^(\d{4})\D+(\d{1,2})\D+(\d{1,2})/);
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  if (/^\d{5}(\.\d+)?$/.test(t)) { const d = new Date(Date.UTC(1899, 11, 30) + Math.floor(+t) * 864e5); return d.toISOString().slice(0, 10); }
  return t;
}
const isDate = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d);
const js = (v) => { try { return JSON.parse(v || '{}'); } catch (e) { return {}; } };
const toRec = (r) => ({ id: r[0], type: r[1] === 'mk' ? 'mk' : 'lab', date: normDate(r[2]), time: r[3] || '', cls: r[4] || '', stu: r[5] || '', hrId: r[6] || '', hr: r[7] || '',
  book: js(r[8]), online: js(r[9]), note: r[10] || '', go: r[11] || '', absent: r[12] || '', att: r[13] === '1', no: r[13] === 'x', done: r[14] === '1',
  byId: r[15] || '', by: r[16] || '', at: r[17] || '', upBy: r[19] || '', upAt: r[20] || '', doneBy: r[22] || '', doneAt: r[23] || '' });
const toSes = (r) => ({ key: r[0], date: normDate(r[1]), time: r[2] || '', room: r[3] || '', tId: r[4] || '', t: r[5] || '' });
// 들어온 값 정리 (교재: {subj:[..], day:n} · 온라인: {bb:['last','this'], tt:[..], bq:[..]})
function cleanBook(b) {
  const o = b && typeof b === 'object' ? b : {};
  const subj = (Array.isArray(o.subj) ? o.subj : []).map((x) => s(x, 4)).filter((x) => /^(LF|NS|FW|RA|GW|AD)$/.test(x));
  const day = Math.max(0, Math.min(24, parseInt(o.day, 10) || 0));
  // MU: 과목마다 Day가 다를 수 있음 (월수금 짝) → days: {LF:2, NS:1}
  const days = {};
  if (o.days && typeof o.days === 'object') for (const k of subj) { const n = parseInt(o.days[k], 10); if (n >= 1 && n <= 24) days[k] = n; }
  if (Object.keys(days).length) return { subj, day, days };
  return subj.length || day ? { subj, day } : {};
}
function cleanOnline(v) {
  const o = v && typeof v === 'object' ? v : {}, out = {};
  for (const k of ['bb', 'tt', 'bq']) { const a = (Array.isArray(o[k]) ? o[k] : []).filter((x) => x === 'last' || x === 'this'); if (a.length) out[k] = a; }
  return out;
}
const GO = ['s', 'p', 'b'];   // 개별하원(학생) · 개별하원(학부모) · 다음 타임 셔틀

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
      if (q.students) {   // 전체 학생 찾기용 명단 (비밀번호 없이 이름·반만) — Speaking Top 명단 + 수업 화면 반 명단 + 온라인 정보 엑셀
        const safe = (t) => read(token, t).catch(() => []);
        const [spk, cr, onl] = await Promise.all([safe('SpkRoster'), safe('ClassRoster'), safe(ONL)]);
        const M = new Map(), cn = (c) => String(c || '').toUpperCase().replace(/\s+/g, '');
        const add = (ko, en, cls) => {
          ko = String(ko || '').trim(); en = String(en || '').trim(); if (!ko && !en) return;
          const k = ko || ('@' + en.toLowerCase()); let o = M.get(k);
          if (!o) { o = { ko, en, cls: [] }; M.set(k, o); }
          if (!o.en && en) o.en = en;
          if (cls && !o.cls.includes(cn(cls))) o.cls.push(cn(cls));
        };
        spk.forEach((r) => { if (r[3] && r[4]) add(r[4], r[5], r[3]); });   // D반 E한글 F영어
        cr.forEach((r) => { let st = []; try { st = JSON.parse(r[4] || '[]'); } catch (e) {}
          st.forEach((n) => { const m = String(n).match(/^([가-힣]{2,5})\s*(.*)$/); m ? add(m[1], m[2], r[0]) : add('', n, r[0]); }); });
        onl.forEach((r) => add(r[0], r[1], ''));
        // 영어 이름만 있는 줄이 같은 영어 이름의 한글 학생 한 명과 겹치면 합침
        for (const [k, o] of [...M]) { if (!k.startsWith('@')) continue;
          const same = [...M.values()].filter((x) => x.ko && x.en.toLowerCase() === o.en.toLowerCase());
          if (same.length === 1) { o.cls.forEach((c) => { if (!same[0].cls.includes(c)) same[0].cls.push(c); }); M.delete(k); } }
        const list = [...M.values()].sort((x, y) => (x.ko || x.en).localeCompare(y.ko || y.en, 'ko'));
        return res.status(200).json({ students: list });
      }
      if (q.online) {   // 그날 랩실 학생들의 온라인 정보만 (명단 이름 → 한글 이름으로 맞춤, 없으면 영문 이름이 하나뿐일 때)
        let names = []; try { names = JSON.parse(q.names || '[]'); } catch (e) {}
        names = (Array.isArray(names) ? names : []).map((x) => s(x, 80)).filter(Boolean).slice(0, 40);   // '반|학생'
        const map = {}; (await read(token, OMAP)).forEach((r) => { if (r[0]) map[r[0]] = r[1] || ''; });
        const rows = (await read(token, ONL)).filter((r) => r[0] || r[1]).map((r) => ({ ko: r[0] || '', en: r[1] || '', bbId: r[2] || '', bbPw: r[3] || '', ttId: r[4] || '', ttPw: r[5] || '' }));
        const ns = (x) => String(x || '').replace(/\s+/g, '').toLowerCase();
        const out = {};
        for (const key of names) {
          const n = key.includes('|') ? key.slice(key.indexOf('|') + 1) : key;
          if (map[key]) { const f = rows.filter((r) => r.ko === map[key]); if (f.length) { out[key] = f.slice(0, 1); continue; } }
          const k = ns(n), words = String(n).toLowerCase().split(/[^a-z가-힣]+/).filter(Boolean);
          let m = rows.filter((r) => ns(r.ko).length >= 2 && k.includes(ns(r.ko)));
          if (m.length > 1) { const e = m.filter((r) => r.en && words.includes(r.en.toLowerCase())); if (e.length) m = e; }
          if (!m.length) m = rows.filter((r) => r.en && words.includes(r.en.toLowerCase()));
          out[key] = m.slice(0, 6);
        }
        return res.status(200).json({ online: out, total: rows.length });
      }
      if (q.log) {   // 로그 탭: 최근 것부터 (날짜를 주면 그 날 것만)
        const lg = (await read(token, LOG)).filter((r) => r[0]);
        const d = s(q.date, 10);
        const list = lg.filter((r) => !isDate(d) || normDate(r[3]) === d).slice(-400).reverse()
          .map((r) => ({ at: r[0], act: r[1], id: r[2] || '', date: normDate(r[3]), type: r[4] || '', stu: r[5] || '', cls: r[6] || '', byId: r[7] || '', by: r[8] || '', detail: r[9] || '' }));
        return res.status(200).json({ logs: list });
      }
      const from = s(q.from, 10), to = s(q.to, 10) || from;
      const [rc, se] = await Promise.all([read(token, REC), read(token, SES)]);
      const inR = (d) => (!isDate(from) || d >= from) && (!isDate(to) || d <= to);
      return res.status(200).json({
        records: rc.filter((r) => r[0] && r[24] !== '1').map(toRec).filter((x) => inR(x.date)),
        sessions: se.filter((r) => r[0]).map(toSes).filter((x) => inR(x.date)),
      });
    }
    if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
    const b = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
    const me = s(b.me, 30), meName = s(b.meName, 30), role = s(b.role, 20);
    if (!me) return res.status(401).json({ error: '로그인이 필요해요' });
    const boss = role === 'director';
    const log = (act, o, detail) => append(token, LOG, [[now(), act, o.id || '', o.date || '', o.type === 'mk' ? 'Make-up' : 'Lab', o.stu || '', o.cls || '', me, meName, s(detail, 300)]]);

    if (b.action === 'online') {   // 온라인 정보 엑셀 올리기 — 통째로 바꿈 (Ryan만)
      if (!ONLINE_ADMIN.includes(me)) return res.status(403).json({ error: '올릴 수 있는 계정이 아니에요' });
      const rows = (Array.isArray(b.rows) ? b.rows : []).slice(0, 2000).map((r) => [s(r[0], 30), s(r[1], 30), s(r[2], 60), s(r[3], 60), s(r[4], 60), s(r[5], 60), now()])
        .filter((r) => r[0] || r[1]);
      if (!rows.length) return res.status(400).json({ error: '학생 줄을 못 찾았어요' });
      await call(`${base()}/values/${encodeURIComponent(`${ONL}!A2:G`)}:clear`, token, { method: 'POST', body: '{}' });
      await call(`${base()}/values/${encodeURIComponent(`${ONL}!A2:G${rows.length + 1}`)}?valueInputOption=RAW`, token, { method: 'PUT', body: JSON.stringify({ values: rows }) });
      await append(token, LOG, [[now(), '온라인 정보 올림', '', '', '', '', '', me, meName, `${rows.length}명`]]);
      return res.status(200).json({ ok: true, n: rows.length });
    }
    if (b.action === 'olmap') {   // 같은 영어 이름 중 이 반 학생 고르기 (누구나)
      const key = s(b.key, 80), ko = s(b.ko, 30);
      if (!key.includes('|') || !ko) return res.status(400).json({ error: '반·학생·한글 이름이 필요해요' });
      const rows = await read(token, OMAP), idx = rows.findIndex((r) => r[0] === key), vals = [key, ko, meName || me, now()];
      if (idx >= 0) await putRow(token, OMAP, idx, vals); else await append(token, OMAP, [vals]);
      return res.status(200).json({ ok: true });
    }
    if (b.action === 'session') {   // 보강 회차의 강의실·담당 정하기 (누구나)
      const date = s(b.date, 10), time = s(b.time, 20);
      if (!isDate(date) || !time) return res.status(400).json({ error: '날짜·시간이 필요해요' });
      const rows = await read(token, SES), key = date + '|' + time, idx = rows.findIndex((r) => r[0] === key);
      const vals = [key, date, time, s(b.room, 30), s(b.tId, 30), s(b.t, 30), me, now()];
      if (idx >= 0) await putRow(token, SES, idx, vals); else await append(token, SES, [vals]);
      await log('회차', { date, type: 'mk' }, `${time} · ${s(b.room, 30) || '강의실 -'} · 담당 ${s(b.t, 30) || '-'}`);
      return res.status(200).json({ ok: true });
    }

    const rows = await read(token, REC);
    if (b.action === 'add') {
      const type = b.type === 'mk' ? 'mk' : 'lab', date = s(b.date, 10), time = s(b.time, 20), stu = s(b.stu, 40).trim(), cls = s(b.cls, 30);
      if (!isDate(date) || !time || !stu) return res.status(400).json({ error: '날짜·시간·학생이 필요해요' });
      if (rows.some((r) => r[0] && r[24] !== '1' && r[1] === type && normDate(r[2]) === date && r[5] === stu && r[4] === cls && String(r[12] || '') === s(b.absent, 30)))
        return res.status(409).json({ error: '이 날 이미 넣은 학생이에요 (보드에서 고칠 수 있어요)' });
      const id = 'A' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
      const o = { id, type, date, time, cls, stu };
      const vals = [id, type, date, time, cls, stu, s(b.hrId, 30), s(b.hr, 30), JSON.stringify(cleanBook(b.book)), JSON.stringify(cleanOnline(b.online)), s(b.note, 500),
        GO.includes(b.go) ? b.go : '', s(b.absent, 30), '', '', me, meName, now(), '', '', '', '', '', '', ''];
      await append(token, REC, [vals]);
      await log('넣음', o, `${time}`);
      return res.status(200).json({ ok: true, record: toRec(vals) });
    }

    const idx = rows.findIndex((r) => r[0] === s(b.id, 40) && r[24] !== '1');
    if (idx < 0) return res.status(404).json({ error: '없는 기록이에요 (다른 선생님이 지웠을 수 있어요)' });
    const r = rows[idx].slice(); while (r.length < 25) r.push('');
    const cur = toRec(r);
    const owner = boss || cur.byId === me;

    if (b.action === 'update') {   // 고치기 · 지우기: 넣은 선생님 · 원장님
      if (!owner) return res.status(403).json({ error: '넣은 선생님만 고칠 수 있어요' });
      if (b.del) {
        r[24] = '1'; r[18] = me; r[19] = meName; r[20] = now();
        await putRow(token, REC, idx, r); await log('지움', cur, '');
        return res.status(200).json({ ok: true });
      }
      const f = b.fields || {}, ch = [];
      const set = (i, v, label) => { if (v !== undefined && String(r[i]) !== String(v)) { r[i] = v; ch.push(label); } };
      if (f.type !== undefined) set(1, f.type === 'mk' ? 'mk' : 'lab', '종류');
      if (f.date !== undefined && isDate(s(f.date, 10))) set(2, s(f.date, 10), '날짜');
      if (f.time !== undefined && s(f.time, 20)) set(3, s(f.time, 20), '시간');
      if (f.book !== undefined) set(8, JSON.stringify(cleanBook(f.book)), '교재');
      if (f.online !== undefined) set(9, JSON.stringify(cleanOnline(f.online)), '온라인');
      if (f.note !== undefined) set(10, s(f.note, 500), '요청');
      if (f.go !== undefined) set(11, GO.includes(f.go) ? f.go : '', '하원');
      if (f.absent !== undefined) set(12, s(f.absent, 30), '결석한 날');
      if (!ch.length) return res.status(200).json({ ok: true, record: cur });
      r[18] = me; r[19] = meName; r[20] = now();
      await putRow(token, REC, idx, r); await log('고침', toRec(r), ch.join(', '));
      return res.status(200).json({ ok: true, record: toRec(r) });
    }
    if (b.action === 'att' || b.action === 'done') {   // 등원·출석 / 완료 — 누구나 (되돌리기도)
      const on = !!b.on;
      if (b.action === 'att') { r[13] = on ? (b.no ? 'x' : '1') : ''; }   // MU: '1' 출석 · 'x' 미출석
      else { r[14] = on ? '1' : ''; r[21] = on ? me : ''; r[22] = on ? meName : ''; r[23] = on ? now() : ''; }
      await putRow(token, REC, idx, r);
      await log(b.action === 'att' ? (on ? (b.no ? '미출석' : cur.type === 'mk' ? '출석' : '등원') : (cur.type === 'mk' ? '출석 취소' : '등원 취소')) : (on ? '완료' : '완료 되돌리기'), cur, '');
      return res.status(200).json({ ok: true, record: toRec(r) });
    }
    return res.status(400).json({ error: 'unknown action' });
  } catch (e) {
    return res.status(500).json({ error: e.message || String(e) });
  }
};
