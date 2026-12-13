#!/usr/bin/env bash
set -euo pipefail

# Inspect and selectively sync upstream PR branches included in my-orca.
# Deliberately separate from the one-click desktop updater so routine custom builds
# stay fast and never spam upstream PR CI/reviews.

export PATH="/opt/homebrew/bin:/opt/homebrew/opt/node@24/bin:/Users/yohan/Library/pnpm:/Users/yohan/.local/bin:$PATH"
export PYTHONDONTWRITEBYTECODE=1
export ORCA_BACKGROUND_LAUNCH=1

SCRIPT_SOURCE="${BASH_SOURCE[0]}"
while [[ -L "$SCRIPT_SOURCE" ]]; do
  SCRIPT_LINK="$(readlink "$SCRIPT_SOURCE")"
  if [[ "$SCRIPT_LINK" == /* ]]; then
    SCRIPT_SOURCE="$SCRIPT_LINK"
  else
    SCRIPT_SOURCE="$(cd "$(dirname "$SCRIPT_SOURCE")" && pwd)/$SCRIPT_LINK"
  fi
done
SCRIPT_DIR="$(cd "$(dirname "$SCRIPT_SOURCE")" && pwd)"
REPO_DIR="$(cd "${SCRIPT_DIR}/../.." && pwd)"
COMMON_GIT_DIR="$(git -C "$REPO_DIR" rev-parse --path-format=absolute --git-common-dir)"
MAIN_REPO_DIR="$(cd "${COMMON_GIT_DIR}/.." && pwd)"
WT_BASE="${MAIN_REPO_DIR}/.claude/worktrees"

UPSTREAM_REPO="stablyai/orca"
DEFAULT_PRS=(60402 48582 62609 39239 49250 50850 47675 47694 47695 64857 64859 64861)

MODE="status"
DO_PUSH=0
AI_RESOLVE=0
TARGET_PRS=()

usage() {
  cat <<'EOF'
Usage: sync-my-orca-prs [options] [PR_NUMBER ...]

Options:
  --status            Show state/mergeable/review status for my-orca PRs (default).
  --sync              Merge upstream/main into specified PRs (or all conflicting if none given) in temp worktrees.
  --ai-resolve        With --sync, invoke resolve-merge-with-agy.py (gemini-4-neon-high) on conflicts.
  --push              With --sync, push verified merge commits to origin (non-force). Default is local dry-run.
  -h, --help          Show this help.

Examples:
  sync-my-orca-prs
  sync-my-orca-prs --sync --ai-resolve --push 64857 64859 64861
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --status) MODE="status"; shift ;;
    --sync) MODE="sync"; shift ;;
    --ai-resolve) AI_RESOLVE=1; shift ;;
    --push) DO_PUSH=1; shift ;;
    -h|--help) usage; exit 0 ;;
    [0-9]*) TARGET_PRS+=("$1"); shift ;;
    *) echo "Unknown option: $1" >&2; usage >&2; exit 2 ;;
  esac
done

if [[ "${#TARGET_PRS[@]}" -eq 0 ]]; then
  TARGET_PRS=("${DEFAULT_PRS[@]}")
fi

query_pr() {
  local pr="$1"
  local line
  line="$(gh pr view "$pr" --repo "$UPSTREAM_REPO" \
    --json number,state,mergeable,reviewDecision,headRefName \
    --jq '"\(.number)\t\(.state)\t\(.mergeable)\t\(.reviewDecision // "-")\t\(.headRefName)"')"
  # GitHub computes mergeable lazily; retry once if UNKNOWN.
  if [[ "$line" == *$'\tUNKNOWN\t'* ]]; then
    sleep 1
    line="$(gh pr view "$pr" --repo "$UPSTREAM_REPO" \
      --json number,state,mergeable,reviewDecision,headRefName \
      --jq '"\(.number)\t\(.state)\t\(.mergeable)\t\(.reviewDecision // "-")\t\(.headRefName)"')"
  fi
  printf '%s\n' "$line"
}

if [[ "$MODE" == "status" ]]; then
  printf 'PR\tSTATE\tMERGEABLE\tREVIEW\tBRANCH\n'
  for pr in "${TARGET_PRS[@]}"; do
    query_pr "$pr"
  done
  exit 0
fi

git -C "$REPO_DIR" fetch upstream main

sync_one_pr() {
  local pr="$1"
  local info state mergeable _review branch
  info="$(query_pr "$pr")"
  IFS=$'\t' read -r _num state mergeable _review branch <<< "$info"
  if [[ "$state" != "OPEN" ]]; then
    echo "==> Skip #${pr} (state=${state})"
    return 0
  fi
  if [[ "$mergeable" == "MERGEABLE" ]]; then
    echo "==> Skip #${pr} (${branch}) — already MERGEABLE"
    return 0
  fi

  echo "==> Syncing #${pr} (${branch}, currently ${mergeable})..."
  git -C "$REPO_DIR" fetch origin "$branch"
  mkdir -p "$WT_BASE"
  local wt_dir="${WT_BASE}/sync-pr-${pr}-$$"
  cleanup_wt() {
    git -C "$REPO_DIR" worktree remove --force "$wt_dir" >/dev/null 2>&1 || rm -rf "$wt_dir"
  }
  trap cleanup_wt RETURN

  git -C "$REPO_DIR" worktree add --detach "$wt_dir" "origin/${branch}"
  if ! git -C "$wt_dir" merge --no-ff upstream/main -m "Merge upstream/main into ${branch}"; then
    if [[ "$AI_RESOLVE" -ne 1 ]]; then
      echo "ERROR: Merge conflict in #${pr} (${branch}). Re-run with --ai-resolve or resolve manually." >&2
      return 1
    fi
    python3 -B "${SCRIPT_DIR}/resolve-merge-with-agy.py" \
      --repo-dir "$wt_dir" \
      --target-tag "upstream/main"
    git -C "$wt_dir" add -A -- src mobile config
    if [[ -n "$(git -C "$wt_dir" diff --name-only --diff-filter=U)" ]]; then
      echo "ERROR: Unresolved conflicts remain in #${pr}." >&2
      return 1
    fi
    git -C "$wt_dir" commit -m "Merge upstream/main into ${branch}"
  fi

  (
    cd "$wt_dir"
    pnpm install --frozen-lockfile
    pnpm tc:node
    pnpm tc:web
  )

  if [[ "$DO_PUSH" -eq 1 ]]; then
    git -C "$wt_dir" push origin "HEAD:refs/heads/${branch}"
    echo "==> Pushed #${pr} (${branch})."
  else
    echo "==> Verified #${pr} (${branch}) locally (dry-run; pass --push to push to origin)."
  fi
}

FAILURES=0
for pr in "${TARGET_PRS[@]}"; do
  if ! sync_one_pr "$pr"; then
    FAILURES=$((FAILURES + 1))
  fi
done
if [[ "$FAILURES" -gt 0 ]]; then
  echo "ERROR: ${FAILURES} PR(s) failed to sync." >&2
  exit 1
fi
