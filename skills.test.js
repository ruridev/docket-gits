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
