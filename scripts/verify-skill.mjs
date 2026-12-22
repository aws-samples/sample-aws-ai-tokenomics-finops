#!/usr/bin/env node
/**
 * Gate for the agent skill in skills/ai-tokenomics-finops/.
 *
 *   1. Drift: the generated references/ and assets/ equal a fresh render from content/, byte for byte,
 *      with no stale or extra file in either directory.
 *   2. Mapping: every runbook question has exactly one evidence spec and every spec is a runbook question;
 *      counts are pinned to the runbook's own markup.
 *   3. SKILL.md: valid Agent Skills frontmatter (name, description), short body, every linked file exists.
 *   4. Public safety: no out-of-scope client, internal host or marker, or alias in any skill file.
 *   5. Example: the committed sample report is exactly what scripts/report.mjs assembles from the committed
 *      sample findings, carries the runbook's CTA and disclaimer, and uses only Level 1 evidence sources.
 */

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { renderSkillFiles, SKILL_DIR, GENERATED_DIRS, RUNBOOK } from './build-skill.mjs';
import { OUT_OF_SCOPE, NEEDLE_RE, ALIAS_RE } from './lib/public-safety.mjs';
import { loadFindings, renderReport } from '../skills/ai-tokenomics-finops/scripts/report.mjs';
import { MAX_LINES } from '../skills/ai-tokenomics-finops/scripts/read.mjs';

// Pinned to the runbook. Change them in the same PR that adds or removes a lever or question.
const EXPECT = { tracks: 2, levers: 28, questions: 74, perTrack: { 'track-1': [11, 35], 'track-2': [17, 39] } };
// Questions per persona tag, per track. Change them in the same PR that retags a question.
const EXPECT_PERSONAS = { 'track-1': { governance: 23, developer: 14, builder: 0 }, 'track-2': { governance: 10, developer: 1, builder: 32 } };
const SAMPLE = { dir: join(SKILL_DIR, 'examples', 'sample-findings'), report: join(SKILL_DIR, 'examples', 'sample-gap-report.md'), date: '2026-11-10', workspace: 'sample-bedrock-app' };

let failed = 0;
const check = (name, ok, detail = '') => {
  if (!ok) failed++;
  console.log(`  ${ok ? '\x1b[32m✓\x1b[0m' : '\x1b[31m✖\x1b[0m'} ${name}${detail ? `\x1b[2m — ${detail}\x1b[0m` : ''}`);
};
const walk = (d) => (existsSync(d) ? readdirSync(d).flatMap((n) => (statSync(join(d, n)).isDirectory() ? walk(join(d, n)) : [join(d, n)])) : []);
const rel = (p) => relative(SKILL_DIR, p).split(sep).join('/');

console.log('\n\x1b[1mverify-skill\x1b[0m — agent skill gate');

// 1 + 2. Render (throws on an unmapped question, orphan spec or invalid spec) and compare.
let rendered;
try { rendered = renderSkillFiles(); } catch (e) { check('evidence specs map 1:1 to runbook questions', false, e.message); process.exit(1); }
const { model, files } = rendered;
check('evidence specs map 1:1 to runbook questions (no orphan, no unmapped)', true);

const levers = model.tracks.flatMap((t) => t.levers);
const questions = levers.flatMap((l) => l.questions);
const html = readFileSync(RUNBOOK, 'utf8');
check(`${EXPECT.tracks} tracks`, model.tracks.length === EXPECT.tracks, `${model.tracks.length}`);
check(`${EXPECT.levers} levers`, levers.length === EXPECT.levers, `${levers.length}`);
check(`${EXPECT.questions} questions`, questions.length === EXPECT.questions, `${questions.length}`);
check('question count equals the runbook markup', questions.length === (html.match(/class="assess-q"/g) || []).length);
check('lever count equals the runbook markup', levers.length === (html.match(/<div class="assess" /g) || []).length);
for (const t of model.tracks) {
  const [l, q] = EXPECT.perTrack[t.id] || [];
  const tq = t.levers.reduce((n, x) => n + x.questions.length, 0);
  check(`${t.id}: ${l} levers, ${q} questions`, t.levers.length === l && tq === q, `${t.levers.length}, ${tq}`);
}
// Persona tags: skill-model.mjs already throws on a missing, empty, repeated or unknown tag, or ai-pm-leader used
// as one, so reaching here means every tag is valid. These pin the totals and the generated per-persona lists.
check('every question carries 1 to 3 valid persona tags, never ai-pm-leader', questions.every((q) => q.personas.length >= 1 && q.personas.length <= 3 && !q.personas.includes('ai-pm-leader')),
  `${questions.length} questions`);
check('the persona list starts with ai-pm-leader', model.personas[0]?.id === 'ai-pm-leader', model.personas.map((p) => p.id).join(', '));
for (const t of model.tracks) {
  const got = Object.fromEntries(model.personas.slice(1).map((p) => [p.id, t.levers.flatMap((l) => l.questions).filter((q) => q.personas.includes(p.id)).length]));
  check(`${t.id}: persona totals`, JSON.stringify(got) === JSON.stringify(EXPECT_PERSONAS[t.id]), JSON.stringify(got));
  const index = files[`references/${t.id}/index.md`] || '';
  check(`${t.id}: the index lists questions by persona`, model.personas.slice(1).every((p) => index.includes(`- \`${p.id}\` (${p.label}), ${got[p.id]}`)));
  check(`${t.id}: the index names the levers each persona can skip`, model.personas.slice(1).every((p) => t.levers.filter((l) => !l.questions.some((q) => q.personas.includes(p.id)))
    .every((l) => got[p.id] === 0 || index.split('\n').find((x) => x.startsWith(`- \`${p.id}\``)).includes(`\`${l.anchor}\``))));
}
const assets = JSON.parse(files['assets/assessment.json']);
const assetKeys = assets.tracks.flatMap((t) => t.levers.flatMap((l) => l.questions.map((q) => q.key)));
check('every check in assets/assessment.json is one runbook question ID', JSON.stringify(assetKeys) === JSON.stringify(questions.map((q) => q.key)), `${assetKeys.length} checks`);
check('every lever file names exactly its own question IDs', model.tracks.every((t) => t.levers.every((l) => {
  const body = files[`references/${t.id}/${l.anchor}.md`] || '';
  const ids = [...body.matchAll(/^## `([^`]+)`/gm)].map((m) => m[1]);
  return JSON.stringify(ids) === JSON.stringify(l.questions.map((q) => q.key));
})));
check('every lever has its citations file, and the lever file carries none', model.tracks.every((t) => t.levers.every((l) => {
  const cites = files[`references/${t.id}/citations/${l.anchor}.md`] || '';
  const lever = files[`references/${t.id}/${l.anchor}.md`] || '';
  return l.citations.every((c) => cites.includes(c.url)) && !/^- \[\d+\] /m.test(lever);
})), `${levers.length} citation files`);

const drift = [];
for (const [p, body] of Object.entries(files)) {
  const f = join(SKILL_DIR, p);
  if (!existsSync(f)) drift.push(`missing ${p}`);
  else if (readFileSync(f, 'utf8') !== body) drift.push(`stale ${p}`);
}
for (const d of GENERATED_DIRS) for (const f of walk(join(SKILL_DIR, d))) if (!(rel(f) in files)) drift.push(`not generated ${rel(f)}`);
check('generated references and assets match the runbook', drift.length === 0, drift.length ? `${drift.join(', ')} (run npm run build:skill)` : `${Object.keys(files).length} files`);

// 3. SKILL.md frontmatter and links.
const skill = readFileSync(join(SKILL_DIR, 'SKILL.md'), 'utf8');
const fm = (skill.match(/^---\n([\s\S]*?)\n---\n/) || [])[1];
const field = (k) => ((fm || '').match(new RegExp(`^${k}:\\s*(.+)$`, 'm')) || [])[1]?.trim();
const name = field('name'), desc = field('description');
check('SKILL.md has YAML frontmatter', !!fm);
check('name is valid and matches the folder', !!name && /^[a-z0-9]+(-[a-z0-9]+)*$/.test(name) && name.length <= 64 && name === 'ai-tokenomics-finops', name);
check('description is 1-1024 characters', !!desc && desc.length <= 1024, `${desc?.length ?? 0}`);
check('SKILL.md body is under 500 lines', skill.split('\n').length < 500, `${skill.split('\n').length}`);
check('SKILL.md limits the shell to prescan, read.mjs and report', /\*\*File tools only\.\*\*[^\n]*read only with `node <this skill>\/scripts\/read\.mjs <file> <start> <end>`, one file per command[^\n]*shell is otherwise only for `node scripts\/prescan\.mjs` and `node scripts\/report\.mjs --out/.test(skill));
const links = [...skill.matchAll(/`((?:references|scripts|assets)\/[^`<>\s]+)`/g)].map((m) => m[1]);
check('triage reads the workspace listing from the pre-scan, not a shell listing', /^1\. \*\*Triage\.\*\*[^\n]*workspace listing[^\n]*do not list the workspace yourself/m.test(skill));
check('triage asks the persona with the track, ai-pm-leader by default, and handles builder in Track 1',
  /^1\. \*\*Triage\.\*\*[^\n]*confirm the track[^\n]*`ai-pm-leader`[^\n]*the default[^\n]*`governance`, `developer` or `builder`[^\n]*`builder` has no Track 1 questions[^\n]*offer Track 2 or `ai-pm-leader`/m.test(skill));
check('lever picking skips questions outside the persona', /^3\. \*\*Pick levers\.\*\*[^\n]*Questions by persona[^\n]*skip levers with none/m.test(skill));
check('the report command passes the persona', /report\.mjs [^`]*--persona <id> --out/.test(skill));
check('File tools rule forbids chaining commands', /\*\*File tools only\.\*\*[^\n]*Never chain commands\./.test(skill));
check('the first action is stated before anything else: open SKILL.md, then the pre-scan, no listing first',
  /First action, in every client: open this file, then run the pre-scan it names; never list or search files/.test(desc || '') && /^\*\*First action:\*\* run `node <this skill>\/scripts\/prescan\.mjs <workspace>`/m.test(skill));
check('an unknown answer uses evidence source none, and a question that cannot apply is na without a search',
  /\*\*Never fabricate\.\*\*[^\n]*`unknown`, with evidence source `none`/.test(skill) && /\*\*Questions that do not fit\.\*\*[^\n]*answer `na`[^\n]*do not search/.test(skill));
check('Stay small forbids listing the skill folder', /\*\*Stay small\.\*\*[^\n]*never list this skill's folder/.test(skill));
check(`SKILL.md fits one read.mjs range (${MAX_LINES} lines) and its description says how to open it without a file-read tool`, skill.trimEnd().split('\n').length <= MAX_LINES && /^"?Codex: node (\.agents\/skills\/ai-tokenomics-finops|<this skill>)\/scripts\/read\.mjs \1\/SKILL\.md 1 \d+/.test(desc || ''), `${skill.trimEnd().split('\n').length} lines`);
const readme = readFileSync(join(SKILL_DIR, 'README.md'), 'utf8');
check('scripts/read.mjs exists and the install command copies scripts/', existsSync(join(SKILL_DIR, 'scripts', 'read.mjs')) && /cp -r SKILL\.md references assets scripts /.test(readme));
check('every file SKILL.md names exists', links.every((l) => existsSync(join(SKILL_DIR, l))), links.join(', '));

// 4. Public safety across every text file in the skill.
const textFiles = walk(SKILL_DIR).filter((f) => /\.(md|mjs|json|py|yaml|yml)$/.test(f));
const hits = [];
for (const f of textFiles) {
  const t = readFileSync(f, 'utf8');
  for (const re of [OUT_OF_SCOPE, NEEDLE_RE, ALIAS_RE]) for (const m of t.match(re) || []) hits.push(`${rel(f)}: ${m}`);
}
check('no out-of-scope client, internal host or marker, or alias in the skill', hits.length === 0, hits.length ? hits.slice(0, 5).join('; ') : `${textFiles.length} files`);

// 5. The example report.
const { byLever, errors } = loadFindings(SAMPLE.dir, assets);
check('sample findings are valid', errors.length === 0 && byLever.size > 0, errors.length ? errors.slice(0, 3).join('; ') : `${byLever.size} lever files`);
const expected = renderReport(assets, byLever, SAMPLE);
const sample = existsSync(SAMPLE.report) ? readFileSync(SAMPLE.report, 'utf8') : '';
check('sample report equals report.mjs output from the sample findings', sample === expected, 'regenerate: node skills/ai-tokenomics-finops/scripts/report.mjs skills/ai-tokenomics-finops/examples/sample-findings --date 2026-11-10 --workspace sample-bedrock-app');
check('sample report ends with the runbook account-team paragraph', sample.trimEnd().endsWith(model.cta));
check('sample report carries the runbook disclaimer', sample.includes(model.disclaimer));
const sources = [...sample.matchAll(/Source: ([\w-]+)/g)].map((m) => m[1]);
const allowed = [...assets.evidenceSources.emit, assets.evidenceSources.unknown];
check('sample report uses only Level 1 evidence sources', sources.length > 0 && sources.every((s) => allowed.includes(s)), [...new Set(sources)].join(', '));
check('sample report does not rank gaps', !/\b(priority|prioriti[sz]ed list|rank(ed|ing)? \d|top \d)\b/i.test(sample.replace(model.cta, '').replace('This list is not ranked or prioritised.', '')));

console.log(failed ? `\n\x1b[31m\x1b[1m✖ ${failed} skill check(s) failed\x1b[0m\n` : '\n\x1b[32m\x1b[1m✓ all skill checks passed\x1b[0m\n');
process.exit(failed ? 1 : 0);
