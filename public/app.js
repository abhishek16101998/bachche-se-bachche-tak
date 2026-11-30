'use strict';
/* Bachche se Bachche tak: the phone app.
   Every main action starts from a mic. Buttons and typing are there only as backup. */

const $ = (sel, el = document) => el.querySelector(sel);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const local = {
  get: k => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch { /* storage blocked */ } },
};

const S = {
  data: null, config: null, me: null,
  busy: null,        // id of the mic that is listening
  fails: 0,          // voice failures in a row; after 2 we offer typing
  showTyping: false,
  said: '',          // last thing the app said out loud
  flow: null,        // teacher confirmation in progress
  learn: null,       // student learning session
  rec: null,         // student recording session
  insights: null,
};

async function api(path, body) {
  const opts = body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
  const r = await fetch(path, opts);
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `Server error ${r.status}`);
  return j;
}
async function refresh() {
  S.data = await api('/api/state');
  if (S.me) S.me = S.data.users.find(u => u.id === S.me.id) || null;
}
const user = id => S.data.users.find(u => u.id === id) || { name: '?' };
const topicName = k => (S.data.topics[k] ? S.data.topics[k].name : k);
const fmtDate = iso => new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });

let toastTimer;
function toast(msg) {
  const el = $('#toast');
  el.textContent = msg; el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 4500);
}
async function say(text) {
  S.said = text;
  const el = $('.said');
  if (el) el.textContent = '🔊 ' + text; else render();
  await Voice.speak(text, Voice.ttsLang(S.me && S.me.language));
}
// Ask a question out loud, then open the mic for the answer (buttons stay as backup).
async function ask(text, micId) {
  await say(text);
  if (Voice.supported && !S.busy) listenFor(micId);
}

// ---------- mic handling ----------
const MIC = {};

async function listenFor(id) {
  if (S.busy || !MIC[id]) return;
  if (!Voice.supported) { S.showTyping = true; render(); return; }
  S.busy = id; render();
  let text;
  try {
    const r = await Voice.listen({
      lang: Voice.langFor(S.me && S.me.language),
      onInterim: t => { const el = $('#live-' + id); if (el) el.textContent = t; },
    });
    text = r.text;
    S.fails = 0;
  } catch (e) {
    S.busy = null; S.fails++;
    if (S.fails >= 2) S.showTyping = true;
    const msg = e.code === 'not-allowed' || e.code === 'service-not-allowed'
      ? 'Mic ki permission do. Address bar mein mic icon dabao.'
      : e.code === 'network' ? 'Voice service tak network nahi pahuncha.'
      : e.code === 'audio-capture' ? 'Mic nahi mila. Mic check karo.'
      : 'Kuch sunai nahi diya, phir se try karo.';
    render();
    toast(msg + (S.showTyping ? ' Ya neeche type karo.' : ''));
    await say(msg);
    return;
  }
  S.busy = null; render();
  await runHandler(id, text);
}
async function runHandler(id, text) {
  try { await MIC[id](text); }
  catch (e) { toast(e.message || 'Kuch gadbad hui.'); }
}

// ---------- teacher ----------
MIC.teacher = async text => {
  const p = await api('/api/parse', { role: 'teacher', text });
  if (p.intent === 'assign') {
    S.flow = { type: 'assign', p }; render();
    await ask(`${p.topicName}, ${p.dueLabel} tak, ${p.minLabel}. Sabko bhej doon?`, 'confirm');
  } else if (p.intent === 'review') {
    await doReview(p.recordingId, p.decision, p.comment, p.studentName);
  } else if (p.intent === 'choose') {
    S.flow = { type: 'choose', p }; render();
    await ask(p.say, 'choose');
  } else if (p.intent === 'insights') {
    await showInsights(true);
  } else {
    toast(p.say); await say(p.say);
  }
};
MIC.confirm = async text => {
  const r = await api('/api/parse', { role: 'teacher', text, expect: 'yesno' });
  if (r.intent === 'yes') await sendAssignment();
  else if (r.intent === 'no') { S.flow = null; render(); await say('Theek hai, nahi bheja.'); }
  else await say('Haan ya nahi bolo.');
};
MIC.choose = async text => {
  const { p } = S.flow;
  const r = await api('/api/parse', { role: 'teacher', text, expect: 'choose', options: p.options });
  const o = r.intent === 'chosen' && p.options.find(x => x.studentId === r.studentId);
  if (!o) return say('Naam phir se bolo, ya button dabao.');
  S.flow = null;
  await doReview(o.recordingId, p.decision, p.comment, o.name);
};

async function sendAssignment() {
  const { p } = S.flow;
  const due = new Date();
  due.setDate(due.getDate() + p.dueInDays);
  due.setHours(23, 59, 0, 0);
  await api('/api/assignments', { topic: p.topic, seconds: p.seconds, dueAt: due.toISOString(), text: p.heard });
  S.flow = null;
  await refresh(); render();
  await say(`Bhej diya. ${p.topicName} ka assignment sab students ko mil gaya.`);
}
async function doReview(recordingId, decision, comment, name) {
  await api(`/api/recordings/${recordingId}/review`, { decision, comment });
  await refresh(); render();
  await say(`${name} ka ${decision === 'approve' ? 'approve' : 'reject'} ho gaya.`);
}
async function showInsights(speakIt) {
  S.insights = await api('/api/insights');
  render();
  if (speakIt) await say(S.insights.say);
}

// ---------- student ----------
MIC.student = async text => startLearning({ text });

async function startLearning(q) {
  const p = await api('/api/learn', { studentId: S.me.id, ...q });
  if (p.error) { toast(p.say); return say(p.say); }
  S.learn = { topic: p.topic, topicName: p.topicName, list: p.list, idx: -1, chat: [], playing: false };
  render();
  if (!p.list.length) return say(p.say);
  await ask(p.say, 'learnyes');
}
MIC.learnyes = async text => {
  const r = await api('/api/parse', { role: 'student', text, expect: 'yesno' });
  if (r.intent === 'yes') await playLearn(0);
  else if (r.intent === 'no') await say('Theek hai. Neeche list mein se koi bhi explanation chun lo.');
  else await say('Haan ya nahi bolo.');
};
async function playLearn(i) {
  const L = S.learn, rec = L.list[i];
  L.idx = i; L.playing = true; render();
  api('/api/listen', { recordingId: rec.id, studentId: S.me.id }).catch(() => {});
  await Voice.play(rec);
  L.playing = false; render();
  if (!L.chat.length) await say('Koi sawal ho toh mic dabao aur poocho.');
}
MIC.followup = async text => {
  const L = S.learn;
  const rec = L.list[Math.max(L.idx, 0)];
  L.chat.push({ who: 'me', text }); render();
  const r = await api('/api/followup', { studentId: S.me.id, recordingId: rec.id, question: text });
  L.chat.push({ who: 'ai', text: r.answer, by: r.by }); render();
  await Voice.speak(r.answer, Voice.ttsLang(S.me.language));
};

// Recording: consent -> ready -> recording -> check -> review -> saving
function openRecorder(assignmentId) {
  const a = S.data.assignments.find(x => x.id === assignmentId);
  S.rec = { a, phase: S.me.consentAt ? 'ready' : 'consent', result: null, msg: '' };
  render();
}
async function startRecording() {
  const R = S.rec;
  R.phase = 'recording'; R.msg = ''; render();
  try {
    R.ctrl = await Voice.startRecording({
      lang: Voice.langFor(S.me.language), maxSeconds: R.a.seconds,
      onTick: s => { const el = $('#rec-time'); if (el) el.textContent = `${Math.floor(s)}s / ${R.a.seconds}s`; const bar = $('#rec-progress'); if (bar) bar.style.width = Math.min(100, (s / R.a.seconds) * 100) + '%'; },
      onLevel: v => { const el = $('#rec-level'); if (el) el.style.transform = `scale(${1 + Math.min(v * 8, 0.6)})`; },
      onInterim: t => { const el = $('#rec-live'); if (el) el.textContent = t; },
      onNoise: noisy => { const el = $('#rec-noise'); if (el) el.hidden = !noisy; },
      onMax: () => stopRecording(),
    });
  } catch (e) {
    R.phase = 'ready';
    R.msg = 'Mic shuru nahi hua. Permission check karo.';
    render(); return say(R.msg);
  }
}
async function stopRecording() {
  const R = S.rec;
  if (!R || R.phase !== 'recording' || R.stopping) return;
  R.stopping = true;
  R.phase = 'checking'; render();
  const res = await R.ctrl.stop();
  R.stopping = false;
  R.result = res;
  const words = res.transcript ? res.transcript.split(/\s+/).length : 0;
  if (res.noisy && words < 5) { R.phase = 'ready'; R.msg = 'Thoda shor hai, shaant jagah se dobara bolo.'; render(); return say(R.msg); }
  if (res.durationSec < 10) { R.phase = 'ready'; R.msg = 'Kuch sunai nahi diya ya recording bahut chhoti hai. Kam se kam 10 second bolo, phir se try karo.'; render(); return say(R.msg); }
  R.phase = 'review'; R.typed = !words; render();
  if (!words) return say('Recording ho gayi, par transcript nahi bana. Neeche ek line mein type kar do.');
  await ask('Submit karein ya dobara record karna hai?', 'recconfirm');
}
MIC.recconfirm = async text => {
  const r = await api('/api/parse', { role: 'student', text, expect: 'submit' });
  if (r.intent === 'submit') await submitRecording();
  else if (r.intent === 'redo') { S.rec.phase = 'ready'; S.rec.msg = ''; render(); }
  else await say('Submit ya dobara, kya karna hai?');
};
async function submitRecording(typed) {
  const R = S.rec;
  const transcript = (typed || R.result.transcript || '').trim();
  if (!transcript) return toast('Transcript khaali hai. Ek line type kar do.');
  R.phase = 'saving'; render();
  const audio = await new Promise(resolve => {
    const fr = new FileReader();
    fr.onload = () => resolve(fr.result);
    fr.onerror = () => resolve(null);
    fr.readAsDataURL(R.result.blob);
  });
  try {
    await api('/api/recordings', { studentId: S.me.id, assignmentId: R.a.id, topic: R.a.topic, transcript, audio, durationSec: R.result.durationSec });
  } catch (e) { R.phase = 'review'; render(); return toast(e.message); }
  S.rec = null;
  await refresh(); render();
  await say('Submit ho gaya, teacher check karenge.');
}

// ---------- views ----------
const MIC_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 15a3 3 0 0 0 3-3V6a3 3 0 1 0-6 0v6a3 3 0 0 0 3 3zm5-3a5 5 0 0 1-10 0H5a7 7 0 0 0 6 6.92V21h2v-2.08A7 7 0 0 0 19 12h-2z"/></svg>';

function micBlock(id, label, hindi, hint) {
  const live = S.busy === id;
  return `<div class="mic-wrap">
    <button class="mic ${live ? 'live' : ''}" data-act="mic" data-id="${id}" aria-label="${esc(label)}">${MIC_SVG}</button>
    <div class="mic-label">${esc(label)}<small class="hi">${esc(hindi)}</small></div>
    ${hint ? `<div class="hint">${esc(hint)}</div>` : ''}
    <div class="live" id="live-${id}">${live ? 'Sun raha hoon…' : ''}</div>
    ${S.showTyping || !Voice.supported ? `<form class="type" data-form="type" data-id="${id}"><input name="t" placeholder="Type karein / Type here" autocomplete="off"><button>Send</button></form>` : ''}
  </div>`;
}
function banner() {
  let html = '';
  if (!Voice.supported) html += `<div class="banner warn">This browser has no speech recognition. Use Chrome or Edge, or type below.<small class="hi">इस ब्राउज़र में आवाज़ नहीं चलेगी, Chrome इस्तेमाल करें</small></div>`;
  if (S.config && S.config.aiMode === 'demo') html += `<div class="banner">AI key not set: demo mode with built-in checks and answers.<small class="hi">डेमो मोड चल रहा है</small></div>`;
  return html;
}
const said = () => `<div class="said">${S.said ? '🔊 ' + esc(S.said) : ''}</div>`;
function topbar() {
  return `<header class="top"><div><b>${esc(S.me.name)}</b><small>${S.me.role === 'teacher' ? 'Teacher' : esc(S.me.language) + ' · ' + esc(S.me.level)}</small></div>
  <button class="link" data-act="logout">Switch user</button></header>`;
}
const footer = () => `<footer class="foot"><span>${esc(S.data.class.name)}</span><button class="link" data-act="reset">Reset demo</button></footer>`;
const chip = (text, cls = '') => `<span class="chip ${cls}">${esc(text)}</span>`;

function viewLogin() {
  const btn = u => `<button class="user" data-act="login" data-id="${u.id}"><b>${esc(u.name)}</b><small>${u.role === 'teacher' ? 'Teacher' : esc(u.language) + ' · ' + esc(u.level)}</small></button>`;
  return `${banner()}
  <header class="hero"><h1>Bachche se Bachche tak</h1><p>Learn from a classmate, in the language you think in.</p><p class="hi">दोस्त की ज़ुबान में, दोस्त से सीखो</p></header>
  <section class="card"><h2>Who are you? <small class="hi">आप कौन हैं?</small></h2><p class="muted">${esc(S.data.class.name)}</p>
    <h3>Teacher</h3><div class="grid">${S.data.users.filter(u => u.role === 'teacher').map(btn).join('')}</div>
    <h3>Students</h3><div class="grid">${S.data.users.filter(u => u.role === 'student').map(btn).join('')}</div>
  </section>${footer()}`;
}

function viewTeacher() {
  const pending = S.data.recordings.filter(r => r.status === 'pending').sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  return `${topbar()}${banner()}
  <section class="card center">
    ${micBlock('teacher', 'Tap and speak', 'बोलिए', '"Aaj recursion padhaya, sab kal tak ek minute mein record karo" · "Aman wala approve karo" · "Is hafte kya mushkil laga?"')}
    ${said()}
  </section>
  ${flowCard()}
  <section class="card"><h2>Waiting for review <small class="hi">जाँच बाकी</small> ${chip(pending.length, 'count')}</h2>
    ${pending.length ? pending.map(reviewItem).join('') : '<p class="muted">All reviewed. Sab review ho gaya.</p>'}
  </section>
  <section class="card"><h2>This week <small class="hi">इस हफ़्ते</small></h2>${insightsBlock()}</section>
  <section class="card"><h2>Assignments <small class="hi">असाइनमेंट</small></h2>${S.data.assignments.map(a =>
    `<div class="row item-line"><b>${esc(topicName(a.topic))}</b>${chip(Math.round(a.seconds / 60 * 10) / 10 + ' min')}<span class="muted">Due ${fmtDate(a.dueAt)}</span></div>`).join('')}
  </section>${footer()}`;
}
function flowCard() {
  const f = S.flow;
  if (!f) return '';
  if (f.type === 'assign') {
    const p = f.p;
    return `<section class="card flow"><h2>Send this assignment? <small class="hi">सबको भेज दूँ?</small></h2>
      <div class="assign-card"><div><small>Topic</small><b>${esc(p.topicName)}</b></div><div><small>Due</small><b>${esc(p.dueLabel)}</b></div><div><small>Max</small><b>${esc(p.minLabel)}</b></div></div>
      <p class="muted">Heard: "${esc(p.heard)}"</p>
      <div class="row actions"><button class="ok" data-act="assignYes">Haan, bhejo</button><button data-act="flowCancel">Nahi</button></div>
      ${micBlock('confirm', 'Say haan or nahi', 'हाँ या नहीं बोलिए')}
    </section>`;
  }
  const p = f.p;
  return `<section class="card flow"><h2>${esc(p.say)}</h2>
    <p class="muted">Both have a recording waiting. Pick the right student to ${esc(p.decision)}.</p>
    <div class="row actions">${p.options.map(o => `<button data-act="chooseOpt" data-id="${o.studentId}">${esc(o.name)}</button>`).join('')}<button data-act="flowCancel">Cancel</button></div>
    ${micBlock('choose', 'Say the name', 'नाम बोलिए')}
  </section>`;
}
function reviewItem(r) {
  const c = r.aiCheck || {};
  return `<article class="item">
    <div class="row"><b>${esc(user(r.studentId).name)}</b>${chip(topicName(r.topic))}${chip(r.language)}<span class="muted">${Math.round(r.durationSec || 0)}s</span></div>
    <p class="transcript">${esc(r.transcript)}</p>
    <div class="check ${esc(c.verdict)}">${esc(c.note)}${c.by === 'demo' ? ' <small>(built-in check)</small>' : ' <small>(AI check)</small>'}</div>
    <div class="row actions"><button data-act="play" data-id="${r.id}">▶ Play</button><button class="ok" data-act="approve" data-id="${r.id}">Approve</button></div>
    <form class="row reject" data-form="reject" data-id="${r.id}"><input name="c" placeholder="Reason (optional)"><button class="bad">Reject</button></form>
  </article>`;
}
function insightsBlock() {
  const i = S.insights;
  const button = `<button data-act="insights">Is hafte kya mushkil laga?</button>`;
  if (!i) return `<p class="muted">Ask by voice, or tap:</p>${button}`;
  return `<p class="insight">${esc(i.say)}</p>
    ${i.topics.length ? `<table><thead><tr><th>Topic</th><th>Students stuck</th><th>Questions</th><th>Most asked about</th></tr></thead><tbody>
    ${i.topics.map(t => `<tr><td>${esc(t.name)}</td><td>${t.students}</td><td>${t.doubts}</td><td>${esc(t.top || '–')}</td></tr>`).join('')}</tbody></table>` : ''}
    ${button}`;
}

function viewStudent() {
  return `${topbar()}${banner()}
  <section class="card center">
    ${micBlock('student', 'What are you stuck on?', 'क्या समझ नहीं आया? बोलो', '"Mujhe recursion samajh nahi aaya"')}
    <div class="topics">${Object.entries(S.data.topics).map(([k, t]) => `<button class="chip btn" data-act="learnTopic" data-id="${k}">${esc(t.name)}</button>`).join('')}</div>
    ${said()}
  </section>
  ${learnCard()}
  <section class="card"><h2>To record <small class="hi">रिकॉर्ड करना है</small></h2>${myAssignments()}</section>
  <section class="card"><h2>My impact <small class="hi">मेरा असर</small></h2>${myImpact()}</section>${footer()}`;
}
function learnCard() {
  const L = S.learn;
  if (!L) return '';
  const items = L.list.map((r, i) => `<div class="item ${i === L.idx ? 'current' : ''}">
    <div class="row"><b>${esc(r.authorName)}</b>${chip(r.language)}${chip(r.authorLevel || '')}<span class="muted">${r.listens.length} listened</span></div>
    <p class="transcript">${esc(r.transcript)}</p>
    <div class="row actions"><button data-act="playLearn" data-id="${i}">${L.playing && i === L.idx ? '🔊 Playing…' : '▶ Suno'}</button>${r.audio ? '' : '<small class="muted">sample voice</small>'}</div>
  </div>`).join('');
  const chat = L.chat.map(m => `<div class="bubble ${m.who}">${esc(m.text)}${m.who === 'ai' && m.by === 'demo' ? '<small>built-in answer</small>' : ''}</div>`).join('');
  return `<section class="card"><h2>${esc(L.topicName)}: classmates explain <small class="hi">दोस्तों से सुनो</small></h2>
    ${items || '<p class="muted">No approved explanation yet.</p>'}
    ${L.idx >= 0 ? `<div class="chat">${chat}</div>${micBlock('followup', 'Ask a follow-up', 'सवाल पूछो', '"Base case kyun zaroori hai?"')}` : ''}
    ${L.list.length && L.idx < 0 ? micBlock('learnyes', 'Say haan to listen', 'हाँ बोलो') : ''}
  </section>`;
}
function myAssignments() {
  const mine = S.data.recordings.filter(r => r.studentId === S.me.id);
  return S.data.assignments.map(a => {
    const latest = mine.filter(r => r.topic === a.topic).sort((x, y) => y.createdAt.localeCompare(x.createdAt))[0];
    const head = `<div class="row"><b>${esc(topicName(a.topic))}</b>${chip(Math.round(a.seconds / 60 * 10) / 10 + ' min')}<span class="muted">Due ${fmtDate(a.dueAt)}</span></div>`;
    let body;
    if (!latest) body = `<button class="ok" data-act="record" data-id="${a.id}">● Record</button>`;
    else if (latest.status === 'approved') body = `<span class="status ok">Approved ✓ · ${latest.listens.length} classmates listened</span>`;
    else if (latest.status === 'pending') body = `<span class="status">Waiting for teacher review</span>`;
    else body = `<div class="check mistake">Teacher: ${esc(latest.teacherComment)}</div>
      <div class="row actions"><button data-act="teacherNote" data-id="${latest.id}">▶ Teacher's note</button><button class="ok" data-act="record" data-id="${a.id}">● Record again</button></div>`;
    return `<div class="item">${head}${body}</div>`;
  }).join('') || '<p class="muted">No assignments yet.</p>';
}
function myImpact() {
  const mine = S.data.recordings.filter(r => r.studentId === S.me.id && r.status === 'approved');
  if (!mine.length) return '<p class="muted">Once your teacher approves an explanation, you will see how many classmates learned from it.</p>';
  const total = mine.reduce((n, r) => n + r.listens.length, 0);
  return `<p class="big">${total} <small>classmates learned from you</small></p>
    ${mine.map(r => `<div class="row item-line"><b>${esc(topicName(r.topic))}</b><span class="muted">${r.listens.length} listened</span></div>`).join('')}`;
}

function viewRecord() {
  const R = S.rec;
  const title = `<header class="top"><div><b>Record: ${esc(topicName(R.a.topic))}</b><small>Up to ${R.a.seconds} seconds, in any language</small></div><button class="link" data-act="recCancel">Cancel</button></header>`;
  if (R.phase === 'consent') return `${title}<section class="card"><h2>Before your first recording <small class="hi">पहली रिकॉर्डिंग से पहले</small></h2>
    <p>Your recording will be heard only by students of your own class, and only after your teacher approves it. You can ask your teacher to remove it any time.</p>
    <p class="hi">आपकी रिकॉर्डिंग सिर्फ़ आपकी क्लास सुनेगी, और सिर्फ़ टीचर के अप्रूव करने के बाद।</p>
    <div class="row actions"><button class="ok" data-act="consent">I agree</button><button data-act="recCancel">Not now</button></div></section>`;
  if (R.phase === 'ready') return `${title}<section class="card center">
    ${R.msg ? `<div class="check mistake">${esc(R.msg)}</div>` : ''}
    <p>Explain <b>${esc(topicName(R.a.topic))}</b> as you would to a friend. Hindi, Punjabi, English or a mix — all fine.</p>
    <button class="mic big" data-act="recStart" aria-label="Start recording">${MIC_SVG}</button>
    <div class="mic-label">Tap to start<small class="hi">शुरू करने के लिए दबाओ</small></div>${said()}</section>`;
  if (R.phase === 'recording') return `${title}<section class="card center">
    <div class="progress"><div id="rec-progress"></div></div><div id="rec-time" class="muted">0s / ${R.a.seconds}s</div>
    <div class="pulse" id="rec-level"></div>
    <div id="rec-noise" class="banner warn" hidden>Bahut shor hai. Shaant jagah try karo.</div>
    <p class="live" id="rec-live">Bolna shuru karo…</p>
    <button class="stop" data-act="recStop">■ Stop</button></section>`;
  if (R.phase === 'checking' || R.phase === 'saving') return `${title}<section class="card center"><p class="muted">${R.phase === 'saving' ? 'Submitting…' : 'One moment…'}</p></section>`;
  // review
  const res = R.result;
  return `${title}<section class="card">
    <h2>Your recording <small class="hi">आपकी रिकॉर्डिंग</small></h2>
    <div class="row actions"><button data-act="playMine">▶ Play back</button><span class="muted">${Math.round(res.durationSec)}s</span></div>
    ${R.typed
      ? `<form data-form="typedTranscript"><p class="muted">Transcript nahi bana. Ek line mein likho tumne kya samjhaya:</p><textarea name="t" rows="3" required></textarea><button class="ok">Submit</button></form>`
      : `<p class="transcript">${esc(res.transcript)}</p>
         <div class="row actions"><button class="ok" data-act="recSubmit">Submit</button><button data-act="recRedo">Record again</button></div>
         ${micBlock('recconfirm', 'Say submit or dobara', 'सबमिट या दोबारा बोलो')}`}
    ${said()}</section>`;
}

function render() {
  const app = $('#app');
  if (!S.data) { app.innerHTML = '<p class="muted center">Loading…</p>'; return; }
  if (!S.me) app.innerHTML = viewLogin();
  else if (S.rec) app.innerHTML = viewRecord();
  else app.innerHTML = S.me.role === 'teacher' ? viewTeacher() : viewStudent();
}

// ---------- events ----------
const ACT = {
  login: id => { S.me = user(id); local.set('bsb.me', id); S.flow = S.learn = S.rec = S.insights = null; S.said = ''; render(); window.scrollTo(0, 0); },
  logout: () => { Voice.stopAll(); S.me = null; local.set('bsb.me', null); S.flow = S.learn = S.rec = null; render(); },
  reset: async () => { await api('/api/reset', {}); S.me = null; local.set('bsb.me', null); S.flow = S.learn = S.rec = S.insights = null; await refresh(); render(); toast('Demo data reset.'); },
  mic: id => listenFor(id),
  play: id => Voice.play(S.data.recordings.find(r => r.id === id)),
  approve: id => { const r = S.data.recordings.find(x => x.id === id); return doReview(id, 'approve', '', user(r.studentId).name); },
  assignYes: () => sendAssignment(),
  flowCancel: () => { S.flow = null; render(); },
  chooseOpt: studentId => { const { p } = S.flow; const o = p.options.find(x => x.studentId === studentId); S.flow = null; return doReview(o.recordingId, p.decision, p.comment, o.name); },
  insights: () => showInsights(true),
  learnTopic: topic => startLearning({ topic }),
  playLearn: i => playLearn(Number(i)),
  record: id => openRecorder(id),
  teacherNote: id => { const r = S.data.recordings.find(x => x.id === id); return say(`Teacher ka note: ${r.teacherComment}`); },
  consent: async () => { await api('/api/consent', { userId: S.me.id }); await refresh(); S.rec.phase = 'ready'; render(); },
  recStart: () => startRecording(),
  recStop: () => stopRecording(),
  recSubmit: () => submitRecording(),
  recRedo: () => { S.rec.phase = 'ready'; S.rec.msg = ''; render(); },
  recCancel: async () => { if (S.rec && S.rec.ctrl && S.rec.phase === 'recording') await S.rec.ctrl.stop(); S.rec = null; render(); },
  playMine: () => { Voice.stopAll(); const a = new Audio(URL.createObjectURL(S.rec.result.blob)); a.play().catch(() => toast('Playback not supported here.')); },
};
document.addEventListener('click', async e => {
  const b = e.target.closest('[data-act]');
  if (!b) return;
  e.preventDefault();
  try { await ACT[b.dataset.act](b.dataset.id, b); } catch (err) { toast(err.message || 'Kuch gadbad hui.'); }
});
document.addEventListener('submit', async e => {
  const f = e.target.closest('form[data-form]');
  if (!f) return;
  e.preventDefault();
  const fd = new FormData(f);
  try {
    if (f.dataset.form === 'type') { const t = String(fd.get('t') || '').trim(); if (t) await runHandler(f.dataset.id, t); }
    else if (f.dataset.form === 'reject') { const r = S.data.recordings.find(x => x.id === f.dataset.id); await doReview(r.id, 'reject', String(fd.get('c') || ''), user(r.studentId).name); }
    else if (f.dataset.form === 'typedTranscript') await submitRecording(String(fd.get('t') || ''));
  } catch (err) { toast(err.message || 'Kuch gadbad hui.'); }
});

(async function init() {
  render();
  try {
    [S.config] = await Promise.all([api('/api/config'), refresh()]);
    const saved = local.get('bsb.me');
    if (saved) S.me = S.data.users.find(u => u.id === saved) || null;
  } catch (e) { toast('Server se connect nahi hua: ' + e.message); }
  render();
})();
