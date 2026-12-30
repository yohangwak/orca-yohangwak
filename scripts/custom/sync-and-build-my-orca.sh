#!/usr/bin/env bash
set -euo pipefail

# Sync my-orca with upstream/main (optionally resolving merge conflicts with AI),
# build Apple Silicon Orca Custom.app stamped with the latest stable upstream semver,
# sign & verify it, install or stage locally, and optionally deploy to Mac-Office/MacBook
# and push a release tag to yohangwak/orca-yohangwak (triggering Windows + macOS CI releases).

# rustup first: Homebrew's own cargo ignores the version pinned in native/rust-toolchain.toml.
export PATH="/opt/homebrew/opt/rustup/bin:/opt/homebrew/bin:/opt/homebrew/opt/node@24/bin:/Users/yohan/Library/pnpm:/Users/yohan/.local/bin:$PATH"
export TMPDIR="/private/tmp"
export PYTHONDONTWRITEBYTECODE=1
export ORCA_BACKGROUND_LAUNCH=1
export CSC_IDENTITY_AUTO_DISCOVERY=false
ulimit -n 10240 2>/dev/null || true # launchd starts jobs at 256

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
SOURCE_DIR="$(cd "${SCRIPT_DIR}/../.." && pwd)"
STATE_DIR="${HOME}/.local/share/orca-custom"
# Merges and builds run in their own clone, so work in SOURCE_DIR never blocks an update.
# ORCA_CUSTOM_BRANCH and ORCA_CUSTOM_MERGE_TARGET let a scratch worktree rehearse one in place.
if [[ -n "${ORCA_CUSTOM_BRANCH:-}" ]]; then
  REPO_DIR="$SOURCE_DIR"
  STATE_DIR="${SOURCE_DIR}/dist/rehearsal-state"
else
  REPO_DIR="${STATE_DIR}/build"
fi
LOCK_DIR="${STATE_DIR}/lock"
READY_FILE="${STATE_DIR}/ready"
FAILED_FILE="${STATE_DIR}/failed"
PUBLISHED_FILE="${STATE_DIR}/published"
TARGET_APP="/Applications/Orca Custom.app"
STAGING_APP="/Applications/.Orca Custom.app.staging"
PREPARED_APP="${REPO_DIR}/dist/Orca Custom.app"
NEXT_APP="${REPO_DIR}/dist/next/Orca Custom.app"
REMOTE_MACS=("Mac-Office" "MacBook")
CUSTOM_REMOTE="custom"
CUSTOM_REPO_SLUG="yohangwak/orca-yohangwak"
LOG_DIR="${HOME}/Library/Logs/orca-custom"
PREVIOUS_APP="/Applications/.Orca Custom.app.previous"
DEPLOY_MARKER="${STATE_DIR}/deploy-after-install"
MERGE_CHECKS="${SCRIPT_DIR}/merge-checks.py"

SYNC_UPSTREAM=1
AI_RESOLVE=0
DEPLOY_ALL=0
FORCE_REPLACE=0
VERIFY_ONLY=0
STAGE_ONLY=0
INSTALL_STAGED=0
DEPLOY_INSTALLED=0
PREPARE=0
USE_PREPARED=0

usage() {
  cat <<'EOF'
Usage: update-orca-custom [options]

Options:
  --no-sync         Skip git fetch/merge from upstream/main and rebuild current HEAD.
  --ai-resolve      On merge conflict with upstream/main, invoke agy (gemini-4-neon-high subscription) to resolve + verify before aborting.
  --stage-only      Build, sign, and verify into dist/Orca Custom.app without touching /Applications/Orca Custom.app.
  --prepare         Hourly job: when upstream released something newer than the installed app, build it ahead of time.
  --use-prepared    With --stage-only: take the build --prepare already finished, even if upstream has released again since.
  --install-staged  Atomically install the already-built dist/Orca Custom.app into /Applications/Orca Custom.app.
  --deploy-all      After this Mac has run the new app for a minute, deploy it to Mac-Office & MacBook (if reachable) and push the release tag.
  --deploy-installed  Wait for the installed app to run, then deploy it (started by --install-staged).
  --force           Replace /Applications/Orca Custom.app even if it appears to be running.
  --verify-only     Verify currently installed /Applications/Orca Custom.app without building.
  -h, --help        Show this help.
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --no-sync) SYNC_UPSTREAM=0; shift ;;
    --ai-resolve) AI_RESOLVE=1; shift ;;
    --deploy-all) DEPLOY_ALL=1; shift ;;
    --stage-only) STAGE_ONLY=1; shift ;;
    --install-staged) INSTALL_STAGED=1; shift ;;
    --deploy-installed) DEPLOY_INSTALLED=1; shift ;;
    --prepare) PREPARE=1; STAGE_ONLY=1; AI_RESOLVE=1; shift ;;
    --use-prepared) USE_PREPARED=1; shift ;;
    --force) FORCE_REPLACE=1; shift ;;
    --verify-only) VERIFY_ONLY=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown option: $1" >&2; usage >&2; exit 2 ;;
  esac
done

mkdir -p "$STATE_DIR"

open_run_log() {
  mkdir -p "$LOG_DIR"
  RUN_LOG="${LOG_DIR}/$(date +%Y%m%d-%H%M%S)$1.log"
  exec > >(tee -a "$RUN_LOG") 2> >(tee -a "$RUN_LOG" >&2)
  ls -t "$LOG_DIR"/*.log 2>/dev/null | tail -n +61 | while IFS= read -r old; do rm -f "$old"; done || true
}

lock_owner() {
  local pid
  pid="$(cat "${LOCK_DIR}/pid" 2>/dev/null || true)"
  [[ -n "$pid" ]] && kill -0 "$pid" 2>/dev/null && ps -o command= -p "$pid" | grep -qE 'sync-and-build-my-orca|update-orca-custom' && echo "$pid"
}

take_lock() {
  mkdir "$LOCK_DIR" 2>/dev/null || return 1
  echo "$$" > "${LOCK_DIR}/pid"
  printf '%s\n' "${RUN_LOG:-}" > "${LOCK_DIR}/log"
  trap on_exit EXIT
}

on_exit() {
  local rc=$? reason
  if [[ "$PREPARE" -eq 1 && "$rc" -ne 0 ]]; then
    printf '%s %s %s\n' "$ATTEMPT_KEY" "$((FAILED_COUNT + 1))" "$(date +%s)" > "$FAILED_FILE"
    # The first two failures retry by themselves.
    if [[ "$FAILED_COUNT" -ge 2 ]]; then
      reason="$(sed -n 's/^ERROR: //p' "$RUN_LOG" | tail -n 1 | cut -c1-150 | tr -d '"\\')"
      osascript -e "display notification \"${reason:-로그를 확인해 주세요}\" with title \"Orca Custom ${LATEST_TAG} 미리 준비 실패\" subtitle \"지금 쓰는 버전은 그대로입니다\"" >/dev/null 2>&1 || true
    fi
  fi
  [[ "$(cat "${LOCK_DIR}/pid" 2>/dev/null || true)" != "$$" ]] || rm -rf "$LOCK_DIR"
}

# Follow a running build instead of starting a second one.
wait_for_lock() {
  local pid follower
  while ! take_lock; do
    if pid="$(lock_owner)"; then
      echo "==> An update is already being prepared; following it..."
      tail -n +1 -F "$(cat "${LOCK_DIR}/log")" 2>/dev/null & follower=$!
      while kill -0 "$pid" 2>/dev/null; do sleep 1; done
      sleep 1
      kill "$follower" 2>/dev/null || true
      wait "$follower" 2>/dev/null || true
    else
      sleep 2
      lock_owner >/dev/null || rm -rf "$LOCK_DIR"
    fi
  done
}

app_version() {
  /usr/libexec/PlistBuddy -c "Print :CFBundleShortVersionString" "$1/Contents/Info.plist" 2>/dev/null || true
}

# Ready = built for this release, and holding every commit now on my-orca.
is_ready() {
  local tag sha
  [[ -f "$READY_FILE" ]] || return 1
  read -r tag sha < "$READY_FILE"
  [[ "$tag" == "$LATEST_TAG" && "$(app_version "$PREPARED_APP")" == "${LATEST_TAG#v}+custom.${sha:0:12}" ]] \
    && git -C "$REPO_DIR" merge-base --is-ancestor "$(git -C "$SOURCE_DIR" rev-parse my-orca)" "$sha" 2>/dev/null
}

has_prepared_update() {
  local tag sha prepared
  [[ -f "$READY_FILE" ]] || return 1
  read -r tag sha < "$READY_FILE"
  prepared="$(app_version "$PREPARED_APP")"
  [[ "$prepared" == "${tag#v}+custom.${sha:0:12}" && "$prepared" != "$(app_version "$TARGET_APP")" ]]
}

sync_build_clone() {
  if [[ ! -d "${REPO_DIR}/.git" ]]; then
    echo "==> Creating the build folder ${REPO_DIR}..."
    git clone -q -b my-orca "$SOURCE_DIR" "$REPO_DIR"
  fi
  cd "$REPO_DIR"
  local name
  for name in upstream "$CUSTOM_REMOTE"; do
    git remote get-url "$name" >/dev/null 2>&1 || git remote add "$name" "$(git -C "$SOURCE_DIR" remote get-url "$name")"
  done
  # Nobody works here; whatever is left over is from a run that was killed.
  git merge --abort 2>/dev/null || true
  git reset -q --hard
  git clean -fdq -- src mobile config
  git fetch -q origin my-orca
  if ! git merge -q --no-edit origin/my-orca; then
    git merge --abort || true
    echo "ERROR: my-orca and the prepared update changed the same lines. Merge ${REPO_DIR} into my-orca by hand." >&2
    exit 1
  fi
}

# Never touch /Applications/Orca.app; only check the Orca Custom GUI binary (ignore persistent daemon-hosted orca-provider-exec wrappers).
if [[ "$VERIFY_ONLY" -ne 1 && "$STAGE_ONLY" -ne 1 && "$DEPLOY_INSTALLED" -ne 1 && "$FORCE_REPLACE" -ne 1 ]]; then
  if pgrep -f '^/Applications/Orca Custom\.app/Contents/MacOS/Orca($| )' >/dev/null 2>&1; then
    echo "ERROR: /Applications/Orca Custom.app is currently running. Quit it (Cmd+Q) first, use --stage-only, or pass --force." >&2
    exit 1
  fi
fi

# The app that passed its checks and runs here is what other Macs download; CI only fills in Windows.
# Signed like the CI build, so the permissions those Macs granted stay valid.
make_release_zip() {
  local app="$1" out="$2" copy="$2/Orca Custom.app" cu="$2/Orca Custom.app/Contents/Resources/Orca Computer Use.app"
  ditto "$app" "$copy" \
    && codesign --force --deep --sign - "$copy" \
    && { [[ ! -d "$cu" ]] || codesign --force --sign - -r='designated => identifier "com.stablyai.orca.computer-use"' "$cu"; } \
    && codesign --force --sign - -r='designated => identifier "com.stablyai.orca"' "$copy" \
    && codesign --verify --deep --strict "$copy" \
    && node "${SCRIPT_DIR}/check-app-boots.mjs" "$copy" "$(app_version "$app")" \
    && ditto -c -k --sequesterRsrc --keepParent "$copy" "$out/orca-yohangwak-mac-arm64.zip"
}

publish_mac_zip() {
  local tag="$1" zip="$2" attempt
  for attempt in 1 2 3; do
    if gh release view "$tag" --repo "$CUSTOM_REPO_SLUG" >/dev/null 2>&1; then
      gh release upload "$tag" "$zip" --repo "$CUSTOM_REPO_SLUG" --clobber && return 0
    else
      gh release create "$tag" "$zip" --repo "$CUSTOM_REPO_SLUG" --verify-tag \
        --title "Orca Custom ${tag}" --notes "Orca Custom ${tag}" && return 0
    fi
    sleep $((attempt * 15))
  done
  return 1
}

# GitHub fails a run now and then for its own reasons; one more try has always been enough.
finish_release_run() {
  local tag="$1" run state _
  for _ in $(seq 1 120); do
    read -r run state <<< "$(gh run list --repo "$CUSTOM_REPO_SLUG" --workflow custom-release.yml --branch "$tag" --limit 1 \
      --json databaseId,status,conclusion,attempt \
      --jq '.[0] | "\(.databaseId) \(.status)-\(.conclusion)-\(.attempt)"' 2>/dev/null)" || true
    case "${state:-}" in
      completed-success-*) echo "==> Release ${tag} is complete."; return 0 ;;
      completed-*-1) echo "==> The release build failed; trying it once more..."; gh run rerun "$run" --failed --repo "$CUSTOM_REPO_SLUG" || return 1 ;;
      completed-*) return 1 ;;
    esac
    sleep 30
  done
  return 1
}

is_published() { [[ "$(cat "$PUBLISHED_FILE" 2>/dev/null || true)" == "$1" ]]; }

# Offers the app as an update on every computer. Runs as soon as a build has passed, so none waits for this Mac.
publish_app() {
  local app="$1" version="$2" dir rc=0
  ! is_published "v${version/+custom./-custom.}" || return 0
  dir="$(mktemp -d "${TMPDIR:-/tmp}/orca-custom-release.XXXXXX")"
  make_release_zip "$app" "$dir" || rm -f "$dir/orca-yohangwak-mac-arm64.zip"
  publish_release "$version" "$dir/orca-yohangwak-mac-arm64.zip" || rc=1
  rm -rf "$dir"
  return "$rc"
}

# Macs where Orca Custom is closed get it without anyone pressing anything.
install_on_idle_macs() {
  local app="$1" version="$2" host dir
  dir="$(mktemp -d "${TMPDIR:-/tmp}/orca-custom-deploy.XXXXXX")"
  if ! make_release_zip "$app" "$dir"; then
    echo "WARN: could not prepare the app for other Macs." >&2
    rm -rf "$dir"
    return 0
  fi
  echo "==> Deploying Orca Custom.app to remote Macs..."
  for host in "${REMOTE_MACS[@]}"; do
    if ! ssh -o BatchMode=yes -o ConnectTimeout=4 "$host" "true" >/dev/null 2>&1; then
      echo "WARN: ${host} unreachable over SSH; skipping." >&2
      continue
    fi
    if [[ "$(ssh -o BatchMode=yes "$host" "defaults read '/Applications/Orca Custom.app/Contents/Info' CFBundleShortVersionString" 2>/dev/null)" == "$version" ]]; then
      echo "==> ${host} already has ${version}."
      continue
    fi
    # Swapping a running app breaks it; that Mac gets the release through its own update button.
    if ssh -o BatchMode=yes "$host" "pgrep -f '^/Applications/Orca Custom\\.app/Contents/MacOS/Orca(\$| )' >/dev/null"; then
      echo "==> ${host} is using Orca Custom; it will update from the release instead."
      continue
    fi
    echo "==> Deploying to ${host}..."
    COPYFILE_DISABLE=1 tar -C "$dir" -czf - "Orca Custom.app" | ssh -o BatchMode=yes "$host" '
      set -euo pipefail
      rm -rf "/Applications/.Orca Custom.app.staging"
      mkdir -p "/Applications/.Orca Custom.app.staging"
      tar -C "/Applications/.Orca Custom.app.staging" -xzf -
      xattr -cr "/Applications/.Orca Custom.app.staging/Orca Custom.app" 2>/dev/null || true
      codesign --verify --deep --strict "/Applications/.Orca Custom.app.staging/Orca Custom.app"
      rm -rf "/Applications/.Orca Custom.app.previous"
      [ ! -d "/Applications/Orca Custom.app" ] || mv "/Applications/Orca Custom.app" "/Applications/.Orca Custom.app.previous"
      mv "/Applications/.Orca Custom.app.staging/Orca Custom.app" "/Applications/Orca Custom.app"
      rmdir "/Applications/.Orca Custom.app.staging"
      codesign --verify --deep --strict "/Applications/Orca Custom.app"
    ' || echo "WARN: Failed deploying to ${host}; continuing." >&2
  done
  rm -rf "$dir"
}

publish_release() {
  local version="$1" zip="$2" sha tag
  sha="$(git rev-parse --verify "${version##*custom.}^{commit}")" || return 1
  tag="v${version/+custom./-custom.}"
  if ! git remote get-url "$CUSTOM_REMOTE" >/dev/null 2>&1; then
    echo "WARN: Git remote '${CUSTOM_REMOTE}' not configured; skipping GitHub Release push." >&2
    return 0
  fi
  echo "==> Pushing ${sha:0:12} -> ${CUSTOM_REMOTE}/main and tag ${tag} (triggers Windows + macOS CI release)..."
  git fetch -q "$CUSTOM_REMOTE" main || return 1
  if ! git merge-base --is-ancestor "$sha" "refs/remotes/${CUSTOM_REMOTE}/main"; then
    git push "$CUSTOM_REMOTE" "${sha}:refs/heads/main" || return 1
  fi
  if ! git rev-parse -q --verify "refs/tags/${tag}" >/dev/null; then
    git tag "$tag" "$sha"
  fi
  git push "$CUSTOM_REMOTE" "refs/tags/${tag}" || return 1
  if [[ -f "$zip" ]] && publish_mac_zip "$tag" "$zip"; then
    echo "$tag" > "$PUBLISHED_FILE"
    echo "==> Every computer can update to ${tag} now."
  else
    echo "WARN: could not publish this Mac's app; other Macs wait for the CI build." >&2
  fi

  # Fallback dispatch if GitHub Actions did not trigger automatically on tag push.
  if command -v gh >/dev/null 2>&1; then
    sleep 6
    local runs
    runs="$(gh run list --repo "$CUSTOM_REPO_SLUG" --workflow custom-release.yml --limit 5 --json headBranch,headSha \
      --jq "[.[] | select(.headBranch == \"${tag}\" or .headSha == \"${sha}\")] | length" 2>/dev/null || echo 0)"
    if [[ "${runs:-0}" -eq 0 ]]; then
      echo "==> Tag push did not trigger Actions yet; dispatching custom-release.yml for ${tag}..."
      gh workflow run custom-release.yml --repo "$CUSTOM_REPO_SLUG" --ref main -f tag="$tag" || true
    fi
  fi
}

# An update that passed but did not reach GitHub is offered again on the next hourly run.
publish_prepared() {
  local tag sha version
  read -r tag sha < "$READY_FILE"
  version="${tag#v}+custom.${sha:0:12}"
  tag="v${version/+custom./-custom.}"
  ! is_published "$tag" || return 0
  [[ -n "${RUN_LOG:-}" ]] || open_run_log -publish
  cd "$REPO_DIR"
  if publish_app "$PREPARED_APP" "$version" && is_published "$tag"; then
    finish_release_run "$tag" || echo "WARN: the release build did not finish; Windows keeps its version." >&2
  else
    echo "WARN: ${version} is ready here but not published yet; trying again in an hour." >&2
  fi
}

running_app_version() {
  "${TARGET_APP}/Contents/Resources/bin/orca" status --json 2>/dev/null | node -e '
    const { result: r } = JSON.parse(require("node:fs").readFileSync(0, "utf8"))
    if (r.app?.desktopWindowStatus === "available" && r.runtime?.state === "ready") console.log(r.runtime.appVersion)
  ' 2>/dev/null || true
}

if [[ "$DEPLOY_INSTALLED" -eq 1 ]]; then
  open_run_log -deploy
  cd "$REPO_DIR"
  WANTED_VER="$(cat "$DEPLOY_MARKER" 2>/dev/null || true)"
  if [[ -z "$WANTED_VER" ]]; then
    echo "ERROR: nothing is waiting to be deployed." >&2
    exit 1
  fi
  for _ in $(seq 1 60); do
    [[ "$(running_app_version)" == "$WANTED_VER" ]] && break
    sleep 5
  done
  sleep 60
  if [[ "$(running_app_version)" != "$WANTED_VER" ]]; then
    echo "ERROR: ${WANTED_VER} is not running here. Previous app: ${PREVIOUS_APP}" >&2
    osascript -e 'display notification "새 버전이 이 맥에서 켜진 것을 확인하지 못했습니다. 다른 컴퓨터는 업데이트를 잠시 미뤄 주세요." with title "Orca Custom"' >/dev/null 2>&1 || true
    exit 1
  fi
  # The merge reaches the working folder only now that its app is known to run.
  if ! { git -C "$SOURCE_DIR" fetch -q "$REPO_DIR" my-orca \
    && [[ "$(git -C "$SOURCE_DIR" rev-parse --abbrev-ref HEAD)" == my-orca ]] \
    && git -C "$SOURCE_DIR" merge -q --ff-only "$(git rev-parse "${WANTED_VER##*custom.}^{commit}")"; }; then
    echo "WARN: ${SOURCE_DIR} could not move to ${WANTED_VER}; the next update merges it again." >&2
  fi
  publish_app "$TARGET_APP" "$WANTED_VER" || echo "WARN: could not publish ${WANTED_VER}." >&2
  install_on_idle_macs "$TARGET_APP" "$WANTED_VER"
  rm -f "$DEPLOY_MARKER"
  echo "DONE: deployed ${WANTED_VER}"
  finish_release_run "v${WANTED_VER/+custom./-custom.}" || echo "WARN: the release build did not finish; Windows keeps its version." >&2
  exit 0
fi

# Resolve latest stable desktop release tag (e.g. v1.4.308 -> 1.4.308).
LATEST_TAG=""
if command -v gh >/dev/null 2>&1; then
  LATEST_TAG="$(gh release list --repo stablyai/orca --exclude-pre-releases --limit 15 --json tagName \
    --jq '[.[] | select(.tagName | test("^v[0-9]+\\.[0-9]+\\.[0-9]+$"))][0].tagName' 2>/dev/null || true)"
fi
if [[ -z "$LATEST_TAG" ]]; then
  LATEST_TAG="$(git -C "$SOURCE_DIR" tag -l 'v[0-9]*.[0-9]*.[0-9]*' --sort=-v:refname | grep -E '^v[0-9]+\.[0-9]+\.[0-9]+$' | head -n 1 || true)"
fi
if [[ -n "$LATEST_TAG" ]]; then
  BASE_VER="${LATEST_TAG#v}"
else
  BASE_VER="$(node -p "JSON.parse(require('node:fs').readFileSync(process.argv[1],'utf8')).version" "${SOURCE_DIR}/package.json")"
  LATEST_TAG="v${BASE_VER}"
fi

stage_merge_changes() {
  local extra_paths=("$@")
  for path in "${extra_paths[@]}"; do
    [[ -z "$path" ]] && continue
    if [[ -e "$path" || -L "$path" ]] || git ls-files --error-unmatch -- "$path" >/dev/null 2>&1; then
      git add -A -- "$path" || return 1
    fi
  done
  local status_paths=()
  while IFS= read -r -d '' entry; do
    local code="${entry:0:2}"
    local path="${entry:3}"
    if [[ "$code" == R* || "$code" == C* ]]; then
      IFS= read -r -d '' _old_path || true
    fi
    # Skip paths already cleanly staged by git merge (e.g. 'D ', 'M ', 'A ', 'R ').
    [[ "${code:1:1}" == " " ]] && continue
    [[ -n "$path" ]] && status_paths+=("$path")
  done < <(git status --porcelain -z -- src mobile config || true)
  for path in "${status_paths[@]}"; do
    if [[ -e "$path" || -L "$path" ]] || git ls-files --error-unmatch -- "$path" >/dev/null 2>&1; then
      git add -A -- "$path" || return 1
    fi
  done
}

verify_merge_tree() {
  local err_log="$1" dir name failed=0
  : > "$err_log"
  dir="$(mktemp -d "${TMPDIR:-/tmp}/my-orca-verify.XXXXXX")"

  echo "==> Verifying AI-resolved merge (features kept + typecheck + lint + custom tests)..."
  if ! { pnpm install --frozen-lockfile && pnpm -C mobile install --frozen-lockfile; } >"$dir/install" 2>&1; then
    cat "$dir/install" >>"$err_log"
    failed=1
  fi

  local lint_files=() desktop_tests=() mobile_tests=()
  while IFS= read -r f; do
    [[ -n "$f" && -f "$f" ]] && lint_files+=("$f")
  done < <(git diff --cached --name-only --diff-filter=ACMR "$MERGE_TARGET" -- '*.ts' '*.tsx' '*.mts' '*.cts' '*.js' '*.mjs' '*.cjs' || true)
  while IFS= read -r f; do
    case "$f" in
      mobile/*) mobile_tests+=("${f#mobile/}") ;;
      ?*) desktop_tests+=("$f") ;;
    esac
  done < <(python3 -B "$MERGE_CHECKS" tests)

  local names=(kept typecheck mobile rpc lint tests mobile-tests) pids=()
  python3 -B "$MERGE_CHECKS" kept "$KEPT_FROM" "$MERGE_TARGET" >"$dir/kept" 2>&1 & pids+=($!)
  pnpm run typecheck >"$dir/typecheck" 2>&1 & pids+=($!)
  pnpm -C mobile typecheck >"$dir/mobile" 2>&1 & pids+=($!)
  pnpm run verify:rpc-params-catalog >"$dir/rpc" 2>&1 & pids+=($!)
  { [[ "${#lint_files[@]}" -eq 0 ]] || printf '%s\0' "${lint_files[@]}" | xargs -0 -n 1000 pnpm exec oxlint; } >"$dir/lint" 2>&1 & pids+=($!)
  { [[ "${#desktop_tests[@]}" -gt 0 ]] && pnpm test "${desktop_tests[@]}" --maxWorkers=4; } >"$dir/tests" 2>&1 & pids+=($!)
  { [[ "${#mobile_tests[@]}" -gt 0 ]] && pnpm -C mobile test "${mobile_tests[@]}"; } >"$dir/mobile-tests" 2>&1 & pids+=($!)
  local i
  for i in "${!pids[@]}"; do
    name="${names[$i]}"
    if wait "${pids[$i]}"; then
      echo "    ok   ${name}"
      grep '^note:' "$dir/$name" || true
    else
      echo "    FAIL ${name}"
      { echo "### ${name}"; tail -n 120 "$dir/$name"; } >>"$err_log"
      failed=1
    fi
  done
  rm -rf "$dir"

  if [[ "$failed" -ne 0 ]]; then
    tail -n 120 "$err_log" >&2 || true
    return 1
  fi
  return 0
}

AI_FAIL_REASON=""

run_ai_resolver() {
  local ai_log
  ai_log="$(mktemp "${TMPDIR:-/tmp}/my-orca-ai-resolver.XXXXXX")"
  if python3 -B "${SCRIPT_DIR}/resolve-merge-with-agy.py" --repo-dir "$REPO_DIR" "$@" 2>&1 | tee "$ai_log"; then
    rm -f "$ai_log"
    return 0
  fi
  AI_FAIL_REASON="$(sed -n 's/^resolve-merge-with-agy: //p' "$ai_log" | tail -n 1)"
  rm -f "$ai_log"
  return 1
}

resolve_merge_with_ai() {
  local target_tag="$1"
  local conflicts=()
  while IFS= read -r f; do
    [[ -n "$f" ]] && conflicts+=("$f")
  done < <(git diff --name-only --diff-filter=U || true)

  if [[ "${#conflicts[@]}" -eq 0 ]]; then
    return 0
  fi

  local upstream_deleted=()
  for f in "${conflicts[@]}"; do
    [[ -n "$(git ls-files -u -- "$f" | awk '$3 == 3')" ]] || upstream_deleted+=("$f")
  done

  echo "==> Resolving merge conflicts with agy (gemini-4-neon-high subscription, ${target_tag}):"
  printf '  - %s\n' "${conflicts[@]}"

  if ! run_ai_resolver --target-tag "$target_tag" "${@:2}"; then
    return 1
  fi

  # Verify no git conflict markers remain in any existing conflicted file before staging.
  local existing_conflicts=()
  for f in "${conflicts[@]}"; do
    [[ -f "$f" ]] && existing_conflicts+=("$f")
  done
  if [[ "${#existing_conflicts[@]}" -gt 0 ]]; then
    local marker_hits=""
    marker_hits="$(grep -nE '^(<{7}|={7}|>{7})' "${existing_conflicts[@]}" 2>/dev/null || true)"
    if [[ -n "$marker_hits" ]]; then
      echo "ERROR: Conflict markers still remain after AI edit:" >&2
      echo "$marker_hits" >&2
      AI_FAIL_REASON="conflict markers remain"
      return 1
    fi
  fi

  # The AI cannot delete files; a leftover would conflict again on the next update.
  for f in ${upstream_deleted[@]+"${upstream_deleted[@]}"}; do
    echo "    removing ${f} (deleted upstream)"
    git rm -qf -- "$f" || return 1
  done

  # Stage resolved conflict files + any modified/new/deleted helper files under src/, mobile/, or config/.
  stage_merge_changes "${conflicts[@]}" || return 1

  if [[ -n "$(git diff --name-only --diff-filter=U)" ]]; then
    echo "ERROR: Unresolved conflict files remain after staging." >&2
    return 1
  fi

}

verify_and_commit_merge() {
  local target_tag="$1" fix_message="${2:-chore(custom): fix checks for $1}"
  local verify_err_log
  verify_err_log="$(mktemp "${TMPDIR:-/tmp}/my-orca-merge-verify.XXXXXX")"
  local fix_pass=0
  while ! verify_merge_tree "$verify_err_log"; do
    fix_pass=$((fix_pass + 1))
    if [[ "$AI_RESOLVE" -ne 1 || "$fix_pass" -gt 2 ]]; then
      AI_FAIL_REASON="checks still fail: $(grep -m 1 -E 'error TS[0-9]+|[Ee]rror:|error |FAIL ' "$verify_err_log" | cut -c1-160 || true)"
      rm -f "$verify_err_log"
      return 1
    fi
    echo "==> Verification failed after pass ${fix_pass}; running AI error-fix pass ${fix_pass}/2 (gemini-4-neon-high)..."
    if ! run_ai_resolver --target-tag "$target_tag" --fix-errors-file "$verify_err_log"; then
      rm -f "$verify_err_log"
      return 1
    fi
    stage_merge_changes || { rm -f "$verify_err_log"; return 1; }
  done
  rm -f "$verify_err_log"

  if git rev-parse -q --verify MERGE_HEAD >/dev/null; then
    git commit -m "Merge upstream/main (${target_tag}) into my-orca" || return 1
  elif ! git diff --cached --quiet; then
    git commit -m "$fix_message" || return 1
  fi
}

# Some releases ship a fix upstream/main does not have. We carry it for that release only:
# it comes out before the next merge, so our code never drifts from upstream over it.
drop_stale_release_only() {
  local commit shas
  read -r commit shas <<< "$(python3 -B "$MERGE_CHECKS" active-pick)" || true
  HAS_RELEASE_ONLY="$shas"
  [[ -n "$commit" && "$shas" != "$RELEASE_ONLY_SHAS" ]] || return 0
  echo "==> Removing the fixes carried only for the previous release..."
  if git revert --no-commit "$commit" \
    && git commit -q --allow-empty -m "chore(custom): drop fixes carried for the previous release" -m "Release-only-dropped: ${commit}"; then
    HAS_RELEASE_ONLY=""
    KEPT_FROM="$(git rev-parse HEAD)"
  else
    git reset -q --hard "$PRE_SYNC_HEAD"
    echo "WARN: could not remove ${commit:0:12}; it stays." >&2
  fi
}

apply_release_only() {
  [[ -n "$RELEASE_ONLY_SHAS" && -z "$HAS_RELEASE_ONLY" ]] || return 0
  local sha trailers=""
  KEPT_FROM="$(git rev-parse HEAD)"
  echo "==> Adding fixes only ${LATEST_TAG} has:"
  sed 's/^/  - /' <<< "$RELEASE_ONLY"
  for sha in $RELEASE_ONLY_SHAS; do
    trailers+="Release-only: ${sha}"$'\n'
    git cherry-pick --no-commit "$sha" && continue
    [[ "$AI_RESOLVE" -eq 1 && -n "$(git diff --name-only --diff-filter=U)" ]] || return 1
    resolve_merge_with_ai "$LATEST_TAG" --picked-commit "$sha" || return 1
  done
  ! git diff --cached --quiet || return 0
  verify_and_commit_merge "$LATEST_TAG" "fix(custom): carry fixes only ${LATEST_TAG} has"$'\n\n'"${trailers}"
}

USE_READY=0
if [[ "$VERIFY_ONLY" -eq 1 ]]; then
  cd "$SOURCE_DIR"
elif [[ "$INSTALL_STAGED" -eq 1 ]]; then
  open_run_log -install
  cd "$REPO_DIR"
else
  if [[ "$PREPARE" -eq 1 ]]; then
    INSTALLED_BASE="$(app_version "$TARGET_APP")"
    INSTALLED_BASE="${INSTALLED_BASE%%+*}"
    # Without GitHub the newest known tag can be older than the installed app.
    [[ "$(printf '%s\n' "$INSTALLED_BASE" "$BASE_VER" | sort -V | tail -n 1)" != "$INSTALLED_BASE" ]] || exit 0
    if is_ready; then
      publish_prepared
      exit 0
    fi
    ! lock_owner >/dev/null || exit 0
    ATTEMPT_KEY="${LATEST_TAG} $(git -C "$SOURCE_DIR" rev-parse my-orca)"
    FAILED_COUNT=0
    if [[ -f "$FAILED_FILE" ]] && read -r failed_tag failed_sha failed_count failed_at < "$FAILED_FILE" \
      && [[ "${failed_tag} ${failed_sha}" == "$ATTEMPT_KEY" ]]; then
      FAILED_COUNT="$failed_count"
      if [[ "$failed_count" -ge 3 || $(($(date +%s) - failed_at)) -lt 10800 ]]; then
        exit 0
      fi
    fi
    open_run_log -prepare
  else
    open_run_log ""
  fi
  if [[ "$USE_PREPARED" -eq 1 && "$STAGE_ONLY" -eq 1 ]] && has_prepared_update; then
    USE_READY=1
    read -r LATEST_TAG READY_SHA < "$READY_FILE"
    BASE_VER="${LATEST_TAG#v}"
    cd "$REPO_DIR"
    echo "==> ${LATEST_TAG} was built and checked ahead of time; using it."
  else
    wait_for_lock
  fi
  if [[ "$USE_READY" -eq 1 ]]; then
    :
  elif [[ "$STAGE_ONLY" -eq 1 && "$SYNC_UPSTREAM" -eq 1 ]] && is_ready; then
    USE_READY=1
    read -r _ READY_SHA < "$READY_FILE"
    cd "$REPO_DIR"
    echo "==> ${LATEST_TAG} was built and checked ahead of time; using it."
  elif [[ "$REPO_DIR" == "$SOURCE_DIR" ]]; then
    cd "$REPO_DIR"
    if [[ "$(git rev-parse --abbrev-ref HEAD)" != "$ORCA_CUSTOM_BRANCH" || -n "$(git status --porcelain)" ]]; then
      echo "ERROR: a rehearsal needs a clean tree on ${ORCA_CUSTOM_BRANCH}." >&2
      exit 1
    fi
  else
    sync_build_clone
  fi
fi

PRE_SYNC_HEAD="$(git rev-parse HEAD)"
KEPT_FROM="$PRE_SYNC_HEAD"
DID_SYNC_MERGE=0
MERGE_TARGET=""

if [[ "$VERIFY_ONLY" -ne 1 && "$INSTALL_STAGED" -ne 1 && "$USE_READY" -ne 1 && "$SYNC_UPSTREAM" -eq 1 ]]; then
  echo "==> Fetching upstream/main..."
  git fetch upstream main "refs/tags/${LATEST_TAG}:refs/tags/${LATEST_TAG}"
  MERGE_TARGET="${ORCA_CUSTOM_MERGE_TARGET:-$(python3 -B "$MERGE_CHECKS" target "$LATEST_TAG")}"
  RELEASE_ONLY="$(python3 -B "$MERGE_CHECKS" release-only "$LATEST_TAG")"
  RELEASE_ONLY_SHAS="$(awk 'NF {printf "%s%s", s, $1; s=" "}' <<< "$RELEASE_ONLY")"
  drop_stale_release_only
  if git merge-base --is-ancestor "$MERGE_TARGET" HEAD; then
    echo "==> my-orca already contains everything in ${LATEST_TAG}."
    if ! verify_and_commit_merge "$LATEST_TAG"; then
      echo "ERROR: ${AI_FAIL_REASON:-checks failed, see log}" >&2
      git reset -q --hard "$PRE_SYNC_HEAD" || true
      git clean -fdq -- src mobile config || true
      exit 1
    fi
  else
    echo "==> Merging $(git rev-list --count "HEAD..${MERGE_TARGET}") commits up to ${MERGE_TARGET:0:12} (${LATEST_TAG})..."
    MERGE_OK=1
    if ! git merge --no-ff --no-commit "$MERGE_TARGET"; then
      if [[ "$AI_RESOLVE" -ne 1 ]]; then
        echo "ERROR: Merge conflict while syncing ${LATEST_TAG}. Resolve conflicts in $REPO_DIR (or re-run with --ai-resolve)." >&2
        exit 1
      fi
      resolve_merge_with_ai "$LATEST_TAG" || MERGE_OK=0
    fi
    if [[ "$MERGE_OK" -ne 1 ]] || ! verify_and_commit_merge "$LATEST_TAG"; then
      if FAILED_TREE="$(git write-tree 2>/dev/null)"; then
        git update-ref refs/custom/failed-merge "$(git commit-tree "$FAILED_TREE" -p HEAD -p "$MERGE_TARGET" -m "Merge upstream/main (${LATEST_TAG}) into my-orca")"
        echo "==> The merged code is kept at refs/custom/failed-merge in ${REPO_DIR}."
      fi
      echo "ERROR: Merge failed and was rolled back (${AI_FAIL_REASON:-see log})." >&2
      git merge --abort || true
      git reset --hard "$PRE_SYNC_HEAD" || true
      git clean -fd -- src mobile config || true
      exit 1
    fi
    DID_SYNC_MERGE=1
  fi
  if ! apply_release_only; then
    echo "WARN: building without them (${AI_FAIL_REASON:-they do not apply})." >&2
    git reset -q --hard "$KEPT_FROM"
    git clean -fdq -- src mobile config
  fi
fi

SHORT_SHA="$(git rev-parse --short=12 HEAD)"
[[ "$USE_READY" -ne 1 ]] || SHORT_SHA="${READY_SHA:0:12}"
BUILD_VER="${BASE_VER}+custom.${SHORT_SHA}"
BUILT_NEXT=0

if [[ "$INSTALL_STAGED" -eq 1 ]]; then
  if [[ ! -d "$PREPARED_APP" ]]; then
    echo "ERROR: Staged app not found at $PREPARED_APP. Run with --stage-only first." >&2
    exit 1
  fi
  echo "==> Installing staged ${PREPARED_APP} -> ${TARGET_APP}..."
  rm -rf "$STAGING_APP"
  ditto "$PREPARED_APP" "$STAGING_APP"
  codesign --verify --deep --strict "$STAGING_APP"
  rm -rf "$PREVIOUS_APP"
  [[ ! -d "$TARGET_APP" ]] || mv "$TARGET_APP" "$PREVIOUS_APP"
  mv "$STAGING_APP" "$TARGET_APP"
  rm -rf "$PREPARED_APP"
elif [[ "$VERIFY_ONLY" -ne 1 && "$USE_READY" -ne 1 ]]; then
  echo "==> Building Orca Custom ${BUILD_VER} (HEAD ${SHORT_SHA})..."

  echo "==> Syncing workspace dependencies..."
  pnpm install --frozen-lockfile
  pnpm -C mobile install --frozen-lockfile

  if [[ -f native/rust-toolchain.toml ]]; then
    echo "==> Installing the Rust version this release pins..."
    if ! (cd native && rustup toolchain install && cargo --version); then
      echo "ERROR: could not install the pinned Rust version (needs: brew install rustup)." >&2
      exit 1
    fi
  fi

  echo "==> Building desktop + mobile-web + native..."
  BUILD_ERR_LOG="$(mktemp "${TMPDIR:-/tmp}/my-orca-build-desktop.XXXXXX")"
  if ! pnpm run build:desktop 2>&1 | tee "$BUILD_ERR_LOG"; then
    if [[ "$AI_RESOLVE" -eq 1 ]]; then
      echo "==> build:desktop failed; running AI build-fix pass 1/1 (gemini-4-neon-high)..."
      if run_ai_resolver \
          --target-tag "${LATEST_TAG:-v${BASE_VER}}" \
          --fix-errors-file "$BUILD_ERR_LOG" \
        && stage_merge_changes \
        && pnpm run build:desktop 2>&1 | tee "$BUILD_ERR_LOG"; then
        if ! git diff --cached --quiet; then
          LINT_FILES=()
          while IFS= read -r f; do
            [[ -n "$f" && -f "$f" ]] && LINT_FILES+=("$f")
          done < <(git diff --cached --name-only --diff-filter=ACMR -- '*.ts' '*.tsx' '*.mts' '*.cts' '*.js' '*.mjs' '*.cjs' || true)
          if [[ "${#LINT_FILES[@]}" -eq 0 ]] || pnpm exec oxlint "${LINT_FILES[@]}"; then
            git commit -m "chore(custom): auto-fix build after ${LATEST_TAG:-v${BASE_VER}} sync"
            SHORT_SHA="$(git rev-parse --short=12 HEAD)"
            BUILD_VER="${BASE_VER}+custom.${SHORT_SHA}"
            echo "==> AI build-fix committed (${SHORT_SHA}); continuing as ${BUILD_VER}..."
          else
            echo "ERROR: AI build-fix failed oxlint; rolling back cleanly." >&2
            rm -f "$BUILD_ERR_LOG"
            git reset --hard "$PRE_SYNC_HEAD" || true
            git clean -fd -- src mobile config || true
            exit 1
          fi
        fi
      else
        echo "ERROR: AI build-fix failed; rolling back cleanly (${AI_FAIL_REASON:-build still failing})." >&2
        rm -f "$BUILD_ERR_LOG"
        if [[ "$DID_SYNC_MERGE" -eq 1 ]]; then
          git reset --hard "$PRE_SYNC_HEAD" || true
        else
          git reset --hard HEAD || true
        fi
        git clean -fd -- src mobile config || true
        exit 1
      fi
    else
      rm -f "$BUILD_ERR_LOG"
      exit 1
    fi
  fi
  rm -f "$BUILD_ERR_LOG"
  pnpm run build:native
  pnpm run ensure:electron-runtime

  echo "==> Packaging macOS arm64 app bundle..."
  rm -rf dist/mac-arm64/Orca.app
  ORCA_BUILD_COMMIT="$SHORT_SHA" \
  ORCA_LOCAL_BUILD_VERSION="$BUILD_VER" \
    pnpm exec electron-builder --config config/electron-builder.config.cjs --mac --arm64 --dir

  if [[ ! -d "dist/mac-arm64/Orca.app" ]]; then
    echo "ERROR: Packaged app not found at dist/mac-arm64/Orca.app" >&2
    exit 1
  fi

  OUT_STAGE="$STAGING_APP"
  if [[ "$STAGE_ONLY" -eq 1 ]]; then
    OUT_STAGE="$NEXT_APP"
    mkdir -p "$(dirname "$NEXT_APP")"
  else
    cleanup_staging() {
      rm -rf "$STAGING_APP"
      on_exit
    }
    trap cleanup_staging EXIT
  fi

  echo "==> Staging and signing ${OUT_STAGE}..."
  rm -rf "$OUT_STAGE"
  ditto "dist/mac-arm64/Orca.app" "$OUT_STAGE"

  /usr/libexec/PlistBuddy -c "Set :CFBundleDisplayName Orca Custom" "$OUT_STAGE/Contents/Info.plist" 2>/dev/null \
    || /usr/libexec/PlistBuddy -c "Add :CFBundleDisplayName string Orca Custom" "$OUT_STAGE/Contents/Info.plist"

  SIGN_IDENTITY="${ORCA_CUSTOM_SIGN_IDENTITY:-}"
  if [[ -z "$SIGN_IDENTITY" ]]; then
    SIGN_IDENTITY="$(security find-identity -v -p codesigning 2>/dev/null \
      | awk -F'"' '/Developer ID Application:/ {print $2; exit}')"
  fi
  if [[ -z "$SIGN_IDENTITY" ]]; then
    SIGN_IDENTITY="$(security find-identity -v -p codesigning 2>/dev/null \
      | awk -F'"' '/Apple Development:/ {print $2; exit}')"
  fi
  if [[ -n "$SIGN_IDENTITY" ]]; then
    echo "==> Signing with certificate: ${SIGN_IDENTITY}"
    codesign --force --deep --sign "$SIGN_IDENTITY" "$OUT_STAGE"
  else
    echo "==> Signing ad-hoc (no local code-signing certificate found)"
    codesign --force --deep --sign - "$OUT_STAGE"
    if [[ -d "$OUT_STAGE/Contents/Resources/Orca Computer Use.app" ]]; then
      codesign --force --sign - -r='designated => identifier "com.stablyai.orca.computer-use"' "$OUT_STAGE/Contents/Resources/Orca Computer Use.app"
    fi
    codesign --force --sign - -r='designated => identifier "com.stablyai.orca"' "$OUT_STAGE"
  fi
  codesign --verify --deep --strict "$OUT_STAGE"

  echo "==> Checking that the built app starts..."
  # Staged runs test the signed app; a direct install has only the unsigned copy outside /Applications.
  BOOT_APP="dist/mac-arm64/Orca.app"
  [[ "$STAGE_ONLY" -ne 1 ]] || BOOT_APP="$OUT_STAGE"
  node "${SCRIPT_DIR}/check-app-boots.mjs" "$BOOT_APP" "$BUILD_VER"

  if [[ "$STAGE_ONLY" -eq 1 ]]; then
    BUILT_NEXT=1
  else
    echo "==> Installing atomically to ${TARGET_APP}..."
    rm -rf "$TARGET_APP"
    mv "$OUT_STAGE" "$TARGET_APP"
    trap on_exit EXIT
  fi
fi

VERIFY_APP="$TARGET_APP"
if [[ "$STAGE_ONLY" -eq 1 ]]; then
  VERIFY_APP="$PREPARED_APP"
  [[ "$BUILT_NEXT" -ne 1 ]] || VERIFY_APP="$NEXT_APP"
fi

echo "==> Verifying bundle: ${VERIFY_APP}..."
INSTALLED_DISPLAY="$(/usr/libexec/PlistBuddy -c "Print :CFBundleDisplayName" "$VERIFY_APP/Contents/Info.plist")"
INSTALLED_ID="$(/usr/libexec/PlistBuddy -c "Print :CFBundleIdentifier" "$VERIFY_APP/Contents/Info.plist")"
INSTALLED_VER="$(/usr/libexec/PlistBuddy -c "Print :CFBundleShortVersionString" "$VERIFY_APP/Contents/Info.plist")"
INSTALLED_BUILD="$(/usr/libexec/PlistBuddy -c "Print :CFBundleVersion" "$VERIFY_APP/Contents/Info.plist")"
DESIGNATED_REQ="$(codesign -d -r- "$VERIFY_APP" 2>&1 || true)"

if [[ "$INSTALLED_DISPLAY" != "Orca Custom" ]]; then
  echo "ERROR: CFBundleDisplayName mismatch: $INSTALLED_DISPLAY" >&2
  exit 1
fi
if [[ "$INSTALLED_ID" != "com.stablyai.orca" ]]; then
  echo "ERROR: CFBundleIdentifier mismatch: $INSTALLED_ID" >&2
  exit 1
fi
if [[ "$VERIFY_ONLY" -ne 1 && "$INSTALL_STAGED" -ne 1 ]]; then
  if [[ "$INSTALLED_VER" != "$BUILD_VER" || "$INSTALLED_BUILD" != "$BUILD_VER" ]]; then
    echo "ERROR: Version mismatch (expected $BUILD_VER, got short=$INSTALLED_VER build=$INSTALLED_BUILD)" >&2
    exit 1
  fi
fi
if [[ "$DESIGNATED_REQ" != *'identifier "com.stablyai.orca"'* || "$DESIGNATED_REQ" == *'cdhash'* ]]; then
  echo "ERROR: Designated requirement mismatch: $DESIGNATED_REQ" >&2
  exit 1
fi
if [[ -d "$VERIFY_APP/Contents/Resources/Orca Computer Use.app" ]]; then
  CU_DESIGNATED_REQ="$(codesign -d -r- "$VERIFY_APP/Contents/Resources/Orca Computer Use.app" 2>&1 || true)"
  if [[ "$CU_DESIGNATED_REQ" != *'identifier "com.stablyai.orca.computer-use"'* || "$CU_DESIGNATED_REQ" == *'cdhash'* ]]; then
    echo "ERROR: Computer Use designated requirement mismatch: $CU_DESIGNATED_REQ" >&2
    exit 1
  fi
fi

codesign --verify --deep --strict "$VERIFY_APP"

MOBILE_ASSETS_DIR="$VERIFY_APP/Contents/Resources/app.asar.unpacked/out/mobile-web/assets"
if [[ ! -d "$MOBILE_ASSETS_DIR" ]]; then
  echo "ERROR: Packaged mobile-web assets missing at $MOBILE_ASSETS_DIR" >&2
  exit 1
fi
if ! ASSET_COUNT="$(node "${SCRIPT_DIR}/check-app-features.mjs" "$VERIFY_APP")"; then
  exit 1
fi

if [[ "$BUILT_NEXT" -eq 1 ]]; then
  # An older app may be waiting for the restart button; it stays installable until this one has passed.
  WAITING_VER="$(cat "$DEPLOY_MARKER" 2>/dev/null || true)"
  if [[ -n "$WAITING_VER" && "$(app_version "$PREPARED_APP")" == "$WAITING_VER" ]]; then
    printf '%s\n' "$BUILD_VER" > "$DEPLOY_MARKER"
  fi
  rm -rf "$PREPARED_APP"
  mv "$NEXT_APP" "$PREPARED_APP"
  VERIFY_APP="$PREPARED_APP"
fi

if [[ "$BUILT_NEXT" -eq 1 && "$SYNC_UPSTREAM" -eq 1 ]]; then
  printf '%s %s\n' "$LATEST_TAG" "$(git rev-parse HEAD)" > "$READY_FILE"
  rm -f "$FAILED_FILE"
fi

if [[ "$DEPLOY_ALL" -eq 1 && "$VERIFY_ONLY" -ne 1 ]]; then
  if [[ "$STAGE_ONLY" -eq 1 ]]; then
    printf '%s\n' "$INSTALLED_VER" > "$DEPLOY_MARKER"
    echo "==> Closed Macs get ${INSTALLED_VER} once it runs here."
  else
    publish_app "$VERIFY_APP" "$INSTALLED_VER"
    install_on_idle_macs "$VERIFY_APP" "$INSTALLED_VER"
  fi
elif [[ "$INSTALL_STAGED" -eq 1 && "$(cat "$DEPLOY_MARKER" 2>/dev/null || true)" == "$INSTALLED_VER" ]]; then
  nohup "${BASH_SOURCE[0]}" --deploy-installed >/dev/null 2>&1 </dev/null &
  echo "==> Deploy starts once the app has run for a minute (log: ${LOG_DIR})."
fi

echo ""
echo "DONE: ${VERIFY_APP}"
echo "  Version:      ${INSTALLED_VER}"
echo "  Bundle ID:    ${INSTALLED_ID} (Display: ${INSTALLED_DISPLAY})"
echo "  Signature:    strict valid + designated => identifier \"com.stablyai.orca\""
echo "  Features:     all found in the finished app (${ASSET_COUNT} phone scripts)"
if [[ "$STAGE_ONLY" -eq 1 ]]; then
  echo "  Next step:    Quit Orca Custom (Cmd+Q), then run: update-orca-custom --install-staged && open -a \"Orca Custom\""
fi

if [[ "$PREPARE" -eq 1 ]]; then
  rm -rf "$LOCK_DIR"
  publish_prepared
fi
