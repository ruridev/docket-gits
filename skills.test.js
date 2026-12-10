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

test('appSkills: every skill declares its layer; docket-act actions are functions kept from an AI calling them on its own', () => {
  const list = skills.appSkills();
  const byLayer = (k) => list.filter((s) => s.layer === k).map((s) => s.name);
  assert.deepEqual(byLayer('function'), ['check-requirement', 'comment', 'fix-finding', 'implement-ticket', 'line-comment', 'merge', 'plan', 'push', 'read-pr', 'reply', 'report', 'review', 'setup-command', 'suggest-base', 'triage-comments']);
  assert.deepEqual(byLayer('module'), ['address-comments', 'implement', 'review-line-comments', 'review-summary-comment', 'self-review-loop']);
  assert.deepEqual(byLayer('step'), ['step-check', 'step-code', 'step-fix-apply', 'step-fix-plan', 'step-loop', 'step-plan', 'step-report', 'step-review', 'step-review-line-comments', 'step-review-summary-comment', 'step-self-fix', 'step-setup', 'step-show', 'step-verify']);
  assert.deepEqual(list.filter(skills.isAction).map((s) => s.name), ['comment', 'line-comment', 'merge', 'push', 'read-pr', 'reply']);
  for (const s of list) {
    const text = fs.readFileSync(path.join(s.dir, 'SKILL.md'), 'utf8');
    const { meta } = skills.parseFrontMatter(text);
    assert.equal(meta.name, s.name);
    assert.equal(meta['disable-model-invocation'] === 'true', skills.isFixed(s), s.name);
    // A skill follows another by its file: exactly the ones it declares it uses
    const follows = [...new Set([...text.matchAll(/\$\{CLAUDE_SKILL_DIR\}\/\.\.\/([a-z0-9-]+)\/SKILL\.md/g)].map((m) => m[1]))].sort();
    assert.deepEqual(follows, [...s.uses].sort(), s.name);
  }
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

test('copyToCustomise: a skill of any layer under a new name, keeping its layer and shapes and following the plugin\'s skills; docket-act actions and names in use refused', () => {
  const dest = tmp();
  for (const [name, as] of [['step-review-line-comments', 'my-lines'], ['review-line-comments', 'my-module'], ['review', 'my-review']]) {
    const dir = skills.copyToCustomise(name, as, dest);
    const text = fs.readFileSync(path.join(dir, 'SKILL.md'), 'utf8');
    assert.match(text, new RegExp(`^name: ${as}$`, 'm'));
    const { meta } = skills.parseFrontMatter(text);
    const from = skills.appSkills().find((s) => s.name === name);
    assert.deepEqual(skills.declared(meta), { layer: from.layer, input: from.input, output: from.output, uses: from.uses });
  }
  assert.ok(fs.readFileSync(path.join(dest, 'my-module', 'SKILL.md'), 'utf8').includes(`${path.join(skills.SKILLS_DIR, 'line-comment').replaceAll('\\', '/')}/SKILL.md`));
  assert.throws(() => skills.copyToCustomise('review-line-comments', 'my-lines', dest), { code: 'taken' });
  assert.throws(() => skills.copyToCustomise('push', 'my-push', dest), { code: 'fixed' });
  assert.throws(() => skills.copyToCustomise('review', 'docket-gits-x', dest), { code: 'name' });
  assert.throws(() => skills.copyToCustomise('review', '../up', dest), { code: 'name' });
  assert.throws(() => skills.copyToCustomise('nope', 'x', dest), { code: 'unknown' });
  // Nothing half-written is left
  assert.deepEqual(fs.readdirSync(dest).sort(), ['my-lines', 'my-module', 'my-review']);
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

// A plugin source of its own, so a new version can be made
function source(dir, skills) {
  for (const [name, body] of Object.entries(skills)) {
    fs.mkdirSync(path.join(dir, name), { recursive: true });
    fs.writeFileSync(path.join(dir, name, 'SKILL.md'), `---\nname: ${name}\ndescription: x\nmetadata:\n  docket-gits-layer: function\n  docket-gits-input: pull-request\n  docket-gits-output: findings\n---\n\n${body}\n`);
  }
}

test('installSkills: copies in the user\'s OpenCode or Hermes, a new version told by its hash, edited copies never written over unasked', () => {
  const from = tmp();
  const dest = path.join(tmp(), 'skills');
  source(from, { review: 'Review ${CLAUDE_SKILL_DIR}/../read-pr/SKILL.md.', 'read-pr': 'Read it.', old: 'Gone in the next version.' });
  const states = (record) => Object.fromEntries(skills.installStatus(dest, record, from).skills.map((s) => [s.name, s.state]));
  assert.deepEqual(states({}), { 'docket-gits-old': 'missing', 'docket-gits-read-pr': 'missing', 'docket-gits-review': 'missing' });
  const first = skills.installSkills(dest, {}, { from });
  assert.deepEqual(first.wrote.sort(), ['docket-gits-old', 'docket-gits-read-pr', 'docket-gits-review']);
  // Links between the copies point at the installed copies
  assert.match(fs.readFileSync(path.join(dest, 'docket-gits-review', 'SKILL.md'), 'utf8'), new RegExp(`${dest.replaceAll('\\', '/').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/docket-gits-read-pr/SKILL\\.md`));
  assert.deepEqual(Object.values(states(first.record)), ['current', 'current', 'current']);
  // A new version: the copies as the last install wrote them are old; one the user edited is theirs
  source(from, { review: 'Review it better.', 'read-pr': 'Read it all.' });
  fs.rmSync(path.join(from, 'old'), { recursive: true });
  fs.appendFileSync(path.join(dest, 'docket-gits-read-pr', 'SKILL.md'), 'My own note.\n');
  assert.deepEqual(states(first.record), { 'docket-gits-old': 'gone', 'docket-gits-read-pr': 'edited', 'docket-gits-review': 'old' });
  // Installing again writes the new version, removes the skill that is gone, and keeps the edited copy
  const second = skills.installSkills(dest, first.record, { from });
  assert.deepEqual([second.wrote, second.removed, second.kept], [['docket-gits-review'], ['docket-gits-old'], ['docket-gits-read-pr']]);
  assert.match(fs.readFileSync(path.join(dest, 'docket-gits-read-pr', 'SKILL.md'), 'utf8'), /My own note/);
  assert.deepEqual(states(second.record), { 'docket-gits-read-pr': 'edited', 'docket-gits-review': 'current' });
  // Only when the user says so is it written over
  const third = skills.installSkills(dest, second.record, { from, replaceEdited: true });
  assert.deepEqual(third.wrote, ['docket-gits-read-pr']);
  assert.doesNotMatch(fs.readFileSync(path.join(dest, 'docket-gits-read-pr', 'SKILL.md'), 'utf8'), /My own note/);
  assert.deepEqual(Object.values(states(third.record)), ['current', 'current']);
  // A copy docket-gits has no record of is not taken for its own
  const other = path.join(tmp(), 'skills');
  fs.mkdirSync(path.join(other, 'docket-gits-review'), { recursive: true });
  fs.writeFileSync(path.join(other, 'docket-gits-review', 'SKILL.md'), 'Mine.\n');
  assert.equal(skills.installStatus(other, {}, from).skills.find((s) => s.name === 'docket-gits-review').state, 'edited');
});

test('installDir: OpenCode\'s skills folder, and a docket-gits category in the Hermes home\'s', () => {
  assert.equal(skills.installDir('opencode', { env: { XDG_CONFIG_HOME: path.join(os.tmpdir(), 'cfg') } }), path.join(os.tmpdir(), 'cfg', 'opencode', 'skills'));
  assert.equal(skills.installDir('hermes', { hermesHome: path.join(os.tmpdir(), 'h') }), path.join(os.tmpdir(), 'h', 'skills', 'docket-gits'));
  assert.equal(skills.installDir('claude'), null);
});

test('installStatus: a copy an older docket-gits installed without a record is an old version when it matches this repository\'s history', () => {
  const from = tmp();
  const dest = path.join(tmp(), 'skills');
  source(from, { review: 'Review it.' });
  fs.mkdirSync(path.join(dest, 'docket-gits-review'), { recursive: true });
  fs.writeFileSync(path.join(dest, 'docket-gits-review', 'SKILL.md'), 'An earlier version.\n');
  const earlier = skills.folderHash(path.join(dest, 'docket-gits-review'));
  const state = (past) => skills.installStatus(dest, {}, from, past).skills[0].state;
  assert.equal(state(() => [earlier]), 'old');
  assert.equal(state(() => []), 'edited');
  // Installing writes over an old version found that way, and keeps a copy that matches none
  assert.deepEqual(skills.installSkills(dest, {}, { from, past: () => [earlier] }).wrote, ['docket-gits-review']);
});

test('pastHashes: the copies of a skill\'s versions in git history include the one this checkout installs', { skip: !fs.existsSync(path.join(__dirname, '.git')) && 'not a git checkout' }, () => {
  const { execFileSync } = require('node:child_process');
  if (execFileSync('git', ['-C', __dirname, 'status', '--porcelain', '--', 'skills/review'], { encoding: 'utf8' }).trim()) return;
  const dest = path.join(tmp(), 'skills');
  skills.installSkills(dest, {}, { past: () => [] });
  assert.ok(skills.pastHashes('review', dest).includes(skills.folderHash(path.join(dest, 'docket-gits-review'))));
  assert.deepEqual(skills.pastHashes('no-such-skill', dest), []);
});
