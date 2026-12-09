'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const skills = require('./skills');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'docket-skills-'));

test('the plugin: one manifest for the repository as a marketplace, its skills from skills/', () => {
  const plugin = JSON.parse(fs.readFileSync(path.join(__dirname, '.claude-plugin', 'plugin.json'), 'utf8'));
  const market = JSON.parse(fs.readFileSync(path.join(__dirname, '.claude-plugin', 'marketplace.json'), 'utf8'));
  assert.equal(plugin.name, 'docket-gits');
  assert.equal(plugin.skills, './skills/');
  assert.deepEqual(market.plugins.map((p) => [p.name, p.source]), [['docket-gits', './']]);
});

test('appSkills: every skill has a kind; actions are fixed and kept from an AI calling them on its own', () => {
  const list = skills.appSkills();
  const byKind = (k) => list.filter((s) => s.kind === k).map((s) => s.name);
  assert.deepEqual(byKind('action'), ['comment', 'line-comment', 'merge', 'push', 'read-pr', 'reply']);
  assert.deepEqual(byKind('judgment'), ['check-requirement', 'fix-finding', 'implement', 'plan', 'report', 'review']);
  assert.deepEqual(byKind('composite'), ['address-comments', 'review-line-comments', 'review-summary-comment', 'self-review-loop']);
  for (const s of list) {
    const text = fs.readFileSync(path.join(s.dir, 'SKILL.md'), 'utf8');
    const { meta } = skills.parseFrontMatter(text);
    assert.equal(meta.name, s.name);
    assert.equal(meta['disable-model-invocation'] === 'true', s.kind === 'action', s.name);
    // A skill follows another by its file; each one it names is there
    for (const [, other] of text.matchAll(/\$\{CLAUDE_SKILL_DIR\}\/\.\.\/([a-z0-9-]+)\/SKILL\.md/g)) assert.ok(list.some((o) => o.name === other), `${s.name} -> ${other}`);
  }
  // Each judgment names the shape docket-gits checks
  for (const s of list.filter((x) => x.kind === 'judgment')) assert.ok(skills.CONTRACTS[s.output], s.name);
});

test('roleSkill / roleHead: the plugin skill by default, a chosen one, never an action or a bad name', () => {
  assert.equal(skills.roleSkill({}, 'review'), 'docket-gits:review');
  assert.equal(skills.roleSkill({}, 'fix'), 'docket-gits:address-comments');
  assert.equal(skills.roleSkill({ roles: { review: 'docket-gits:review-line-comments' } }, 'review'), 'docket-gits:review-line-comments');
  assert.equal(skills.roleSkill({ roles: { review: 'my-review' } }, 'review'), 'my-review');
  assert.equal(skills.roleSkill({ roles: { review: 'docket-gits:push' } }, 'review'), 'docket-gits:review');
  assert.equal(skills.roleSkill({ roles: { review: 'docket-gits:nope' } }, 'review'), 'docket-gits:review');
  assert.equal(skills.roleSkill({ roles: { review: '../x' } }, 'review'), 'docket-gits:review');
  const pr = { url: 'https://github.com/o/r/pull/1' };
  assert.equal(skills.roleHead({}, 'review', pr), '/docket-gits:review https://github.com/o/r/pull/1');
  assert.equal(skills.roleHead({ agent: 'hermes' }, 'review', pr), '/docket-gits-review https://github.com/o/r/pull/1');
  assert.equal(skills.roleHead({ agent: 'hermes', roles: { review: 'mine' } }, 'review', pr), '/mine https://github.com/o/r/pull/1');
  assert.equal(skills.roleHead({ agent: 'opencode' }, 'review', pr), '/docket-gits-review https://github.com/o/r/pull/1');
  assert.equal(skills.roleHead({ agent: 'opencode', roles: { review: 'mine' } }, 'review', pr), '/mine https://github.com/o/r/pull/1');
});

test('copyForHermes: every skill as docket-gits-<name>, with the paths and arguments Claude Code fills in written out', () => {
  const dest = path.join(tmp(), 'docket-gits');
  const names = skills.copyForHermes(dest);
  assert.ok(names.includes('docket-gits-review') && names.includes('docket-gits-push'));
  const text = fs.readFileSync(path.join(dest, 'docket-gits-address-comments', 'SKILL.md'), 'utf8');
  assert.match(text, /^name: docket-gits-address-comments$/m);
  assert.doesNotMatch(text, /CLAUDE_SKILL_DIR|\$ARGUMENTS/);
  assert.ok(text.includes(`${path.join(dest, 'docket-gits-fix-finding').replaceAll('\\', '/')}/SKILL.md`));
});

test('copyToCustomise: a judgment or composite under a new name, following the plugin\'s actions; actions and names in use refused', () => {
  const dest = tmp();
  const dir = skills.copyToCustomise('review-line-comments', 'my-lines', dest);
  const text = fs.readFileSync(path.join(dir, 'SKILL.md'), 'utf8');
  assert.match(text, /^name: my-lines$/m);
  assert.ok(text.includes(`${path.join(skills.SKILLS_DIR, 'line-comment').replaceAll('\\', '/')}/SKILL.md`));
  assert.throws(() => skills.copyToCustomise('review-line-comments', 'my-lines', dest), { code: 'taken' });
  assert.throws(() => skills.copyToCustomise('push', 'my-push', dest), { code: 'fixed' });
  assert.throws(() => skills.copyToCustomise('review', 'docket-gits-x', dest), { code: 'name' });
  assert.throws(() => skills.copyToCustomise('review', '../up', dest), { code: 'name' });
  assert.throws(() => skills.copyToCustomise('nope', 'x', dest), { code: 'unknown' });
  // Nothing half-written is left
  assert.deepEqual(fs.readdirSync(dest), ['my-lines']);
});

test('checkAnswer: a review answer keeps file, line, severity, text and how to fix it', () => {
  const ok = { summary: 's', findings: [{ no: 1, severity: 'must', title: 't', path: 'a.js', line: 3, body: 'b', fix: 'f' }, { severity: 'nit', path: null, line: null, body: 'b', fix: '' }] };
  assert.equal(skills.checkAnswer('findings', ok), null);
  assert.equal(skills.checkAnswer('findings', { findings: [] }), null);
  assert.match(skills.checkAnswer('findings', { findings: [{ severity: 'must', body: 'b' }] }), /finding 1 has no fix/);
  assert.match(skills.checkAnswer('findings', { findings: [{ body: 'b', fix: '' }] }), /no severity/);
  assert.match(skills.checkAnswer('findings', { findings: [{ severity: 'x', body: 'b', fix: '', line: 'ten' }] }), /line/);
  assert.match(skills.checkAnswer('findings', { summary: 'x' }), /findings is not a list/);
  assert.match(skills.checkAnswer('fix-plan', { items: [{ category: 'maybe' }] }), /category/);
  assert.equal(skills.checkAnswer('fix', { commit: 'abc1234', summary: 's' }), null);
  assert.match(skills.checkAnswer('fix', { commit: 'HEAD', summary: 's' }), /commit/);
  assert.match(skills.checkAnswer('report', { title: 't' }), /body/);
});

test('pluginIn: the plugin\'s entry in claude plugin list --json', () => {
  assert.deepEqual(skills.pluginIn([{ id: 'other@x' }, { id: 'docket-gits@docket-gits', version: '0.1.0', enabled: false, installPath: '/p' }]), { id: 'docket-gits@docket-gits', version: '0.1.0', enabled: false, dir: '/p' });
  assert.equal(skills.pluginIn([{ id: 'other@x' }]), null);
  assert.equal(skills.pluginIn('nope'), null);
});

test('skillsHash: the same skills hash the same whatever the line endings', () => {
  const a = tmp();
  const b = tmp();
  for (const [d, eol] of [[a, '\n'], [b, '\r\n']]) {
    fs.mkdirSync(path.join(d, 'x'));
    fs.writeFileSync(path.join(d, 'x', 'SKILL.md'), ['---', 'name: x', '---', 'hi  '].join(eol));
  }
  assert.equal(skills.skillsHash(a), skills.skillsHash(b));
  fs.writeFileSync(path.join(b, 'x', 'SKILL.md'), 'other');
  assert.notEqual(skills.skillsHash(a), skills.skillsHash(b));
});

test('CONTRACTS: the requirements flow\'s plan and code answers keep their shape', () => {
  assert.equal(skills.checkAnswer('plan', { plan: 'Add a route', tickets: [{ title: 'Route', body: 'Add /hello' }] }), null);
  assert.match(skills.checkAnswer('plan', { plan: 'x', tickets: [] }), /at least one ticket/);
  assert.match(skills.checkAnswer('plan', { tickets: [{ title: 't', body: '' }] }), /plan is missing/);
  assert.match(skills.checkAnswer('plan', { plan: 'x', tickets: [{ body: 'b' }] }), /no title/);
  assert.equal(skills.checkAnswer('code', { summary: 'done' }), null);
  assert.match(skills.checkAnswer('code', null), /no <docket-code>/);
  // Each role of the flow has a plugin skill of a kind a role may use
  for (const role of ['plan', 'code', 'loop', 'report']) assert.match(skills.roleSkill({}, role), /^docket-gits:(plan|implement|self-review-loop|report)$/);
});
