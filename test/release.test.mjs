import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { plan } from '../scripts/release.mjs';

test('release plan uses only commits after the last stable version', async (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'eis-semver-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) =>
    execFileSync(
      'git',
      [
        '-c',
        'user.name=Test',
        '-c',
        'user.email=test@example.org',
        '-c',
        'commit.gpgsign=false',
        '-c',
        'tag.gpgSign=false',
        ...args,
      ],
      { cwd },
    );
  const commit = (message) => git('commit', '--allow-empty', '-m', message);
  git('init', '-q', '-b', 'main');
  commit('feat: initial nodes');
  assert.equal((await plan(cwd)).version, '0.1.0');
  git('tag', 'v0.1.0');
  assert.equal((await plan(cwd)).version, null);
  commit('ci: workflow');
  commit('docs: guide');
  assert.equal((await plan(cwd)).version, null);
  const edit = (name) => {
    writeFileSync(join(cwd, name), 'Updated documentation');
    git('add', name);
    commit('Update ' + name);
  };
  edit('CONTRIBUTING.md');
  assert.equal((await plan(cwd)).version, null);
  edit('README.md');
  assert.deepEqual(await plan(cwd), {
    version: '0.1.1',
    readmes: ['README.md'],
  });
  edit('README.ru.md');
  assert.deepEqual(await plan(cwd), {
    version: '0.1.1',
    readmes: ['README.md', 'README.ru.md'],
  });
  git('rm', 'README.md');
  commit('Revert English edit');
  assert.deepEqual(await plan(cwd), {
    version: '0.1.1',
    readmes: ['README.ru.md'],
  });
  git('rm', 'README.ru.md');
  commit('Revert Russian edit');
  assert.equal((await plan(cwd)).version, null);
  commit('fix(queue): retry');
  git('tag', 'v0.2.0-rc.1');
  assert.equal((await plan(cwd)).version, '0.1.1');
  edit('README.ru.md');
  commit('feat: add metrics');
  assert.equal((await plan(cwd)).version, '0.2.0');
  commit('fix(queue)!: remove field');
  assert.equal((await plan(cwd)).version, '1.0.0');
  git('tag', 'v1.0.0');
  commit('feat: change\n\nBREAKING CHANGE: new envelope');
  assert.equal((await plan(cwd)).version, '2.0.0');
});
