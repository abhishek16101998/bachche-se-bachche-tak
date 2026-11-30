'use strict';
// Speech recognition for hi-IN / pa-IN often returns Devanagari or Gurmukhi.
// Students write Hinglish in Roman script, so we convert to simple Roman text
// ("ज़रूरत नहीं" -> "zaroorat naheen") and keep one script everywhere.

const CONS = {
  'क': 'k', 'ख': 'kh', 'ग': 'g', 'घ': 'gh', 'ङ': 'n', 'च': 'ch', 'छ': 'chh', 'ज': 'j', 'झ': 'jh', 'ञ': 'n',
  'ट': 't', 'ठ': 'th', 'ड': 'd', 'ढ': 'dh', 'ण': 'n', 'त': 't', 'थ': 'th', 'द': 'd', 'ध': 'dh', 'न': 'n',
  'प': 'p', 'फ': 'ph', 'ब': 'b', 'भ': 'bh', 'म': 'm', 'य': 'y', 'र': 'r', 'ल': 'l', 'ळ': 'l', 'व': 'v',
  'श': 'sh', 'ष': 'sh', 'स': 's', 'ह': 'h',
  'क़': 'q', 'ख़': 'kh', 'ग़': 'gh', 'ज़': 'z', 'ड़': 'r', 'ढ़': 'rh', 'फ़': 'f', 'य़': 'y',
};
const NUKTA_FORM = { 'क': 'q', 'ख': 'kh', 'ग': 'gh', 'ज': 'z', 'ड': 'r', 'ढ': 'rh', 'फ': 'f', 'य': 'y' };
const VOWELS = {
  'अ': 'a', 'आ': 'aa', 'इ': 'i', 'ई': 'ee', 'उ': 'u', 'ऊ': 'oo', 'ऋ': 'ri', 'ए': 'e', 'ऐ': 'ai',
  'ओ': 'o', 'औ': 'au', 'ऑ': 'o', 'ऍ': 'e',
};
const MATRAS = {
  'ा': 'aa', 'ि': 'i', 'ी': 'ee', 'ु': 'u', 'ू': 'oo', 'ृ': 'ri', 'े': 'e', 'ै': 'ai', 'ो': 'o', 'ौ': 'au', 'ॉ': 'o', 'ॅ': 'e',
};
const VIRAMA = '्', NUKTA = '़';
const MARKS = { 'ं': 'n', 'ँ': 'n', 'ः': 'h', '।': '.', '॥': '.' };

// Gurmukhi sits exactly 0x100 above Devanagari for almost every letter, so map it across.
function gurmukhiToDevanagari(text) {
  let out = '';
  for (const ch of text) {
    const c = ch.codePointAt(0);
    if (c === 0x0A70) out += 'ं';            // tippi -> anusvara
    else if (c === 0x0A71) continue;         // addak (gemination) -> ignore
    else if (c === 0x0A72 || c === 0x0A73) continue; // bare vowel carriers
    else if (c >= 0x0A01 && c <= 0x0A6F) out += String.fromCodePoint(c - 0x100);
    else out += ch;
  }
  return out;
}

const isIndic = ch => /[ऀ-ॿ]/.test(ch);

function toRoman(input) {
  const text = gurmukhiToDevanagari(String(input || '').normalize('NFC'));
  if (!/[ऀ-ॿ]/.test(text)) return text;
  const chars = [...text];
  let out = '';
  let lettersInWord = 0;
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    if (CONS[ch] !== undefined) {
      let roman = CONS[ch];
      let j = i + 1;
      if (chars[j] === NUKTA) { roman = NUKTA_FORM[ch] || roman; j++; }
      out += roman;
      lettersInWord++;
      const next = chars[j];
      if (MATRAS[next] !== undefined) { out += MATRAS[next]; j++; }
      else if (next === VIRAMA) { j++; }
      else {
        // Inherent 'a'. Hindi drops it at the end of a word ("नमक" -> "namak").
        const after = chars[j];
        const wordEnds = after === undefined || (!isIndic(after) || after === '।');
        const endsWithMark = after && MARKS[after] && after !== '।';
        if (!(wordEnds && lettersInWord > 1) || endsWithMark) out += 'a';
      }
      i = j - 1;
    } else if (VOWELS[ch] !== undefined) { out += VOWELS[ch]; lettersInWord++; }
    else if (MATRAS[ch] !== undefined) { out += MATRAS[ch]; }
    else if (MARKS[ch] !== undefined) { out += MARKS[ch]; }
    else if (ch === VIRAMA || ch === NUKTA) { /* stray mark */ }
    else if (/[०-९]/.test(ch)) { out += String(ch.codePointAt(0) - 0x0966); }
    else { out += ch; if (!isIndic(ch)) lettersInWord = 0; }
  }
  return out;
}

// Loose form used only for matching: lowercase, ASCII, common spelling variants folded.
function norm(input) {
  return toRoman(input)
    .toLowerCase()
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/aa/g, 'a').replace(/ee/g, 'i').replace(/oo/g, 'u')
    .replace(/([a-z])\1+/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

module.exports = { toRoman, norm };
