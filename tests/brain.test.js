'use strict';
const test = require('node:test');
const assert = require('node:assert');
const brain = require('../lib/brain');
const seed = require('../lib/seed');
const { toRoman, norm } = require('../lib/translit');

test('Devanagari and Gurmukhi become Roman script', () => {
  assert.strictEqual(toRoman('नमक'), 'namak');
  assert.strictEqual(norm('ज़रूरत नहीं'), 'zarurat nahin');
  assert.strictEqual(norm('अमन'), 'aman');
  assert.strictEqual(norm('ਅਮਰ'), 'amar');
});

test('teacher assignment in Hinglish', () => {
  const p = brain.parse('teacher', 'Aaj recursion padhaya, sab kal tak ek minute mein explain karke record karo', seed());
  assert.strictEqual(p.intent, 'assign');
  assert.strictEqual(p.topic, 'recursion');
  assert.strictEqual(p.seconds, 60);
  assert.strictEqual(p.dueLabel, 'kal');
});

test('accented and Devanagari topic names are understood', () => {
  assert.strictEqual(brain.parse('teacher', 'aaj rikarsan padhaya', seed()).topic, 'recursion');
  assert.strictEqual(brain.parse('teacher', 'आज रिकर्शन पढ़ाया, सब कल तक दो मिनट में रिकॉर्ड करो', seed()).seconds, 120);
  assert.strictEqual(brain.parse('student', 'mujhe stak samajh nahi aaya', seed()).topic, 'stack');
});

test('similar names make the app ask instead of guess', () => {
  const p = brain.parse('teacher', 'Aman wala approve karo', seed());
  assert.strictEqual(p.intent, 'choose');
  assert.deepStrictEqual(p.options.map(o => o.name).sort(), ['Aman', 'Amar']);
  assert.match(p.say, /Aman bola ya Amar bola|Amar bola ya Aman bola/);
});

test('reject with a spoken comment', () => {
  const p = brain.parse('teacher', 'Priya wala reject, base case galat hai', seed());
  assert.strictEqual(p.intent, 'review');
  assert.strictEqual(p.decision, 'reject');
  assert.strictEqual(p.recordingId, 'r10');
  assert.strictEqual(p.comment, 'base case galat hai');
});

test('choosing a name from the options', () => {
  const options = [{ studentId: 's1', name: 'Aman' }, { studentId: 's2', name: 'Amar' }];
  assert.strictEqual(brain.parse('teacher', 'Amar', seed(), { expect: 'choose', options }).studentId, 's2');
  assert.strictEqual(brain.parse('teacher', 'अमन', seed(), { expect: 'choose', options }).studentId, 's1');
});

test('yes / no and submit / redo', () => {
  assert.strictEqual(brain.parse('teacher', 'haan bhejo', seed(), { expect: 'yesno' }).intent, 'yes');
  assert.strictEqual(brain.parse('teacher', 'nahi', seed(), { expect: 'yesno' }).intent, 'no');
  assert.strictEqual(brain.parse('student', 'submit karo', seed(), { expect: 'submit' }).intent, 'submit');
  assert.strictEqual(brain.parse('student', 'dobara record karna hai', seed(), { expect: 'submit' }).intent, 'redo');
});

test('explanation check catches the base case mistake but not correct answers', () => {
  const db = seed();
  for (const r of db.recordings.filter(r => r.status === 'approved')) {
    assert.strictEqual(brain.check(r.topic, r.transcript).verdict, 'ok', r.id);
  }
  assert.strictEqual(brain.check('recursion', db.recordings.find(r => r.id === 'r10').transcript).verdict, 'mistake');
  assert.strictEqual(brain.check('recursion', db.recordings.find(r => r.id === 'r11').transcript).verdict, 'ok');
  assert.strictEqual(brain.check('stack', 'aaj mausam bahut achha hai aur hum sab picnic pe ja rahe hain').verdict, 'offtopic');
  assert.strictEqual(brain.check('recursion', 'bas function').verdict, 'short');
});

test('follow-up answers and the safe fallback', () => {
  assert.strictEqual(brain.followup('recursion', 'Base case kyun zaroori hai?').label, 'base case');
  assert.strictEqual(brain.followup('stack', 'stack aur queue mein kya farak hai').label, 'stack vs queue');
  assert.strictEqual(brain.followup('recursion', 'mess mein aaj khana kya hai').answer, brain.UNSURE);
});

test('explanations in the student\'s own language come first', () => {
  const db = seed();
  const amar = db.users.find(u => u.id === 's2'); // Punjabi-Hindi, beginner
  assert.strictEqual(brain.rank(db, amar, 'recursion')[0].studentId, 's5'); // Simran, Punjabi-Hindi
  const rohit = db.users.find(u => u.id === 's6'); // Hindi
  assert.strictEqual(brain.rank(db, rohit, 'recursion')[0].studentId, 's1'); // Aman, Hinglish
});

test('teacher insights name the hardest topic', () => {
  const i = brain.insights(seed());
  assert.strictEqual(i.topics[0].topic, 'recursion');
  assert.match(i.say, /Recursion sabse mushkil laga/);
  assert.match(i.say, /base case/);
});
