#!/usr/bin/env node
// Documentation gate: keeps the bilingual docs honest.
//
// The README/CHANGELOG are the only place a user meets this plugin, and they
// are hand-maintained, so they drift — a test suite grows and the "125 cases"
// line stays put, a third UI review note is added and the tree keeps saying
// "two rounds". This script makes those statements checkable instead of
// remembered:
//
//   1. every relative link / image / docs reference resolves on disk
//   2. the EN ↔ ZH pair links each other, from the top of each file
//   3. no Chinese prose leaks into the English files
//   4. test counts and file counts are measured, then compared with the badge,
//      the prose and the repository tree block
//   5. package.json version, the latest git tag and the top CHANGELOG entry agree
//   6. every docs/ note is linked from both READMEs, and the tree block's
//      "N rounds of UI review" matches how many review notes exist
//
// Offline by default (safe for prepublishOnly). `--remote` adds real
// raw.githubusercontent.com HEAD requests for everything linked, so a path that
// exists locally but is not pushed (or contains characters GitHub encodes
// differently) is caught too.

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const REMOTE = process.argv.includes('--remote');
const REMOTE_BASE = 'https://raw.githubusercontent.com/ziyingzhishang/dsh-workspaces/main/';

const failures = [];
const checks = [];
function check(name, fn) {
  const before = failures.length;
  try {
    fn();
  } catch (err) {
    failures.push(`${name}: ${err.message}`);
  }
  checks.push({ name, ok: failures.length === before });
}
const fail = (msg) => {
  throw new Error(msg);
};

const read = (p) => readFileSync(join(ROOT, p), 'utf8');
const rel = (p) => relative(ROOT, p);

const EN = ['README.md', 'CHANGELOG.md'];
const ZH = ['README.zh-CN.md', 'CHANGELOG.zh-CN.md'];
const MARKDOWN = [...EN, ...ZH, ...docsNotes()];

function docsNotes() {
  const dir = join(ROOT, 'docs');
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith('.md'))
    .sort()
    .map((f) => `docs/${f}`);
}

// ---------------------------------------------------------------- 1. links
// Markdown links, HTML href/src, and bare `docs/...` references in the tree block.
const LINK_RE = /!?\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)|<(?:img|a|source)[^>]*?\s(?:src|href)="([^"]+)"/g;

function linksIn(file) {
  const text = read(file);
  const out = [];
  for (const m of text.matchAll(LINK_RE)) {
    const target = m[1] ?? m[2];
    if (!target) continue;
    if (/^(?:https?:|mailto:|tel:|#)/.test(target)) continue;
    out.push({ file, target, line: text.slice(0, m.index).split('\n').length });
  }
  return out;
}

const allLinks = MARKDOWN.flatMap(linksIn);

check('relative links resolve', () => {
  const broken = [];
  for (const { file, target, line } of allLinks) {
    const path = target.split('#')[0];
    if (!path) continue;
    const abs = resolve(ROOT, dirname(file), decodeURIComponent(path));
    if (!existsSync(abs)) broken.push(`${file}:${line} → ${target}`);
  }
  if (broken.length) fail(`${broken.length} broken link(s):\n  ${broken.join('\n  ')}`);
});

check('no links to gitignored build artifacts', () => {
  // docs/img/*.html are intermediates of tools/render-shots.mjs and are in
  // .gitignore; linking them ships a 404 on GitHub.
  const bad = allLinks.filter(({ target }) => /^docs\/img\/.+\.html(?:#.*)?$/.test(target));
  if (bad.length) fail(`linked but gitignored: ${bad.map((b) => `${b.file} → ${b.target}`).join(', ')}`);
});

// ------------------------------------------------------- 2. bilingual pairing
check('bilingual pairs link each other', () => {
  const pairs = [
    ['README.md', 'README.zh-CN.md'],
    ['CHANGELOG.md', 'CHANGELOG.zh-CN.md'],
  ];
  for (const [a, b] of pairs) {
    for (const [from, to] of [
      [a, b],
      [b, a],
    ]) {
      const head = read(from).split('\n').slice(0, 12).join('\n');
      if (!head.includes(`(${to})`)) fail(`${from} does not link ${to} in its first 12 lines`);
    }
  }
});

// ------------------------------------------------------- 3. no CJK in English
check('English files carry no Chinese prose', () => {
  const hits = [];
  for (const file of EN) {
    const text = read(file)
      // links may legitimately point at Chinese-named docs
      .replace(LINK_RE, '')
      // inline code, fenced blocks, HTML comments are not prose either
      .replace(/```[\s\S]*?```/g, '')
      .replace(/`[^`\n]*`/g, '')
      .replace(/<!--[\s\S]*?-->/g, '')
      // naming a language is not prose: "简体中文", "中文 ↔ English" are labels
      .replace(/简体中文|中文|English/gu, '');
    text.split('\n').forEach((line, i) => {
      if (/[\u4e00-\u9fff]/.test(line)) hits.push(`${file}:${i + 1}: ${line.trim().slice(0, 80)}`);
    });
  }
  if (hits.length) fail(`Chinese text in English docs:\n  ${hits.join('\n  ')}`);
});

// --------------------------------------------- 4. measured test / file counts
let measured = null;
function measureTests() {
  if (measured) return measured;
  const files = readdirSync(join(ROOT, 'tests')).filter((f) => f.endsWith('.test.js'));
  let out = '';
  try {
    out = execFileSync(process.execPath, ['--test', ...files.map((f) => `tests/${f}`)], {
      cwd: ROOT,
      encoding: 'utf8',
      env: { ...process.env, DSH_WORKSPACES_GATE: '/nonexistent/probe.on', DSH_WORKSPACES_PROBE: '0' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (err) {
    // node --test exits non-zero on failure but still prints the counts
    out = `${err.stdout ?? ''}${err.stderr ?? ''}`;
    if (!/(?:^|\n)\s*(?:#|ℹ)\s*tests \d+/.test(out)) fail(`could not run the test suite: ${err.message}`);
  }
  // node's reporter prints either TAP ("# tests 12") or the spec reporter
  // ("ℹ tests 12") depending on version and TTY; accept both
  const num = (re) => {
    const m = out.match(re);
    if (!m) fail(`test output has no ${re}`);
    return Number(m[1]);
  };
  measured = {
    cases: num(/(?:^|\n)\s*(?:#|ℹ)\s*tests (\d+)/),
    failing: num(/(?:^|\n)\s*(?:#|ℹ)\s*fail (\d+)/),
    files: files.length,
  };
  if (measured.failing !== 0) fail(`test suite is red (${measured.failing} failing) — fix tests before shipping docs`);
  return measured;
}

check('test badge matches the suite', () => {
  const { cases } = measureTests();
  const badges = MARKDOWN.flatMap((file) =>
    [...read(file).matchAll(/badge\/tests-(\d+)%20passing/g)].map((m) => ({ file, n: Number(m[1]) })),
  );
  if (!badges.length) fail('no tests badge found');
  const wrong = badges.filter((b) => b.n !== cases);
  if (wrong.length) fail(`badge says ${wrong.map((w) => `${w.n} (${w.file})`).join(', ')} but the suite runs ${cases}`);
});

// Only the READMEs state *current* facts. The CHANGELOG is a historical
// record and legitimately quotes numbers that were true when written
// ("both READMEs still claimed 125 cases"), so it is exempt.
const READMES = ['README.md', 'README.zh-CN.md'];

check('prose test counts match the suite', () => {
  const { cases, files } = measureTests();
  const bad = [];
  for (const file of READMES) {
    const text = read(file);
    for (const m of text.matchAll(/(\d+)\s+cases\b|(\d+)\s*项/g)) {
      const n = Number(m[1] ?? m[2]);
      const line = text.slice(0, m.index).split('\n').length;
      // "125 cases" / "125 项" style claims about the suite
      if (n !== cases) bad.push(`${file}:${line} claims ${n}, suite runs ${cases}`);
    }
    for (const m of text.matchAll(/(\d+)\s+node:test files|(\d+)\s*个\s*node:test\s*文件/g)) {
      const n = Number(m[1] ?? m[2]);
      if (n !== files) bad.push(`${file} claims ${n} test files, there are ${files}`);
    }
  }
  if (bad.length) fail(bad.join('\n  '));
});

check('repository tree block counts match', () => {
  const { cases, files } = measureTests();
  // tests/ 20 node:test files, 132 cases
  for (const file of ['README.md', 'README.zh-CN.md']) {
    const line = read(file).split('\n').find((l) => /^\s*tests\//.test(l));
    if (!line) fail(`${file} has no tests/ line in the tree block`);
    const nums = [...line.matchAll(/\d+/g)].map((m) => Number(m[0]));
    if (!nums.includes(files)) fail(`${file} tree says ${nums.join('/')}, expected ${files} files`);
    if (!nums.includes(cases)) fail(`${file} tree says ${nums.join('/')}, expected ${cases} cases`);
  }
});

// ------------------------------------------------------- 5. version three ways
check('version agrees across package.json, git tag and CHANGELOG', () => {
  const pkg = JSON.parse(read('package.json')).version;
  const tag = execFileSync('git', ['tag', '--list', 'v*', '--sort=-v:refname'], { cwd: ROOT, encoding: 'utf8' })
    .split('\n')
    .filter(Boolean)[0];
  if (!tag) fail('no v* git tag found');
  if (tag !== `v${pkg}`) fail(`package.json is ${pkg} but the newest tag is ${tag}`);
  for (const file of ['CHANGELOG.md', 'CHANGELOG.zh-CN.md']) {
    const top = read(file).match(/^## v(\d+\.\d+\.\d+)/m);
    if (!top) fail(`${file} has no "## vX.Y.Z" heading`);
    if (top[1] !== pkg) fail(`${file} leads with v${top[1]}, package.json is ${pkg} (unreleased section?)`);
  }
});

// ---------------------------------------- 6. docs coverage and tree wording
check('every docs/ note is linked from both READMEs', () => {
  const missing = [];
  for (const note of docsNotes()) {
    for (const file of ['README.md', 'README.zh-CN.md']) {
      if (!read(file).includes(`(${note})`)) missing.push(`${file} → ${note}`);
    }
  }
  if (missing.length) fail(`docs note(s) not advertised:\n  ${missing.join('\n  ')}`);
});

check('tree block describes the right number of review notes', () => {
  const rounds = docsNotes().filter((p) => /UI检讨/.test(p)).length;
  const EN_WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six'];
  const ZH_WORDS = ['零', '一', '两', '三', '四', '五', '六'];
  if (rounds >= EN_WORDS.length) fail(`${rounds} review notes — extend the word tables in tools/check-docs.mjs`);
  const wantEn = `${EN_WORDS[rounds]} round${rounds === 1 ? '' : 's'} of UI review`;
  const wantZh = `${ZH_WORDS[rounds]}轮 UI 检讨`;
  const en = read('README.md').split('\n').find((l) => /^\s*docs\//.test(l)) ?? '';
  const zh = read('README.zh-CN.md').split('\n').find((l) => /^\s*docs\//.test(l)) ?? '';
  if (!en.includes(wantEn)) fail(`README.md tree should say "${wantEn}" (found ${rounds} review notes): ${en.trim()}`);
  if (!zh.includes(wantZh)) fail(`README.zh-CN.md tree should say "${wantZh}" (found ${rounds} review notes): ${zh.trim()}`);
});

// ------------------------------------------------------------ 7. remote check
if (REMOTE) {
  const unique = [...new Map(allLinks.map((l) => {
    const abs = resolve(ROOT, dirname(l.file), decodeURIComponent(l.target.split('#')[0]));
    return [rel(abs), rel(abs)];
  })).keys()];
  const results = await Promise.all(
    unique.map(async (path) => {
      const url = REMOTE_BASE + path.split('/').map(encodeURIComponent).join('/');
      try {
        const res = await fetch(url, { method: 'HEAD' });
        return { path, status: res.status };
      } catch (err) {
        return { path, status: `error: ${err.message}` };
      }
    }),
  );
  const bad = results.filter((r) => r.status !== 200);
  checks.push({ name: `remote (${results.length} paths) reachable on GitHub`, ok: bad.length === 0 });
  if (bad.length) failures.push(`not reachable at raw.githubusercontent.com/main: ${bad.map((b) => `${b.path} (${b.status})`).join(', ')}`);
}

// ---------------------------------------------------------------------- report
const pad = Math.max(...checks.map((c) => c.name.length));
for (const c of checks) console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name.padEnd(pad)}`);
if (failures.length) {
  console.error(`\n${failures.length} documentation problem(s):\n`);
  for (const f of failures) console.error(`  ✗ ${f}\n`);
  process.exitCode = 1;
} else {
  console.log(`\nAll good: ${checks.length} checks, ${MARKDOWN.length} markdown files.${REMOTE ? '' : ' (offline; run with --remote to verify GitHub paths)'}`);
}
