// What Look around's guard lets through and refuses, checked on the real machines.
export const ALLOWED = ["gh pr view 12 --repo a/b", "gh pr view 12 -R github.com/a/b",
  "gh issue list --repo=a/b", "gh pr view https://github.com/a/b/pull/1", "gh run list --hostname github.com"];
export const REFUSED = ["git status", "git log -5 --oneline", "git branch -a", "git branch new", "git diff --output=x", "gh pr list; rm x", "gh pr list # x", "gh pr view -w", "gh pr view -R evil.com/a/b",
  "gh pr view --repo=evil.com/a/b", "gh pr view --hostname evil.com 1", "gh pr view -Revil.com/a/b", "gh pr view -cRevil.com/a/b",
  "gh pr view https://evil.com/a/b/pull/1", "gh issue view //evil.com/a/b"];
