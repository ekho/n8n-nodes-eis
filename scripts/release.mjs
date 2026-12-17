import { execFileSync } from 'node:child_process';
import { appendFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { Bumper } from 'conventional-recommended-bump';
import { ConventionalChangelog } from 'conventional-changelog';
import semver from 'semver';

export async function plan(cwd = process.cwd()) {
  const tags = execFileSync('git', ['tag', '--merged', 'HEAD', '--list', 'v*'], {
    cwd,
    encoding: 'utf8',
  });
  const tag = tags
    .split('\n')
    .filter((t) => /^v\d+\.\d+\.\d+$/.test(t) && semver.valid(t))
    .sort(semver.rcompare)[0];
  const { releaseType } = await new Bumper(cwd)
    .loadPreset('conventionalcommits')
    .tag(tag ?? '')
    .bump();
  // GitHub's default README edits have no Conventional Commit prefix.
  const readmes = tag
    ? execFileSync('git', ['diff', '--name-only', tag, 'HEAD', '--', 'README.md', 'README.ru.md'], {
        cwd,
        encoding: 'utf8',
      })
        .trim()
        .split('\n')
        .filter(Boolean)
    : [];
  const bump = releaseType ?? (readmes.length ? 'patch' : null);
  return {
    version: bump ? semver.inc(tag?.slice(1) ?? '0.0.0', bump) : null,
    readmes,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { version, readmes } = await plan();
  if (version) {
    const notes = new ConventionalChangelog()
      .readPackage()
      .loadPreset('conventionalcommits')
      .context({ version });
    let markdown = (await Array.fromAsync(notes.write())).join('');
    if (readmes.length)
      markdown += '\n### Documentation\n\n- Updated ' + readmes.join(' and ') + '.\n';
    console.log(markdown);
    if (process.argv.includes('--prepare')) {
      execFileSync('npm', [
        'version',
        version,
        '--allow-same-version',
        '--no-git-tag-version',
        '--ignore-scripts',
      ]);
      writeFileSync('release-notes.md', markdown);
      appendFileSync(process.env.GITHUB_OUTPUT, 'version=' + version + '\n');
    }
  } else console.log('No release-worthy commits since the last version.');
}
