import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { deriveFrontier, refreshTrigger } from '../repo-template/pdlc/okf-check.mjs';

function q(path: string, frontmatter: Record<string, unknown>) {
  return { path, frontmatter };
}

describe('deriveFrontier', () => {
  it('returns an unblocked open question', () => {
    const items = deriveFrontier([q('questions/01-frame-opportunity.md', { title: 'Frame it', question_type: 'grilling', status: 'open' })]);
    expect(items).toEqual([{ nn: '01', path: 'questions/01-frame-opportunity.md', title: 'Frame it', question_type: 'grilling' }]);
  });

  it('excludes resolved and dropped questions', () => {
    const items = deriveFrontier([
      q('questions/01-a.md', { title: 'A', question_type: 'grilling', status: 'resolved' }),
      q('questions/02-b.md', { title: 'B', question_type: 'grilling', status: 'dropped' }),
    ]);
    expect(items).toEqual([]);
  });

  it('excludes an open question whose blocker is still open', () => {
    const items = deriveFrontier([
      q('questions/01-a.md', { title: 'A', question_type: 'grilling', status: 'open' }),
      q('questions/02-b.md', { title: 'B', question_type: 'grilling', status: 'open', blocked_by: ['01'] }),
    ]);
    expect(items.map((i: any) => i.nn)).toEqual(['01']);
  });

  it('unblocks when the blocker is resolved', () => {
    const items = deriveFrontier([
      q('questions/01-a.md', { title: 'A', question_type: 'grilling', status: 'resolved' }),
      q('questions/02-b.md', { title: 'B', question_type: 'grilling', status: 'open', blocked_by: ['01'] }),
    ]);
    expect(items.map((i: any) => i.nn)).toEqual(['02']);
  });

  it('unblocks when the blocker is dropped (dropped unblocks)', () => {
    const items = deriveFrontier([
      q('questions/01-a.md', { title: 'A', question_type: 'grilling', status: 'dropped' }),
      q('questions/02-b.md', { title: 'B', question_type: 'grilling', status: 'open', blocked_by: ['01'] }),
    ]);
    expect(items.map((i: any) => i.nn)).toEqual(['02']);
  });

  it('resolves blocked_by chains through multiple resolved/dropped links', () => {
    const items = deriveFrontier([
      q('questions/01-a.md', { title: 'A', question_type: 'grilling', status: 'resolved' }),
      q('questions/02-b.md', { title: 'B', question_type: 'grilling', status: 'dropped', blocked_by: ['01'] }),
      q('questions/03-c.md', { title: 'C', question_type: 'grilling', status: 'open', blocked_by: ['01', '02'] }),
    ]);
    expect(items.map((i: any) => i.nn)).toEqual(['03']);
  });

  it('excludes an open question whose blocker never resolves to a sibling', () => {
    const items = deriveFrontier([q('questions/02-b.md', { title: 'B', question_type: 'grilling', status: 'open', blocked_by: ['01'] })]);
    expect(items).toEqual([]);
  });

  it('resolves a quoted string NN ("01" — matches a zero-padded sibling)', () => {
    const items = deriveFrontier([
      q('questions/01-a.md', { title: 'A', question_type: 'grilling', status: 'resolved' }),
      q('questions/02-b.md', { title: 'B', question_type: 'grilling', status: 'open', blocked_by: ['01'] }),
    ]);
    expect(items.map((i: any) => i.nn)).toEqual(['02']);
  });

  it('resolves an unquoted numeric NN (1, parsed as a Number by the YAML subset — matches an unpadded sibling)', () => {
    const items = deriveFrontier([
      q('questions/1-a.md', { title: 'A', question_type: 'grilling', status: 'resolved' }),
      q('questions/2-b.md', { title: 'B', question_type: 'grilling', status: 'open', blocked_by: [1] }),
    ]);
    expect(items.map((i: any) => i.nn)).toEqual(['2']);
  });

  it('sorts by parseInt(nn, 10), not lexicographically', () => {
    const items = deriveFrontier([
      q('questions/10-j.md', { title: 'J', question_type: 'grilling', status: 'open' }),
      q('questions/02-b.md', { title: 'B', question_type: 'grilling', status: 'open' }),
      q('questions/01-a.md', { title: 'A', question_type: 'grilling', status: 'open' }),
    ]);
    expect(items.map((i: any) => i.nn)).toEqual(['01', '02', '10']);
  });

  it('returns an empty frontier when there are no open questions (exhausted)', () => {
    const items = deriveFrontier([
      q('questions/01-a.md', { title: 'A', question_type: 'grilling', status: 'resolved' }),
      q('questions/02-b.md', { title: 'B', question_type: 'grilling', status: 'dropped' }),
    ]);
    expect(items).toEqual([]);
  });

  it('returns an empty frontier over an empty questions list', () => {
    expect(deriveFrontier([])).toEqual([]);
  });
});

describe('refreshTrigger', () => {
  let tmpDir: string;

  function git(args: string[], cwd = tmpDir) {
    return execFileSync('git', args, { cwd, stdio: 'pipe' }).toString().trim();
  }

  function commit(message: string, cwd = tmpDir) {
    git(['add', '-A'], cwd);
    git(['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', message], cwd);
    return git(['log', '-1', '--format=%H'], cwd);
  }

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'refresh-trigger-'));
    fs.writeFileSync(path.join(tmpDir, 'index.md'), '---\nokf_version: "0.1"\npdlc_schema: 1\n---\n');
    fs.mkdirSync(path.join(tmpDir, 'discoveries/d'), { recursive: true });
    fs.writeFileSync(
      path.join(tmpDir, 'discoveries/d/discovery.md'),
      '---\ntype: Discovery\ntitle: "D"\ndescription: "d"\nstatus: active\nopportunity: ""\n---\n',
    );
    fs.mkdirSync(path.join(tmpDir, 'evidence'), { recursive: true });
    fs.mkdirSync(path.join(tmpDir, 'interviews'), { recursive: true });
    git(['init', '-q', '-b', 'main']);
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('does not fire and returns count 0 with no git repo', () => {
    const noGitDir = fs.mkdtempSync(path.join(os.tmpdir(), 'refresh-trigger-nogit-'));
    fs.mkdirSync(path.join(noGitDir, 'discoveries/d'), { recursive: true });
    fs.writeFileSync(path.join(noGitDir, 'discoveries/d/discovery.md'), 'placeholder\n');
    expect(refreshTrigger(noGitDir, 'discoveries/d')).toEqual({ fired: false, count: 0 });
    fs.rmSync(noGitDir, { recursive: true, force: true });
  });

  it('does not fire and returns count 0 when discovery.md was never committed', () => {
    expect(refreshTrigger(tmpDir, 'discoveries/d')).toEqual({ fired: false, count: 0 });
  });

  it('does not fire with fewer than 3 evidence/interview commits since the map last changed', () => {
    const sinceCommit = commit('initial');
    fs.writeFileSync(path.join(tmpDir, 'evidence/e1.md'), 'one\n');
    commit('add evidence 1');
    fs.writeFileSync(path.join(tmpDir, 'evidence/e2.md'), 'two\n');
    commit('add evidence 2');

    expect(refreshTrigger(tmpDir, 'discoveries/d')).toEqual({ fired: false, count: 2, since_commit: sinceCommit });
  });

  it('fires once >=3 evidence/interview commits land since the map last changed', () => {
    const sinceCommit = commit('initial');
    fs.writeFileSync(path.join(tmpDir, 'evidence/e1.md'), 'one\n');
    commit('add evidence 1');
    fs.writeFileSync(path.join(tmpDir, 'evidence/e2.md'), 'two\n');
    commit('add evidence 2');
    fs.writeFileSync(path.join(tmpDir, 'interviews/i1.md'), 'three\n');
    commit('add interview 1');

    expect(refreshTrigger(tmpDir, 'discoveries/d')).toEqual({ fired: true, count: 3, since_commit: sinceCommit });
  });

  it('resets the counter on any commit that touches discovery.md (accepted limitation)', () => {
    commit('initial');
    fs.writeFileSync(path.join(tmpDir, 'evidence/e1.md'), 'one\n');
    commit('add evidence 1');
    fs.writeFileSync(path.join(tmpDir, 'evidence/e2.md'), 'two\n');
    commit('add evidence 2');
    fs.writeFileSync(path.join(tmpDir, 'evidence/e3.md'), 'three\n');
    commit('add evidence 3');
    expect(refreshTrigger(tmpDir, 'discoveries/d').fired).toBe(true);

    fs.appendFileSync(path.join(tmpDir, 'discoveries/d/discovery.md'), '\nAn edit to the map.\n');
    const resetCommit = commit('touch discovery.md');

    expect(refreshTrigger(tmpDir, 'discoveries/d')).toEqual({ fired: false, count: 0, since_commit: resetCommit });
  });
});
