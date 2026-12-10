'use strict';

// The page's strings (i18n.js) in a bare context, in the language a browser asks for
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function page(language) {
  const ctx = { navigator: { language }, localStorage: { getItem: () => null }, document: { documentElement: {}, querySelectorAll: () => [] } };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, 'i18n.js'), 'utf8'), ctx, { filename: 'i18n.js' });
  return (code) => vm.runInContext(code, ctx);
}

test('i18n: a string missing in the page\'s language is shown in English', () => {
  const run = page('ko');
  assert.equal(run('lang'), 'ko');
  run("I18N.en['test.only'] = 'Only in English'; delete I18N.ko['pub.publish']");
  assert.equal(run("tr('test.only')"), 'Only in English');
  assert.equal(run("tr('pub.publish')"), run("I18N.en['pub.publish']"));
  assert.equal(run("tr('test.nowhere')"), 'test.nowhere');
});

test('i18n: a browser language the page lacks gets English, and the page says so in <html lang>', () => {
  const run = page('fr-FR');
  assert.equal(run('lang'), 'en');
  assert.equal(run('document.documentElement.lang'), 'en');
});

test('i18n: the pages say English in <html lang> until the script sets the chosen language', () => {
  for (const f of ['index.html', 'login.html']) assert.match(fs.readFileSync(path.join(__dirname, f), 'utf8'), /<html lang="en"[ >]/, f);
});
