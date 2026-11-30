'use strict';
// Voice layer: browser speech recognition, speech synthesis and mic recording.
// No keys and no server needed for any of this.

const Voice = (() => {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  // Background noise level (RMS) above which we warn. Tune on real phones if needed.
  const NOISE_FLOOR = 0.045;

  const langFor = language => ({ Punjabi: 'pa-IN', English: 'en-IN' }[language] || 'hi-IN');
  const ttsLang = language => (language === 'English' ? 'en-IN' : 'hi-IN');

  function percentile(arr, p) {
    if (!arr.length) return 0;
    const s = [...arr].sort((a, b) => a - b);
    return s[Math.min(s.length - 1, Math.floor(p * s.length))];
  }

  // One short utterance: a command or an answer. Resolves { text, confidence }.
  function listen({ lang = 'hi-IN', onInterim, maxMs = 9000 } = {}) {
    return new Promise((resolve, reject) => {
      if (!SR) return reject({ code: 'unsupported' });
      try { window.speechSynthesis && window.speechSynthesis.cancel(); } catch { /* ignore */ }
      const r = new SR();
      r.lang = lang; r.interimResults = true; r.continuous = false; r.maxAlternatives = 1;
      let final = '', interim = '', confidence = 0, done = false;
      const timer = setTimeout(() => { try { r.stop(); } catch { /* ignore */ } }, maxMs);
      r.onresult = e => {
        interim = '';
        for (let i = e.resultIndex; i < e.results.length; i++) {
          const res = e.results[i];
          if (res.isFinal) { final += res[0].transcript + ' '; confidence = res[0].confidence; }
          else interim += res[0].transcript;
        }
        onInterim && onInterim((final + interim).trim());
      };
      r.onerror = e => {
        if (done) return;
        done = true; clearTimeout(timer);
        // Punjabi recognition is not available in every browser: fall back to Hindi.
        if (e.error === 'language-not-supported' && lang !== 'hi-IN') return listen({ lang: 'hi-IN', onInterim, maxMs }).then(resolve, reject);
        reject({ code: e.error });
      };
      r.onend = () => {
        if (done) return;
        done = true; clearTimeout(timer);
        const text = (final || interim).trim();
        text ? resolve({ text, confidence }) : reject({ code: 'no-speech' });
      };
      try { r.start(); } catch { done = true; clearTimeout(timer); reject({ code: 'start-failed' }); }
    });
  }

  let voices = [];
  const loadVoices = () => { try { voices = window.speechSynthesis.getVoices(); } catch { voices = []; } };
  if (window.speechSynthesis) { loadVoices(); window.speechSynthesis.onvoiceschanged = loadVoices; }

  function speak(text, lang = 'hi-IN') {
    return new Promise(resolve => {
      const ss = window.speechSynthesis;
      if (!ss || !text) return resolve();
      try { ss.cancel(); } catch { /* ignore */ }
      const u = new SpeechSynthesisUtterance(text);
      u.lang = lang;
      const v = voices.find(v => v.lang === lang) || voices.find(v => v.lang && v.lang.startsWith(lang.slice(0, 2)))
        || voices.find(v => /-IN$/.test(v.lang));
      if (v) u.voice = v;
      let finished = false;
      const fin = () => { if (!finished) { finished = true; resolve(); } };
      u.onend = fin; u.onerror = fin;
      setTimeout(fin, 2000 + text.length * 95); // some browsers never fire onend
      ss.speak(u);
    });
  }
  const stopSpeaking = () => { try { window.speechSynthesis.cancel(); } catch { /* ignore */ } };

  // Play a recording: real audio if the student recorded it, otherwise read the transcript aloud.
  let current = null;
  function play(rec) {
    stopAll();
    if (rec.audio) {
      return new Promise(resolve => {
        const a = new Audio('/audio/' + rec.audio);
        current = a;
        a.onended = a.onerror = () => { current = null; resolve(); };
        a.play().catch(() => { current = null; resolve(); });
      });
    }
    return speak(rec.transcript, ttsLang(rec.language));
  }
  function stopAll() { stopSpeaking(); if (current) { current.pause(); current = null; } }

  // Long recording with live transcript, level meter and noise warning.
  async function startRecording({ lang = 'hi-IN', maxSeconds = 60, onTick, onLevel, onInterim, onNoise, onMax }) {
    stopAll();
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: false } });
    const mime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg']
      .find(m => window.MediaRecorder && MediaRecorder.isTypeSupported(m)) || '';
    const mr = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
    const chunks = [];
    mr.ondataavailable = e => { if (e.data && e.data.size) chunks.push(e.data); };

    const AC = window.AudioContext || window.webkitAudioContext;
    const ctx = new AC();
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 1024;
    ctx.createMediaStreamSource(stream).connect(analyser);
    const buf = new Float32Array(analyser.fftSize);
    const levels = [];

    let finals = '', interim = '', stopped = false, rec = null, recognitionFailed = false;
    const t0 = performance.now();

    const tick = setInterval(() => {
      analyser.getFloatTimeDomainData(buf);
      let sum = 0;
      for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
      const rms = Math.sqrt(sum / buf.length);
      levels.push(rms);
      onLevel && onLevel(rms);
      const recent = levels.slice(-20); // last 2 seconds
      if (recent.length === 20 && onNoise) onNoise(percentile(recent, 0.1) > NOISE_FLOOR);
      const elapsed = (performance.now() - t0) / 1000;
      onTick && onTick(elapsed);
      if (elapsed >= maxSeconds && onMax) onMax();
    }, 100);

    if (SR) {
      const startRec = () => {
        rec = new SR();
        rec.lang = lang; rec.continuous = true; rec.interimResults = true;
        rec.onresult = e => {
          interim = '';
          for (let i = e.resultIndex; i < e.results.length; i++) {
            if (e.results[i].isFinal) finals += e.results[i][0].transcript + ' ';
            else interim += e.results[i][0].transcript;
          }
          onInterim && onInterim((finals + interim).trim());
        };
        rec.onerror = e => {
          if (e.error === 'language-not-supported' && lang !== 'hi-IN') { lang = 'hi-IN'; return; }
          if (['not-allowed', 'audio-capture', 'service-not-allowed'].includes(e.error)) recognitionFailed = true;
        };
        // Chrome ends recognition after a pause; keep it going until the student stops.
        rec.onend = () => { if (!stopped && !recognitionFailed) { try { startRec(); } catch { /* ignore */ } } };
        try { rec.start(); } catch { recognitionFailed = true; }
      };
      startRec();
    } else recognitionFailed = true;

    mr.start(250);

    let stopPromise = null;
    const stop = () => stopPromise || (stopPromise = new Promise(resolve => {
      stopped = true;
      clearInterval(tick);
      try { rec && rec.stop(); } catch { /* ignore */ }
      mr.onstop = () => {
        stream.getTracks().forEach(t => t.stop());
        try { ctx.close(); } catch { /* ignore */ }
        const durationSec = (performance.now() - t0) / 1000;
        const noisy = levels.length > 20 && percentile(levels, 0.2) > NOISE_FLOOR;
        // Give the recogniser a moment to deliver its last words.
        setTimeout(() => resolve({
          blob: new Blob(chunks, { type: mr.mimeType || mime || 'audio/webm' }),
          transcript: (finals + interim).trim(), durationSec, noisy, recognitionFailed,
        }), 700);
      };
      try { mr.stop(); } catch { mr.onstop(); }
    }));
    return { stop };
  }

  return { supported: !!SR, langFor, ttsLang, listen, speak, play, stopAll, startRecording };
})();
