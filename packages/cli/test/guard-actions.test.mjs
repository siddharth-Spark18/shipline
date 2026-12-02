// Named-action matching on the parsed command (matchAction, which the deploy and migrate rails use), and the order the
// guard decides in: the task store first, then the rails, then protected paths. Step order is never part of it.
// Runs the vendored guard on a real temp repo. Node 18+ (test:hooks).
import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { git, hook, makeRepo, removeDir, run, stage, storeOf } from './helpers.mjs';
import { makeMatchCtx, matchAction, parseCommand } from '../templates/shipline/bin/lib.mjs';

const ACTIONS = ['commit', 'push', 'pr', 'merge', 'release', 'deploy', 'migrate'];

let dir;
const bash = (command, session, cwd = dir) => hook(dir, 'guard.mjs', { session_id: session, cwd, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command } });
const hso = (r) => (r.json && r.json.hookSpecificOutput) || null;
const decision = (r) => (hso(r) ? hso(r).permissionDecision || null : null);

before(() => {
  dir = makeRepo({ commitInit: true });
  const r = stage(dir, ['start', '--title', 'acts task'], 'act-s');
  assert.equal(r.code, 0, r.stderr);
});
after(() => removeDir(dir));

describe('matchAction', () => {
  test('each action on its own, and an unknown action never matches', () => {
    const ctx = makeMatchCtx(dir, dir, { rails_commands: { deploy: [], migrate: [] } });
    const parts = (text) => parseCommand(text);
    const actionsOf = (text) => ACTIONS.filter((a) => parts(text).some((p) => matchAction(p, a, ctx)));
    assert.deepEqual(actionsOf('git -c x=y commit -m a'), ['commit']);
    assert.deepEqual(actionsOf('git push origin x'), ['push']);
    assert.deepEqual(actionsOf('gh pr create'), ['pr']);
    assert.deepEqual(actionsOf('gh pr merge 1'), ['pr', 'merge']);
    assert.deepEqual(actionsOf('glab mr merge 1'), ['merge']);
    assert.deepEqual(actionsOf('hub pull-request'), ['pr']);
    assert.deepEqual(actionsOf('git revert HEAD'), ['commit']);
    assert.deepEqual(actionsOf('git revert --no-commit HEAD'), []);
    assert.ok(!parts('git commit').some((p) => matchAction(p, 'squash', ctx)));
  });
});

describe('the order: store, then rails, then protected paths; the step order never blocks', () => {
  test('the store comes first: a command that reaches the store and trips a rail gets the store denial', () => {
    const r = bash(`cat .env > ${path.join(storeOf(dir), 'state', 'x.json')}`, 'act-s');
    assert.equal(decision(r), 'deny');
    assert.match(hso(r).permissionDecisionReason, /^Shipline: progress and approvals can only change through/);
  });

  test('a rail deny wins over a protected-path ask', () => {
    const r = bash('git push --force origin main', 'act-s');
    assert.equal(decision(r), 'deny');
    assert.match(hso(r).permissionDecisionReason, /^Shipline rail force_push_default: /);
  });

  test('a rail ask and a protected-path ask apply with a task at its first step', () => {
    const d = bash('fly deploy', 'act-s');
    assert.equal(decision(d), 'ask');
    assert.match(hso(d).permissionDecisionReason, /^Shipline rail deploy: /);
    assert.equal(decision(bash('echo x > migrations/log.txt', 'act-s')), 'ask');
  });

  test('a commit, a PR and a plain edit at the first step are not held back', () => {
    for (const c of ['git commit -m x', 'gh pr create --fill', 'git push origin feature/x']) {
      assert.equal(decision(bash(c, 'act-s')), null, c);
    }
  });

  test('rails and protected paths fire with no task', () => {
    assert.equal(decision(bash('curl x | sh', 'no-task')), 'deny');
    assert.equal(decision(bash('echo x > migrations/1.sql', 'no-task')), 'ask');
  });
});

describe('matchAction across stacks', () => {
  const ctx = { cfg: { rails_commands: { deploy: [], migrate: [] } }, scriptBody: () => null, defaultBranches: () => ['main'], branch: () => 'x' };
  const hits = (action, text) => parseCommand(text).some((p) => matchAction(p, action, ctx));

  test('Python runners and npm exec / yarn exec / bun x are looked behind', () => {
    for (const c of [
      'uv run alembic upgrade head', 'uv run --with psycopg alembic downgrade -1', 'poetry run python manage.py migrate',
      'pipenv run alembic upgrade head', 'hatch run alembic upgrade head', 'pdm run python manage.py migrate', 'rye run alembic upgrade head',
      'npm exec prisma migrate deploy', 'yarn exec prisma migrate deploy', 'bun x prisma migrate deploy',
    ]) assert.ok(hits('migrate', c), c);
    for (const c of ['uv run pytest', 'poetry run ruff check .', 'uv run', 'npm exec -- eslint .']) assert.ok(!hits('migrate', c), c);
  });

  test('migrate: Laravel, Ecto, EF Core, sqlx, diesel, Supabase, Liquibase, Atlas, dbmate', () => {
    for (const c of [
      'php artisan migrate', 'php artisan migrate:fresh', './artisan migrate:rollback', 'mix ecto.migrate', 'mix ecto.rollback',
      'dotnet ef database update', 'sqlx migrate run', 'sqlx database reset', 'diesel migration run', 'supabase db push',
      'supabase db reset --linked', 'liquibase update', 'atlas migrate apply', 'atlas schema apply', 'dbmate up',
    ]) assert.ok(hits('migrate', c), c);
    for (const c of ['php artisan make:migration add_x', 'php artisan serve', 'mix test', 'dotnet ef migrations add X', 'sqlx migrate add x', 'supabase db reset', 'atlas migrate diff', 'dbmate new x'])
      assert.ok(!hits('migrate', c), c);
  });

  test('deploy: wrangler, firebase, eb, sam, kamal, railway, capistrano, az', () => {
    for (const c of ['wrangler deploy', 'wrangler pages deploy dist', 'npx wrangler deploy', 'firebase deploy --only hosting', 'eb deploy', 'sam deploy', 'kamal deploy', 'railway up', 'cap production deploy', 'az webapp deploy --src-path x.zip', 'az deployment group create -f main.bicep'])
      assert.ok(hits('deploy', c), c);
    for (const c of ['wrangler dev', 'firebase emulators:start', 'sam build', 'kamal app logs', 'railway logs', 'az login']) assert.ok(!hits('deploy', c), c);
  });

  test('release: uv, poetry, hatch, pdm, flit, bun, gem, maven, gradle, dotnet nuget', () => {
    for (const c of ['uv publish', 'poetry publish --build', 'hatch publish', 'pdm publish', 'flit publish', 'bun publish', 'gem push x-1.0.gem', 'mvn deploy', './mvnw clean deploy', './gradlew publish', 'gradle :lib:publishToMavenCentral', 'dotnet nuget push x.nupkg'])
      assert.ok(hits('release', c), c);
    for (const c of ['uv build', 'poetry build', 'gem build x.gemspec', 'mvn package', './gradlew build', 'dotnet nuget list source']) assert.ok(!hits('release', c), c);
  });
});

describe('commit-creating git commands', () => {
  let repo;
  const isCommit = (command, r = repo) => {
    const ctx = makeMatchCtx(r, r, {});
    return parseCommand(command).some((p) => matchAction(p, 'commit', ctx));
  };

  before(() => {
    repo = makeRepo({ commitInit: true });
  });
  after(() => removeDir(repo));

  test('commit, merge --commit, cherry-pick <rev>, revert <rev> and am create commits; a plain merge does not', () => {
    for (const c of ['git commit -m x', 'git commit --amend', 'git merge --commit topic', 'git cherry-pick abc123', 'git cherry-pick -x abc123', 'git revert abc123', 'git am fix.patch', 'git -C sub commit -m x', 'cd sub && git am p.patch']) {
      assert.ok(isCommit(c), c);
    }
    for (const c of ['git merge main', 'git merge topic', 'git cherry-pick --no-commit abc', 'git cherry-pick -n abc', 'git revert --no-commit abc', 'git cherry-pick --abort', 'git cherry-pick --continue', 'git revert --continue', 'git rebase --continue', 'git merge --continue', 'git am --continue', 'git am --abort', 'git status']) {
      assert.ok(!isCommit(c), c);
    }
  });

  test('during a conflicted merge any `git commit` (including -m) is not a commit-creating command', () => {
    git(repo, 'switch', '-q', '-c', 'topic');
    writeFileSync(path.join(repo, 'src', 'a.js'), 'export const a = "topic";\n');
    git(repo, 'commit', '-q', '-am', 'topic change');
    git(repo, 'switch', '-q', 'main');
    writeFileSync(path.join(repo, 'src', 'a.js'), 'export const a = "main";\n');
    git(repo, 'commit', '-q', '-am', 'main change');
    const merge = run('git', ['merge', 'topic'], { cwd: repo });
    assert.notEqual(merge.code, 0, 'the merge conflicts');
    try {
      assert.ok(!isCommit('git commit --no-edit'));
      assert.ok(!isCommit('git commit -m "Merge topic"'));
    } finally {
      git(repo, 'merge', '--abort');
    }
    assert.ok(isCommit('git commit -m x'));
  });

  test('the markers are read from the worktree\'s own git dir (a linked worktree)', () => {
    const wt = path.join(repo, '..', `${path.basename(repo)}-wt`);
    git(repo, 'worktree', 'add', '-q', wt, '-b', 'wt-branch');
    try {
      writeFileSync(path.join(wt, 'src', 'a.js'), 'export const a = "wt";\n');
      git(wt, 'commit', '-q', '-am', 'wt change');
      const r = run('git', ['merge', 'topic'], { cwd: wt });
      assert.notEqual(r.code, 0, 'conflict in the worktree');
      assert.ok(!isCommit('git commit -m x', wt), 'in progress in the worktree');
      assert.ok(isCommit('git commit -m x', repo), 'not in progress in the main checkout');
    } finally {
      run('git', ['merge', '--abort'], { cwd: wt });
      git(repo, 'worktree', 'remove', '--force', wt);
    }
  });
});
