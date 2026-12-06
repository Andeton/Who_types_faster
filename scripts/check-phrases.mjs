// Checks that the sprint phrase list in index.html and api/phrases.js is the
// same, and that every phrase follows the rules of the mode.
// Run from anywhere:  node scripts/check-phrases.mjs   (exit code 1 on problems)
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const RE = /\/\* PHRASES:BEGIN \*\/([\s\S]*?)\/\* PHRASES:END \*\//;
const problems = [];

function extract(file) {
  const src = readFileSync(join(root, file), "utf8");
  const m = src.match(RE);
  if (!m) { problems.push(`${file}: PHRASES:BEGIN / PHRASES:END markers not found`); return null; }
  try { return JSON.parse(m[1]); }
  catch (e) { problems.push(`${file}: the list between the markers is not valid JSON (${e.message})`); return null; }
}

const page = extract("index.html");
const api = extract("api/phrases.js");

if (page && api && JSON.stringify(page) !== JSON.stringify(api)) {
  problems.push("index.html and api/phrases.js contain different phrase lists");
  for (const lang of new Set([...Object.keys(page), ...Object.keys(api)])) {
    const a = page[lang] || {}, b = api[lang] || {};
    for (const id of new Set([...Object.keys(a), ...Object.keys(b)])) {
      if (a[id] !== b[id]) problems.push(`  ${id}: index.html=${JSON.stringify(a[id])} api=${JSON.stringify(b[id])}`);
    }
  }
}

const list = api || page;
if (list) {
  const seen = new Set();
  const langs = Object.keys(list);
  if (langs.join() !== "en,uk,ru") problems.push(`languages must be en, uk, ru (got ${langs.join(", ")})`);
  for (const lang of langs) {
    const ids = Object.keys(list[lang]);
    if (ids.length < 30 || ids.length > 40) problems.push(`${lang}: ${ids.length} phrases, need 30-40`);
    const lens = [];
    for (const id of ids) {
      const s = list[lang][id];
      if (!new RegExp("^" + lang + "\\d{2,3}$").test(id)) problems.push(`${id}: id must be "${lang}" + number`);
      if (seen.has(id)) problems.push(`${id}: duplicate id`);
      seen.add(id);
      if (typeof s !== "string") { problems.push(`${id}: not a string`); continue; }
      const len = [...s].length;
      lens.push(len);
      if (len < 60 || len > 90) problems.push(`${id}: ${len} characters, need 60-90`);
      if (!/^[\p{Lu}][\p{L} ,]*[\p{L}]\.$/u.test(s)) problems.push(`${id}: only letters, spaces, commas; capital first letter, one full stop at the end`);
      if (/  |,\S| ,/.test(s)) problems.push(`${id}: double space or a comma not followed by a space`);
      if (/[ёЁ'’ʼ`]/.test(s)) problems.push(`${id}: no ё and no apostrophes`);
      if (s !== s.normalize("NFC")) problems.push(`${id}: not NFC`);
      const script = lang === "en" ? /^[A-Za-z ,.]+$/ : /^[А-Яа-яІіЇїЄєҐґ ,.]+$/;
      if (!script.test(s)) problems.push(`${id}: letters must be from the ${lang} alphabet only`);
      if (lang === "uk" && /[ЭэЫыЪъ]/.test(s)) problems.push(`${id}: Russian letter in a Ukrainian phrase`);
      if (lang === "ru" && /[ІіЇїЄєҐґ]/.test(s)) problems.push(`${id}: Ukrainian letter in a Russian phrase`);
    }
    if (lens.length) {
      const avg = lens.reduce((a, b) => a + b, 0) / lens.length;
      console.log(`${lang}: ${ids.length} phrases, length ${Math.min(...lens)}-${Math.max(...lens)}, average ${avg.toFixed(1)}`);
    }
  }
}

if (problems.length) {
  console.error("Phrase check FAILED:\n" + problems.join("\n"));
  process.exit(1);
}
console.log("Phrase lists are identical and valid.");
