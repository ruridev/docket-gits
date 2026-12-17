'use strict';

// A workspace's registry credentials (registries.js): which registry gets which header, read only by the server
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const registries = require('./registries');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'docket-reg-'));
const b64 = (s) => Buffer.from(s).toString('base64');

test('clean: only https registries with one source each; a file by its absolute path', () => {
  const abs = path.join(tmp(), '.npmrc');
  assert.deepEqual(registries.clean([
    { url: 'https://npm.pkg.github.com/', env: 'GH_PACKAGES_TOKEN' },
    { url: 'pypi.example.com', file: abs, scheme: 'basic' },
    { url: 'https://maven.example.com/releases', file: abs, id: 'company' },
    { url: 'http://plain.example.com/', env: 'X' },
    { url: 'https://user:pass@npm.example.com/', env: 'X' },
    { url: 'https://npm.example.com/', env: 'not a name' },
    { url: 'https://npm.example.com/', file: 'relative/.npmrc' },
    null,
  ]), [
    { url: 'https://npm.pkg.github.com/', env: 'GH_PACKAGES_TOKEN', scheme: 'bearer' },
    { url: 'pypi.example.com', file: abs, scheme: 'basic' },
    { url: 'https://maven.example.com/releases', file: abs, scheme: 'bearer', id: 'company' },
  ]);
  assert.equal(registries.prefixOf('https://Maven.Example.com/releases'), '//maven.example.com/releases/');
  assert.equal(registries.prefixOf('pypi.example.com'), '//pypi.example.com/');
});

test('resolve: a header per registry from an env var, .npmrc, pip.conf, Maven settings.xml or a token file, with what is missing said without the secret', () => {
  const dir = tmp();
  const f = (name, text) => {
    const p = path.join(dir, name);
    fs.writeFileSync(p, text);
    return p;
  };
  const npmrc = f('.npmrc', '//npm.pkg.github.com/:_authToken=npm-secret\n@acme:registry=https://npm.pkg.github.com\n//other.example.com/:_authToken=not-listed\n');
  const pip = f('pip.conf', '[global]\nindex-url = https://pyuser:py%40pass@pypi.example.com/simple\n');
  const maven = f('settings.xml', '<settings><servers><server><id>company</id><username>mvn</username><password>mvn-pass</password></server><server><id>locked</id><username>u</username><password>{enc}</password></server></servers></settings>');
  const token = f('gem-token', 'gem-secret\n');
  const r = registries.resolve([
    { url: 'https://npm.pkg.github.com/', file: npmrc },
    { url: 'https://pypi.example.com/simple/', file: pip },
    { url: 'https://maven.example.com/releases/', file: maven, id: 'company' },
    { url: 'https://gems.example.com/', file: token, scheme: 'basic' },
    { url: 'https://rubygems.example.com/', file: f('gem-basic', 'gemuser:gem-secret') , scheme: 'basic' },
    { url: 'https://env.example.com/', env: 'ZZ_REG_TOKEN' },
    { url: 'https://unset.example.com/', env: 'ZZ_NOT_SET' },
    { url: 'https://locked.example.com/', file: maven, id: 'locked' },
    { url: 'https://gone.example.com/', file: path.join(dir, 'missing') },
  ], { env: { ZZ_REG_TOKEN: 'env-secret' } });
  assert.deepEqual(Object.fromEntries(r.auth.map((a) => [a.prefix, a.header])), {
    '//npm.pkg.github.com/': 'Bearer npm-secret',
    '//pypi.example.com/simple/': `Basic ${b64('pyuser:py@pass')}`,
    '//maven.example.com/releases/': `Basic ${b64('mvn:mvn-pass')}`,
    '//rubygems.example.com/': `Basic ${b64('gemuser:gem-secret')}`,
    '//env.example.com/': 'Bearer env-secret',
  });
  // Only the registries listed: the .npmrc's other token is not used
  assert.ok(!r.auth.some((a) => a.prefix.includes('other.example.com')));
  // Every listed host may be reached, signed in or not
  assert.deepEqual(r.hosts.sort(), ['env.example.com', 'gems.example.com', 'gone.example.com', 'locked.example.com', 'maven.example.com', 'npm.pkg.github.com', 'pypi.example.com', 'rubygems.example.com', 'unset.example.com']);
  // npm gets the .npmrc's settings without its credentials
  assert.match(r.npmConfig, /@acme:registry=https:\/\/npm\.pkg\.github\.com/);
  assert.doesNotMatch(r.npmConfig, /secret|_authToken/);
  // What could not be read, said without any secret
  assert.deepEqual(r.problems.map((p) => p.url), ['https://gems.example.com/', 'https://unset.example.com/', 'https://locked.example.com/', 'https://gone.example.com/']);
  assert.doesNotMatch(JSON.stringify(r.problems), /npm-secret|gem-secret|mvn-pass|py@pass|env-secret|{enc}/);
  assert.deepEqual(registries.filesOf([{ url: 'https://a.example.com/', file: npmrc }, { url: 'https://b.example.com/', env: 'ZZ_REG_TOKEN' }]), [npmrc]);
  assert.deepEqual(registries.envNamesOf([{ url: 'https://a.example.com/', file: npmrc }, { url: 'https://b.example.com/', env: 'ZZ_REG_TOKEN' }]), ['ZZ_REG_TOKEN']);
});

test('migrate: the npmrc set for the workspace, else ~/.npmrc, becomes entries that read that file; once, and nothing copied', () => {
  const home = tmp();
  const user = path.join(home, '.npmrc');
  fs.writeFileSync(user, '//npm.pkg.github.com/:_authToken=npm-secret\n@acme:registry=https://npm.pkg.github.com\n@open:registry=https://registry.example.com/\n');
  // Settings of before (the npmrc field empty, as earlier versions saved it): the user's ~/.npmrc
  const { saved, changed, moved } = registries.migrate({ npmrc: '', authors: ['bob'] }, { env: {}, home });
  assert.equal(changed, true);
  assert.ok(!('npmrc' in saved));
  assert.deepEqual(saved.authors, ['bob']);
  assert.deepEqual(saved.registryAuth, [
    { url: 'https://npm.pkg.github.com/', file: user, scheme: 'bearer' },
    { url: 'https://registry.example.com/', file: user, scheme: 'bearer' },
  ]);
  assert.deepEqual(moved.map((m) => m.url), ['https://npm.pkg.github.com/', 'https://registry.example.com/']);
  assert.doesNotMatch(JSON.stringify(saved), /npm-secret/);
  // The same token reaches the same registry as before
  assert.deepEqual(registries.resolve(saved.registryAuth).auth, [{ prefix: '//npm.pkg.github.com/', header: 'Bearer npm-secret' }]);
  // Once: moving again changes nothing
  assert.deepEqual(registries.migrate(saved, { env: {}, home }), { saved, changed: false, moved: [] });
  // The npmrc the workspace named wins over ~/.npmrc
  const named = path.join(home, 'work.npmrc');
  fs.writeFileSync(named, '//npm.work.example.com/:_authToken=work-secret\n');
  assert.deepEqual(registries.migrate({ npmrc: named }, { env: {}, home }).saved.registryAuth, [{ url: 'https://npm.work.example.com/', file: named, scheme: 'bearer' }]);
  // No npmrc at all: an empty list, so it isn't looked for again
  assert.deepEqual(registries.migrate({}, { env: {}, home: tmp() }).saved, { registryAuth: [] });
});
