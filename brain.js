'use strict';
// Built-in "demo brain": understands spoken Hinglish/Hindi/Punjabi commands with rules,
// checks explanations for known misconceptions, and answers common follow-up questions.
// It needs no API key. When a key is set, lib/llm.js uses a real model for checks and answers.

const { norm } = require('./translit');

const UNSURE = 'Yeh apne teacher se confirm kar lo.';
const DAY = 24 * 60 * 60 * 1000;

// Keyword lists. A trailing * means "starts with". Everything is matched on norm() text,
// so Devanagari/Gurmukhi output from the recogniser works too ("रिकर्शन" -> "rikarshan").
function compile(list) {
  return list.map(k => {
    const stem = k.endsWith('*');
    const w = norm(stem ? k.slice(0, -1) : k);
    return new RegExp('(^| )' + w + (stem ? '' : '( |$)'));
  });
}
const has = (t, kws) => kws.some(re => re.test(t));

const TOPICS = {
  recursion: { name: 'Recursion', kw: compile(['recursion', 'recurs*', 'rikars*', 'rekars*', 'rikurs*', 'rekurs*', 'rikarsh*']) },
  stack: { name: 'Stack', kw: compile(['stack', 'stak', 'staik', 'istak', 'stek', 'istaik']) },
  queue: { name: 'Queue', kw: compile(['queue', 'kyu', 'que', 'kiu', 'kyuu']) },
  'linked-list': { name: 'Linked List', kw: compile(['linked list', 'link list', 'linkd list', 'linklist', 'linked*', 'lingd list']) },
};
const topicName = k => (TOPICS[k] ? TOPICS[k].name : k);

const KW = {
  approve: compile(['approve*', 'aprov*', 'apruv*', 'aprub*', 'ok kar*', 'pas kar*', 'manjur*', 'accept*', 'sahi hai']),
  reject: compile(['reject*', 'rijek*', 'rijaik*', 'riject*', 'galat*', 'ghalat*', 'fail kar*', 'nahi chaleg*', 'rad kar*']),
  insights: compile(['mushkil*', 'muskil*', 'difficult*', 'insight*', 'summary', 'samari', 'report', 'atk*', 'atak*', 'problem kya']),
  learn: compile(['samajh nahi', 'samjh nahi', 'samaj nahi', 'nahi aya', 'nahi samjh*', 'samjhao', 'samjha do', 'doubt*', 'daut*', 'confus*', 'explain kar*', 'sunao', 'padhao', 'kya hota', 'what is']),
  yes: compile(['han', 'ha', 'haan', 'yes', 'ji', 'bhejo', 'bhej do', 'thik', 'theek', 'sahi', 'okay', 'ok', 'kar do', 'sunao', 'suna do', 'zarur', 'jarur', 'bilkul', 'sure', 'chalo', 'sunna hai', 'suno']),
  no: compile(['nahi*', 'na', 'no', 'mat', 'cancel', 'ruko', 'rehne do', 'rahne do']),
  submit: compile(['submit*', 'sabmit*', 'bhej*', 'jama*', 'done', 'ho gaya', 'thik hai', 'theek hai', 'ok', 'okay']),
  redo: compile(['dobara', 'dubara', 'phir se', 'fir se', 'again', 're record', 'rerecord', 'ek bar aur', 'naya', 'nahi']),
};

function detectTopic(t) {
  for (const [key, topic] of Object.entries(TOPICS)) if (has(t, topic.kw)) return key;
  return null;
}

function lev(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
  }
  return d[a.length][b.length];
}

// ---------- spoken numbers and dates ----------
const NUM = { ek: 1, do: 2, tin: 3, char: 4, panch: 5, das: 10, adha: 0.5, half: 0.5, one: 1, two: 2 };
function parseSeconds(t) {
  const m = t.match(/(\d+(?:\.\d+)?|ek|do|tin|char|panch|das|adha|half|one|two) ?(min|mint|minat|minit|minut)\w*/);
  if (m) return clamp(Math.round((isNaN(m[1]) ? NUM[m[1]] : Number(m[1])) * 60), 20, 300);
  const s = t.match(/(\d+) ?(sec|sek|second)\w*/);
  if (s) return clamp(Number(s[1]), 20, 300);
  return 60;
}
function parseDue(t) {
  const word = w => new RegExp('(^| )(' + w + ')( |$)').test(t);
  let days = 1;
  if (word('parso|parson|parsu')) days = 2;
  else if (word('kal|tomorrow')) days = 1;
  else if (word('aj|today|abhi')) days = 0;
  else if (/(^| )(hafte|week|saptah)/.test(t)) days = 7;
  else { const m = t.match(/(\d+) ?din/); if (m) days = Number(m[1]); }
  const dueLabel = days === 0 ? 'aaj' : days === 1 ? 'kal' : days === 2 ? 'parso' : `${days} din mein`;
  return { dueInDays: days, dueLabel };
}
const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));
const minLabel = s => (s % 60 === 0 ? `${s / 60} minute` : `${s} second`);

// ---------- command parsing ----------
function yesNo(t) {
  if (has(t, KW.no) && !has(t, compile(['nahi to', 'nahi tan']))) return 'no';
  if (has(t, KW.yes)) return 'yes';
  return 'unknown';
}

const DROP = new Set(['wala', 'wali', 'vala', 'vali', 'ka', 'ki', 'ko', 'ke', 'da', 'di', 'reject', 'rijekt', 'riject', 'rijaikt',
  'karo', 'kar', 'plis', 'please', 'recording', 'rikording', 'ji', 'sir', 'madam', 'is', 'iska', 'uska']);
function extractComment(t, names) {
  const words = t.split(' ').filter(w => !DROP.has(w) && !names.some(n => w.length >= 3 && lev(w, n) <= 1));
  return words.join(' ').trim();
}

function resolveReview(t, db, decision, topic) {
  const tokens = t.split(' ').filter(w => w.length >= 3);
  const students = db.users.filter(u => u.role === 'student');
  const pending = db.recordings
    .filter(r => r.status === 'pending' && (!topic || r.topic === topic))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const matched = students.filter(s => tokens.some(tok => lev(tok, norm(s.name)) <= 1));
  const comment = decision === 'reject' ? extractComment(t, matched.map(s => norm(s.name))) : '';
  if (!matched.length) return { intent: 'unknown', say: 'Kis student ki recording? Naam bolo, jaise "Aman wala approve karo".' };
  const withPending = matched
    .map(s => ({ s, rec: pending.find(r => r.studentId === s.id) }))
    .filter(m => m.rec);
  if (!withPending.length) return { intent: 'unknown', say: `${matched[0].name} ki koi recording review ke liye pending nahi hai.` };
  // Names one letter apart (Aman / Amar) are easy to mishear, so we ask instead of guessing.
  if (withPending.length > 1) {
    return {
      intent: 'choose', decision, comment,
      options: withPending.map(m => ({ studentId: m.s.id, name: m.s.name, recordingId: m.rec.id })),
      say: `Aapne ${withPending.map(m => m.s.name).join(' bola ya ')} bola?`,
    };
  }
  const { s, rec } = withPending[0];
  return { intent: 'review', decision, comment, recordingId: rec.id, studentId: s.id, studentName: s.name, topicName: topicName(rec.topic) };
}

function parse(role, raw, db, ctx = {}) {
  const t = norm(raw);
  if (!t) return { intent: 'unknown', say: 'Kuch sunai nahi diya, phir se try karo.' };

  if (ctx.expect === 'yesno') return { intent: yesNo(t) };
  if (ctx.expect === 'submit') {
    if (has(t, KW.redo)) return { intent: 'redo' };
    if (has(t, KW.submit) || has(t, KW.yes)) return { intent: 'submit' };
    return { intent: 'unknown' };
  }
  if (ctx.expect === 'choose') {
    const tokens = t.split(' ');
    const opts = (ctx.options || []).map(o => ({ o, d: Math.min(...tokens.map(tok => lev(tok, norm(o.name)))) }));
    opts.sort((a, b) => a.d - b.d);
    if (opts.length && opts[0].d === 0 && (!opts[1] || opts[1].d > 0)) return { intent: 'chosen', studentId: opts[0].o.studentId };
    if (opts.length && opts[0].d <= 1 && (!opts[1] || opts[1].d > 1)) return { intent: 'chosen', studentId: opts[0].o.studentId };
    return { intent: 'unknown' };
  }

  const topic = detectTopic(t);
  if (role === 'teacher') {
    const isReject = has(t, KW.reject);
    const isApprove = !isReject && has(t, KW.approve);
    if (isApprove || isReject) return resolveReview(t, db, isReject ? 'reject' : 'approve', topic);
    if (has(t, KW.insights)) return { intent: 'insights' };
    if (topic) {
      const seconds = parseSeconds(t);
      return { intent: 'assign', topic, topicName: topicName(topic), seconds, minLabel: minLabel(seconds), ...parseDue(t) };
    }
    return { intent: 'unknown', say: 'Samajh nahi aaya. Aise bolo: "Aaj recursion padhaya, sab kal tak ek minute mein record karo", ya "Aman wala approve karo".' };
  }

  if (topic) return { intent: 'learn', topic };
  if (has(t, KW.learn)) return { intent: 'learn', topic: null, say: 'Kaunsa topic? Recursion, stack, queue ya linked list bolo.' };
  return { intent: 'unknown', say: 'Samajh nahi aaya. Aise bolo: "Mujhe recursion samajh nahi aaya".' };
}

// ---------- checking a student's explanation ----------
const CHECKS = {
  recursion: {
    concepts: [
      { label: 'function khud ko call karta hai', kw: compile(['call*', 'khud', 'apne ap', 'ap nu', 'itself', 'self', 'apne ap ko']) },
      { label: 'base case', kw: compile(['base*', 'bes', 'ruk*', 'stop*', 'khatam', 'terminat*']) },
    ],
    mistakes: [
      { re: /(base|bes)( case| kes)?( ki| di| da)?( koi)? (zarurat|jarurat|lod|need) (nahi|nhi|nai|not)/, note: 'base case galat bataya hai. Base case ke bina recursion kabhi nahi rukta.' },
      { re: /(base|bes)( case| kes)? (zaruri|jaruri|important|necesary) (nahi|nhi|nai|not)/, note: 'base case galat bataya hai. Base case ke bina recursion kabhi nahi rukta.' },
      { re: /(khud hi|apne ap|apne ap hi) ruk (ja|jat|jand)/, note: 'recursion apne aap nahi rukta, base case par rukta hai.' },
    ],
  },
  stack: {
    concepts: [
      { label: 'LIFO (last in, first out)', kw: compile(['lifo', 'last in', 'last*', 'sabse upar', 'upar wal*', 'baad ch', 'bad ch', 'top*', 'akhir*', 'sab ton bad']) },
      { label: 'push aur pop', kw: compile(['push*', 'pus', 'pop*', 'dal*', 'nikal*', 'rakh*', 'chuk*']) },
    ],
    mistakes: [
      { re: /stack.{0,40}(fifo|first in first out)/, note: 'Stack LIFO hota hai (jo last mein daala, woh pehle nikalta hai), FIFO nahi.' },
    ],
  },
  queue: {
    concepts: [
      { label: 'FIFO (first in, first out)', kw: compile(['fifo', 'first in', 'pehle*', 'pehla', 'pehlan', 'line', 'katar']) },
      { label: 'enqueue/dequeue (rear aur front)', kw: compile(['enqueu*', 'dequeu*', 'front', 'rear', 'age*', 'agge', 'pichhe', 'piche', 'pichon', 'insert*', 'delete*']) },
    ],
    mistakes: [
      { re: /(queue|kyu|que).{0,40}(lifo|last in first out)/, note: 'Queue FIFO hoti hai (jo pehle aaya, woh pehle jaata hai), LIFO nahi.' },
    ],
  },
  'linked-list': {
    concepts: [
      { label: 'node', kw: compile(['node*', 'nod', 'dabba', 'dabe', 'dibba']) },
      { label: 'pointer / next ka address', kw: compile(['pointer*', 'pointr*', 'address*', 'adres*', 'next', 'agla', 'agle', 'agl*', 'link*', 'jud*', 'joint*']) },
    ],
    mistakes: [
      { re: /(contiguous|continuous|lagatar|ek sath|ikathe hunde ne).{0,25}memory/, note: 'linked list ke nodes memory mein ek saath (contiguous) nahi hote, pointer se jude hote hain.' },
    ],
  },
};

function check(topic, raw) {
  const t = norm(raw);
  const words = t ? t.split(' ').length : 0;
  if (words < 8) return { verdict: 'short', note: 'Explanation bahut chhota hai, thoda detail mein bolo.' };
  const c = CHECKS[topic];
  if (!c) return { verdict: 'ok', note: 'Looks correct' };
  for (const m of c.mistakes) if (m.re.test(t)) return { verdict: 'mistake', note: 'Possible mistake: ' + m.note };
  const hits = c.concepts.filter(x => has(t, x.kw));
  if (!hits.length && !has(t, TOPICS[topic].kw)) return { verdict: 'offtopic', note: 'Topic se match nahi karta.' };
  const missing = c.concepts.filter(x => !has(t, x.kw));
  if (missing.length) return { verdict: 'gap', note: `Possible gap: ${missing.map(m => m.label).join(', ')} ka zikr nahi hai.` };
  return { verdict: 'ok', note: 'Looks correct' };
}

// ---------- follow-up questions ----------
const FAQ = {
  recursion: [
    { label: 'base case', kw: ['base*', 'bes', 'ruk*', 'stop*', 'khatam'], a: 'Base case woh jagah hai jahan recursion rukta hai. Agar base case nahi hoga toh function khud ko baar baar call karta rahega, memory bharti jayegi aur stack overflow error aa jayega. Factorial mein n equal to 1 pe ruk jaate hain, wahi base case hai.' },
    { label: 'stack overflow', kw: ['overflow*', 'ovarflo*', 'crash*', 'error*'], a: 'Har function call memory ke call stack mein jagah leti hai. Bahut zyada calls ho jaayein, jaise base case na ho, toh stack bhar jaata hai. Isi ko stack overflow kehte hain.' },
    { label: 'recursion vs loop', kw: ['loop*', 'lup', 'iteration*', 'for', 'while', 'farak', 'fark', 'difference', 'antar'], a: 'Jo kaam recursion se hota hai, woh loop se bhi ho sakta hai. Recursion code ko chhota aur saaf banata hai, jaise tree traversal mein, par loop memory kam leta hai. Simple counting ke liye loop, tree ya divide and conquer ke liye recursion.' },
    { label: 'call stack', kw: ['memory', 'call stack', 'kaise chal*', 'kaise kam*', 'trace', 'dry run', 'wapas*', 'return*'], a: 'Har call apne variables ke saath stack par rakhi jaati hai. Base case pe pahunchne ke baad calls ulte order mein return hoti hain, aur har call apna answer jod ke upar wali call ko deti hai.' },
  ],
  stack: [
    { label: 'push aur pop', kw: ['push*', 'pop*', 'dal*', 'nikal*'], a: 'Push matlab stack ke top par naya element daalna, pop matlab top wala element nikaalna. Dono kaam sirf top se hote hain, isliye dono O(1) time lete hain.' },
    { label: 'overflow aur underflow', kw: ['overflow*', 'underflow*', 'full', 'khali', 'empty'], a: 'Stack poora bhara ho aur push karo toh overflow hota hai. Stack khaali ho aur pop karo toh underflow hota hai. Isliye push se pehle full aur pop se pehle empty check karte hain.' },
    { label: 'stack ka use', kw: ['use*', 'kaha*', 'kahan', 'application*', 'kam at*', 'example*', 'real life'], a: 'Stack har jagah hai: editor ka undo, browser ka back button, function calls, aur brackets check karna. Jahan last wala kaam sabse pehle chahiye, wahan stack lagta hai.' },
    { label: 'stack vs queue', kw: ['queue', 'kyu', 'farak', 'fark', 'difference', 'antar'], a: 'Stack LIFO hai, jo last mein aaya woh pehle jaata hai, jaise plates ka dher. Queue FIFO hai, jo pehle aaya woh pehle jaata hai, jaise ticket ki line.' },
  ],
  queue: [
    { label: 'enqueue aur dequeue', kw: ['enqueu*', 'dequeu*', 'insert*', 'delete*', 'dal*', 'nikal*', 'front', 'rear'], a: 'Enqueue matlab rear yaani peeche se element daalna, dequeue matlab front yaani aage se nikaalna. Isi se jo pehle aaya woh pehle jaata hai.' },
    { label: 'circular queue', kw: ['circular*', 'sarkular*', 'gol', 'jagah', 'space', 'waste'], a: 'Simple array queue mein aage ki jagah khaali hone par bhi use nahi hoti. Circular queue mein rear end ke baad wapas shuru se jagah use hoti hai, isliye jagah waste nahi hoti.' },
    { label: 'queue ka use', kw: ['use*', 'kaha*', 'kahan', 'application*', 'example*', 'real life', 'printer'], a: 'Printer ke jobs, CPU scheduling, call centre ki waiting line, BFS traversal, sab queue se chalte hain. Jahan pehle aane wale ko pehle service deni ho, wahan queue.' },
    { label: 'stack vs queue', kw: ['stack', 'stak', 'farak', 'fark', 'difference', 'antar'], a: 'Queue FIFO hai, jo pehle aaya woh pehle jaata hai. Stack LIFO hai, jo last mein aaya woh pehle jaata hai.' },
  ],
  'linked-list': [
    { label: 'linked list vs array', kw: ['array*', 'arey', 'are', 'farak', 'fark', 'difference', 'antar', 'better', 'behtar'], a: 'Array mein elements memory mein ek ke baad ek hote hain aur index se seedha mil jaate hain. Linked list mein nodes kahin bhi ho sakte hain aur pointer se jude hote hain. Beech mein insert ya delete linked list mein aasaan hai, par kisi element tak pahunchne ke liye shuru se chalna padta hai.' },
    { label: 'pointer aur null', kw: ['pointer*', 'null', 'nul', 'last node', 'address*', 'next'], a: 'Har node mein agle node ka address hota hai, usi ko pointer ya next kehte hain. Last node ke baad koi node nahi, isliye uska next NULL hota hai. Isi se pata chalta hai list khatam ho gayi.' },
    { label: 'types of linked list', kw: ['type*', 'doubly', 'dabli', 'circular*', 'kitne', 'prakar'], a: 'Singly linked list mein sirf agle node ka pointer hota hai. Doubly mein agle aur pichhle dono ka. Circular mein last node wapas first node ko point karta hai.' },
    { label: 'insert aur delete', kw: ['insert*', 'delete*', 'jod*', 'hata*', 'add*', 'remove*'], a: 'Naya node jodne ke liye bas pointers badalne padte hain: naye node ka next agle node par, aur pichhle node ka next naye node par. Delete mein pichhle node ka next, hatne wale node ke agle par kar dete hain.' },
  ],
};
for (const list of Object.values(FAQ)) for (const f of list) f.re = compile(f.kw);

function followup(topic, raw) {
  const t = norm(raw);
  let best = null, bestScore = 0;
  for (const f of FAQ[topic] || []) {
    const score = f.re.filter(re => re.test(t)).length;
    if (score > bestScore) { best = f; bestScore = score; }
  }
  return best ? { answer: best.a, label: best.label } : { answer: UNSURE, label: 'other' };
}

// ---------- learning: rank explanations for one student ----------
const FAMILY = { Hindi: 'hi', Hinglish: 'hi', 'Punjabi-Hindi': 'pa', Punjabi: 'pa', English: 'en' };
const LEVEL = { beginner: 0, average: 1, strong: 2 };

function rank(db, student, topic) {
  const users = Object.fromEntries(db.users.map(u => [u.id, u]));
  return db.recordings
    .filter(r => r.status === 'approved' && r.topic === topic && r.studentId !== student.id)
    .map(r => {
      const author = users[r.studentId] || {};
      let score = r.language === student.language ? 3 : FAMILY[r.language] === FAMILY[student.language] ? 2 : 0;
      const gap = (LEVEL[author.level] ?? 1) - (LEVEL[student.level] ?? 1);
      if (gap === 0 || gap === 1) score += 1; // a classmate at your level, or one step ahead
      score += Math.min((r.listens || []).length, 10) / 10;
      return { ...r, authorName: author.name, authorLevel: author.level, score };
    })
    .sort((a, b) => b.score - a.score);
}

function learnSay(topic, list) {
  if (!list.length) return `${topicName(topic)} ka abhi koi approved explanation nahi hai. Teacher ko bata do, woh assignment de denge.`;
  const n = list.length === 1 ? 'ek explanation hai' : `${list.length} explanation hain`;
  return `${topicName(topic)} ke ${n}. Pehla ${list[0].authorName} ka hai, ${list[0].language} mein. Sunoge?`;
}

// ---------- teacher insights ----------
function insights(db, now = Date.now()) {
  const recent = db.doubts.filter(d => now - new Date(d.at).getTime() <= 7 * DAY);
  const by = {};
  for (const d of recent) {
    const x = by[d.topic] || (by[d.topic] = { topic: d.topic, name: topicName(d.topic), doubts: 0, students: new Set(), labels: {} });
    x.doubts++;
    x.students.add(d.studentId);
    if (d.label && !['other', 'stuck'].includes(d.label)) x.labels[d.label] = (x.labels[d.label] || 0) + 1;
  }
  const topics = Object.values(by)
    .map(x => ({ topic: x.topic, name: x.name, doubts: x.doubts, students: x.students.size, top: Object.entries(x.labels).sort((a, b) => b[1] - a[1])[0]?.[0] || null }))
    .sort((a, b) => b.students - a.students || b.doubts - a.doubts);
  const pending = db.recordings.filter(r => r.status === 'pending').length;
  let say;
  if (!topics.length) say = 'Is hafte abhi tak koi doubt nahi aaya.';
  else {
    const t0 = topics[0];
    say = `Is hafte ${t0.name} sabse mushkil laga: ${t0.students} students atke aur ${t0.doubts} sawal pooche${t0.top ? `, zyada sawal ${t0.top} pe the` : ''}.`;
    if (topics[1]) say += ` Uske baad ${topics[1].name}, ${topics[1].students} students.`;
  }
  if (pending) say += ` ${pending} recording${pending > 1 ? 's' : ''} aapke review ke liye pending ${pending > 1 ? 'hain' : 'hai'}.`;
  return { say, topics, pending };
}

module.exports = { TOPICS, UNSURE, topicName, detectTopic, parse, check, followup, rank, learnSay, insights, lev, minLabel };
