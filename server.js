'use strict';
// Bachche se Bachche tak — server. No npm dependencies: plain Node.js 18+.
// Serves the web app, stores data in data/db.json and recordings in data/audio/.

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const seed = require('./lib/seed');
const brain = require('./lib/brain');
const llm = require('./lib/llm');
const { toRoman } = require('./lib/translit');

const PORT = Number(process.env.PORT) || 3000;
const PUBLIC = path.join(__dirname, 'public');
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const DB_FILE = path.join(DATA_DIR, 'db.json');
const AUDIO_DIR = path.join(DATA_DIR, 'audio');
const MAX_BODY = 12 * 1024 * 1024;
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.json': 'application/json', '.ico': 'image/x-icon',
  '.webm': 'audio/webm', '.ogg': 'audio/ogg', '.m4a': 'audio/mp4', '.mp4': 'audio/mp4', '.wav': 'audio/wav',
};
const AUDIO_EXT = { 'audio/webm': '.webm', 'audio/ogg': '.ogg', 'audio/mp4': '.m4a', 'audio/mpeg': '.mp3', 'audio/wav': '.wav' };

// ---------- storage ----------
let db;
function load() {
  fs.mkdirSync(AUDIO_DIR, { recursive: true });
  try { db = JSON.parse(fs.readFileSync(DB_FILE, 'utf8')); }
  catch { db = seed(); save(); }
}
function save() {
  fs.writeFileSync(DB_FILE + '.tmp', JSON.stringify(db, null, 1));
  fs.renameSync(DB_FILE + '.tmp', DB_FILE);
}
const newId = p => `${p}_${crypto.randomBytes(4).toString('hex')}`;
const findUser = id => db.users.find(u => u.id === id);
const findRec = id => db.recordings.find(r => r.id === id);

function saveAudio(dataUrl) {
  const m = /^data:(audio\/[a-z0-9.+-]+)(;[^,]*)?;base64,(.+)$/i.exec(dataUrl || '');
  if (!m) return null;
  const ext = AUDIO_EXT[m[1].toLowerCase()] || '.webm';
  const file = newId('a') + ext;
  fs.writeFileSync(path.join(AUDIO_DIR, file), Buffer.from(m[3], 'base64'));
  return file;
}

// ---------- tiny router ----------
const routes = [];
const route = (method, pattern, handler) =>
  routes.push({ method, re: new RegExp('^' + pattern.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$'), handler });

class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const need = (cond, msg, status = 400) => { if (!cond) throw new HttpError(status, msg); };

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', c => {
      size += c.length;
      if (size > MAX_BODY) { reject(new HttpError(413, 'Recording too large')); req.destroy(); }
      else chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch { reject(new HttpError(400, 'Bad JSON')); }
    });
    req.on('error', reject);
  });
}
function send(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

// ---------- API ----------
route('GET', '/api/health', () => ({ ok: true }));

route('GET', '/api/config', () => ({
  aiMode: llm.enabled() ? 'live' : 'demo',
  provider: llm.provider(),
  message: llm.enabled() ? `Live AI on (${llm.provider()}).` : 'AI key not set: running in demo mode with built-in checks and answers.',
}));

route('GET', '/api/state', () => db);

route('POST', '/api/reset', () => { db = seed(); save(); return { ok: true }; });

route('POST', '/api/consent', ({ body }) => {
  const u = findUser(body.userId); need(u, 'Unknown user', 404);
  u.consentAt = new Date().toISOString(); save();
  return u;
});

// Understand a spoken sentence. `expect` narrows it for follow-up questions (yes/no, submit/redo, which name).
route('POST', '/api/parse', ({ body }) => {
  need(typeof body.text === 'string', 'text required');
  const heard = toRoman(body.text).trim();
  return { heard, ...brain.parse(body.role, body.text, db, { expect: body.expect, options: body.options }) };
});

route('POST', '/api/assignments', ({ body }) => {
  need(brain.TOPICS[body.topic], 'Unknown topic');
  const a = {
    id: newId('a'), topic: body.topic,
    seconds: Math.max(20, Math.min(300, Number(body.seconds) || 60)),
    dueAt: body.dueAt || new Date(Date.now() + 86400000).toISOString(),
    createdAt: new Date().toISOString(), text: toRoman(String(body.text || '')).slice(0, 300),
  };
  db.assignments.unshift(a); save();
  return a;
});

route('POST', '/api/recordings', async ({ body }) => {
  const u = findUser(body.studentId);
  need(u && u.role === 'student', 'Unknown student', 404);
  need(brain.TOPICS[body.topic], 'Unknown topic');
  need(u.consentAt, 'Consent needed before recording', 403);
  const transcript = toRoman(String(body.transcript || '')).trim().slice(0, 3000);
  need(transcript, 'Transcript is empty');
  const aiCheck = await llm.check(body.topic, transcript);
  const r = {
    id: newId('r'), studentId: u.id, topic: body.topic, assignmentId: body.assignmentId || null,
    language: u.language, transcript, audio: saveAudio(body.audio), durationSec: Number(body.durationSec) || 0,
    status: 'pending', aiCheck, createdAt: new Date().toISOString(), listens: [], teacherComment: '',
  };
  db.recordings.push(r); save();
  return r;
});

// Only a teacher's decision makes a recording visible. The AI never approves.
route('POST', '/api/recordings/:id/review', ({ params, body }) => {
  const r = findRec(params.id); need(r, 'Recording not found', 404);
  need(['approve', 'reject'].includes(body.decision), 'decision must be approve or reject');
  r.status = body.decision === 'approve' ? 'approved' : 'rejected';
  r.teacherComment = body.decision === 'reject'
    ? (toRoman(String(body.comment || '')).trim() || 'Teacher ne dobara record karne ko kaha hai.')
    : '';
  r.reviewedAt = new Date().toISOString(); save();
  return r;
});

route('POST', '/api/learn', ({ body }) => {
  const u = findUser(body.studentId); need(u, 'Unknown student', 404);
  let topic = body.topic;
  if (!topic) {
    const p = brain.parse('student', String(body.text || ''), db);
    if (p.intent !== 'learn' || !p.topic) return { error: 'no_topic', say: p.say || 'Kaunsa topic? Recursion, stack, queue ya linked list bolo.' };
    topic = p.topic;
  }
  need(brain.TOPICS[topic], 'Unknown topic');
  db.doubts.push({ studentId: u.id, topic, text: toRoman(String(body.text || brain.topicName(topic))), label: 'stuck', at: new Date().toISOString() });
  save();
  const list = brain.rank(db, u, topic);
  return { topic, topicName: brain.topicName(topic), list, say: brain.learnSay(topic, list) };
});

route('POST', '/api/listen', ({ body }) => {
  const r = findRec(body.recordingId); need(r, 'Recording not found', 404);
  if (body.studentId && body.studentId !== r.studentId && !r.listens.includes(body.studentId)) { r.listens.push(body.studentId); save(); }
  return { listens: r.listens.length };
});

route('POST', '/api/followup', async ({ body }) => {
  const r = findRec(body.recordingId); need(r && r.status === 'approved', 'Recording not found', 404);
  const question = toRoman(String(body.question || '')).trim();
  need(question, 'Question is empty');
  const out = await llm.followup(r.topic, r.transcript, question);
  db.doubts.push({ studentId: body.studentId, topic: r.topic, text: question, label: out.label, at: new Date().toISOString() });
  save();
  return out;
});

route('GET', '/api/insights', () => brain.insights(db));

// ---------- static files and audio ----------
function serveFile(res, file, extraHeaders = {}) {
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) { res.writeHead(404, { 'content-type': 'text/plain' }); return res.end('Not found'); }
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'content-length': st.size, ...extraHeaders });
    fs.createReadStream(file).pipe(res);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const p = decodeURIComponent(url.pathname);

  if (p.startsWith('/api/')) {
    for (const r of routes) {
      const m = r.method === req.method && r.re.exec(p);
      if (!m) continue;
      try {
        const body = req.method === 'POST' ? await readBody(req) : {};
        return send(res, 200, await r.handler({ params: m.groups || {}, body, query: url.searchParams }));
      } catch (e) {
        if (!(e instanceof HttpError)) console.error(e);
        return send(res, e.status || 500, { error: e instanceof HttpError ? e.message : 'Server error' });
      }
    }
    return send(res, 404, { error: 'Not found' });
  }

  if (p.startsWith('/audio/')) {
    const name = path.basename(p);
    if (!/^[a-z0-9_]+\.[a-z0-9]+$/i.test(name)) return send(res, 400, { error: 'Bad file name' });
    return serveFile(res, path.join(AUDIO_DIR, name), { 'cache-control': 'private, max-age=86400' });
  }

  const file = path.normalize(path.join(PUBLIC, p === '/' ? 'index.html' : p));
  if (!file.startsWith(PUBLIC)) return send(res, 400, { error: 'Bad path' });
  fs.stat(file, (err, st) => serveFile(res, !err && st.isFile() ? file : path.join(PUBLIC, 'index.html'), { 'cache-control': 'no-cache' }));
});

load();
server.listen(PORT, () => {
  console.log(`Bachche se Bachche tak running on http://localhost:${PORT}`);
  console.log(llm.enabled() ? `AI: live (${llm.provider()})` : 'AI: key not set, demo mode (built-in checks and answers)');
});
