#!/usr/bin/env bash
# Only a successful run against the exact PR merge tree can replace push checks.
set -euo pipefail
repo="repos/$GITHUB_REPOSITORY"
pr=$(gh api "$repo/commits/$GITHUB_SHA/pulls" | jq -er --arg sha "$GITHUB_SHA" '
  map(select(.merged_at and .merge_commit_sha == $sha and .base.ref == "main"))
  | select(length == 1) | .[0]')
number=$(jq -er .number <<< "$pr")
head=$(jq -er .head.sha <<< "$pr")
# The run name records github.sha, the synthetic merge checked out on pull_request.
merge=$(gh api "$repo/actions/workflows/verify.yml/runs?event=pull_request&head_sha=$head" |
  jq -er --arg prefix "Verify PR #$number at " --arg head "$head" '
    .workflow_runs | map(select(.head_sha == $head and .event == "pull_request" and
      (.display_title | startswith($prefix)))) | max_by(.run_number)
    | select(.status == "completed" and .conclusion == "success")
    | .display_title | ltrimstr($prefix) | select(test("^[a-f0-9]{40}$"))')
tree=$(git rev-parse 'HEAD^{tree}')
gh api "$repo/git/commits/$merge" | jq -e --arg tree "$tree" --arg head "$head" '
  .tree.sha == $tree and (.parents | length) == 2 and .parents[1].sha == $head' >/dev/null
echo "Verified PR #$number at $merge with tree $tree"
echo "reuse=true" >> "$GITHUB_OUTPUT"
