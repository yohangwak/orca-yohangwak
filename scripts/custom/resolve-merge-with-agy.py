#!/usr/bin/env python3
"""Resolve my-orca merge conflicts using official `agy -p` (subscription only, gemini-4-neon-high).

Follows `infra/agent-tooling.md` ("agy 안전 사용"):
- Reuses prereview-gemini.py global lock, quota snapshot/reset check, running quota guard (5h 85% / weekly 70%),
  subagent/workflow detection, and 403/PERMISSION_DENIED immediate stop (no retries).
- Strips billed API keys from child env and passes per-run `--settings` with `useG1Credits: false`.
- Grants file read/edit tools inside `--sandbox` only; denies shell/git/gh/ssh/subagent/workflow so
  the caller shell script performs conflict-marker verification, `git add`, typecheck, and `git commit`.
"""
import argparse
from datetime import datetime, timezone
import importlib.util
import json
import os
from pathlib import Path
import re
import signal
import subprocess
import sys
import tempfile
import time

PREREVIEW_MODULE_PATH = Path.home() / 'Repos' / 'yohangwak' / 'ai-assistant' / 'bin' / 'prereview-gemini.py'
MODEL = 'gemini-4-neon-high'
EFFORT = 'high'
BILLED_ENV = (
    'GEMINI_API_KEY',
    'GOOGLE_API_KEY',
    'GOOGLE_APPLICATION_CREDENTIALS',
    'GOOGLE_GENAI_USE_VERTEXAI',
)
MAX_ATTEMPTS = 3
MAX_CONTEXT_CHARS = 80_000
MAX_FILE_DIFF_CHARS = 14_000
CONFLICT_MARKER = re.compile(r'^(<{7}|={7}|>{7})', re.M)
DENIED_HINT = (
    '\n\nA previous attempt was cancelled because a tool call needed approval. Its edits are kept on disk.\n'
    'Only use the file tools, with absolute paths inside {repo_dir}. Never read outside it, and run no commands.\n'
    'Re-check the files and finish whatever is still unresolved.'
)


def build_settings(repo_dir: Path) -> dict:
    # agy ignores a bare tool name; a grant needs `action(<absolute path>)`.
    return {
        'useG1Credits': False,
        'toolPermission': 'proceed-in-sandbox',
        'permissions': {
            'allow': [f'read_file({repo_dir})', f'write_file({repo_dir})'],
            'deny': [
                f'write_file({repo_dir}/.git)',
                f'write_file({repo_dir}/scripts/custom)',
                'command(*)',
            ],
        },
    }


def conflicts_resolved(repo_dir: Path, conflicts: list[str]) -> bool:
    paths = [repo_dir / name for name in conflicts]
    return not any(
        CONFLICT_MARKER.search(path.read_text(encoding='utf-8', errors='replace'))
        for path in paths
        if path.is_file()
    )


def git(repo_dir: Path, *args: str) -> str:
    return subprocess.run(
        ['git', '-C', str(repo_dir), *args], check=True, capture_output=True, text=True, errors='replace'
    ).stdout


def merge_context(repo_dir: Path, conflicts: list[str], theirs: str) -> str:
    """What we changed in each file, and where upstream moved the code of files it deleted."""
    base = git(repo_dir, 'merge-base', 'HEAD', theirs).strip()
    parts, room = [], MAX_CONTEXT_CHARS
    for name in conflicts:
        ours = git(repo_dir, 'diff', '--no-ext-diff', '-U2', base, 'HEAD', '--', name)[:MAX_FILE_DIFF_CHARS]
        note = ''
        if not git(repo_dir, 'ls-tree', theirs, '--', name):
            removal = git(
                repo_dir, 'log', '-1', '--no-renames', '--diff-filter=D', '--format=%h %s', f'{base}..{theirs}', '--', name
            ).strip()
            added = (
                git(repo_dir, 'show', '--no-renames', '--diff-filter=A', '--name-only', '--format=', removal.split()[0])
                if removal
                else ''
            )
            files = [f for f in added.splitlines() if '.test.' not in f][:40]
            note = (
                f'Upstream DELETED this file ({removal}). Move our change below to where its code lives now, and '
                'point every import there. This path will be deleted after you finish: leave no stub or re-export.\n'
                'Files that commit added:\n' + '\n'.join(f'- {f}' for f in files) + '\n'
            )
        part = f'### {name}\n{note}Our change to it:\n{ours}\n'
        if len(part) > room:
            break
        room -= len(part)
        parts.append(part)
    return '\n'.join(parts)


def load_agy_helpers():
    if not PREREVIEW_MODULE_PATH.is_file():
        raise RuntimeError(f'Missing helper module: {PREREVIEW_MODULE_PATH}')
    spec = importlib.util.spec_from_file_location('prereview_gemini', PREREVIEW_MODULE_PATH)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def build_prompt(
    repo_dir: Path,
    target_tag: str,
    conflicts: list[str],
    fix_errors_text: str | None = None,
    picked_commit: str | None = None,
) -> str:
    if fix_errors_text is not None:
        if len(fix_errors_text) > 12000:
            excerpt = f'{fix_errors_text[:4500]}\n\n...[truncated {len(fix_errors_text) - 11500} chars]...\n\n{fix_errors_text[-7000:]}'
        else:
            excerpt = fix_errors_text
        return (
            f'You are in {repo_dir} on branch my-orca while syncing with upstream/main ({target_tag}).\n'
            'Post-merge verification or desktop/mobile-web build failed with:\n\n'
            f'{excerpt}\n\n'
            'Fix ALL reported TypeScript, RPC catalog, oxlint, and build-guard errors (including non-conflicted files '
            'whose signatures changed upstream, main-chunk-budget-guard module leaks, verify-mobile-web-app-bundle '
            'custom chunk/eager budget drift within the phone shell hard limit of 256 assets).\n'
            'Never move upstream code into another file; keep it exactly where upstream has it.\n'
            'Preserve BOTH upstream/main changes AND our my-orca custom PRs/patches '
            '(including Quick Prompts mobile bar and custom-build updater guard).\n'
            'Fix the product code; never drop, skip or weaken a test case or an expect() to pass.\n'
            'Only edit/write files — do NOT run shell or git commands (the outer script will stage, re-verify, and commit).\n'
            'When finished, reply concisely listing the files you edited.'
        )
    context = merge_context(repo_dir, conflicts, picked_commit or 'MERGE_HEAD')
    doing = f'mid-merge with upstream/main ({target_tag}).'
    if picked_commit:
        title = git(repo_dir, 'log', '-1', '--format=%s', picked_commit).strip()
        doing = (
            f'cherry-picking a fix that shipped only in the official release {target_tag}: "{title}".\n'
            'The incoming side is that fix: apply what it does, on top of the newer code already here.'
        )
    files_list = '\n'.join(f'- {f}' for f in conflicts)
    return (
        f'You are in {repo_dir} on branch my-orca {doing}\n'
        f'Unmerged conflicted files:\n{files_list}\n\n'
        'Resolve ALL git conflict markers (<<<<<<<, =======, >>>>>>>) in the unmerged files above.\n'
        'Preserve BOTH upstream/main changes AND our my-orca custom PRs/patches '
        '(including Quick Prompts mobile bar and custom-build updater guard).\n'
        'Upstream may have moved the code we changed into other files: put our change there, do not bring old code back.\n'
        'Tests may follow moved imports, but never drop, skip or weaken a case or an expect().\n'
        'File length is not limited here. Never move upstream code into another file; keep it exactly where upstream has it.\n'
        'Only edit/write files — do NOT run shell or git commands (the outer script will run git add, typecheck, lint, and commit).\n'
        'When finished, reply concisely listing the files you edited.\n\n'
        f'{context}'
    )


def run_agy(agy, repo_dir: Path, prompt: str, args, cancelled) -> tuple[str | None, bool]:
    """Return (answer, denied). Stop signals and quota limits raise agy.Failure."""
    with agy.review_lock(agy.LOCK_FILE, True, cancelled), tempfile.TemporaryDirectory(
        prefix='my-orca-merge-agy-'
    ) as tmp:
        settings_path = Path(tmp) / 'settings.json'
        agy.write_new(settings_path, json.dumps(build_settings(repo_dir)).encode())
        before = agy.quota_snapshot(repo_dir, agy.run_process, cancelled)
        output = agy.ReviewOutput(before)
        start = datetime.now(timezone.utc)
        next_poll = time.monotonic()

        def monitor():
            nonlocal next_poll
            cancelled()
            now = time.monotonic()
            if agy.QUOTA_MIRROR is not None and now >= next_poll:
                next_poll = now + 1
                sample = agy.live_quota(agy.QUOTA_MIRROR, start)
                if sample:
                    output.check_running_quota(sample)

        command = [
            'agy',
            '-p',
            prompt,
            '--model',
            args.model,
            '--effort',
            EFFORT,
            '--sandbox',
            '--settings',
            str(settings_path),
            '--output-format',
            'stream-json',
        ]
        rc = agy.run_process(
            command,
            cwd=repo_dir,
            timeout=args.timeout_min * 60,
            on_line=output.line,
            on_idle=monitor,
        )
        text = None
        try:
            text, _tokens = output.response(rc)
        except agy.Failure as exc:
            # Exit 4 is the denial itself; stop signals (7) and quota (6) always win.
            if not output.denied or exc.code != 4:
                raise
        after = agy.quota_snapshot(repo_dir, agy.run_process, cancelled)
        agy.compare_reset(before, after)
        return text, output.denied


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--repo-dir', type=Path, required=True)
    parser.add_argument('--target-tag', required=True)
    parser.add_argument('--fix-errors-file', type=Path, default=None)
    parser.add_argument('--picked-commit', default=None, help='the release-only fix being cherry-picked')
    parser.add_argument('--model', default=MODEL)
    parser.add_argument('--timeout-min', type=float, default=20)
    args = parser.parse_args()

    repo_dir = args.repo_dir.resolve()
    fix_errors_text: str | None = None
    conflicts: list[str] = []
    if args.fix_errors_file is not None:
        if not args.fix_errors_file.is_file():
            print(f'resolve-merge-with-agy: missing errors file {args.fix_errors_file}', file=sys.stderr)
            return 2
        fix_errors_text = args.fix_errors_file.read_text(encoding='utf-8', errors='replace').strip()
        if not fix_errors_text:
            print('resolve-merge-with-agy: empty errors file', file=sys.stderr)
            return 0
    else:
        unmerged = subprocess.run(
            ['git', '-C', str(repo_dir), 'diff', '--name-only', '--diff-filter=U'],
            check=True,
            capture_output=True,
            text=True,
        )
        conflicts = [line.strip() for line in unmerged.stdout.splitlines() if line.strip()]
        if not conflicts:
            print('resolve-merge-with-agy: no unmerged files found', file=sys.stderr)
            return 0

    agy = load_agy_helpers()
    for key in BILLED_ENV:
        os.environ.pop(key, None)

    stop = False

    def handle_signal(_sig, _frame):
        nonlocal stop
        stop = True

    signal.signal(signal.SIGTERM, handle_signal)
    signal.signal(signal.SIGINT, handle_signal)

    def cancelled():
        if stop:
            raise agy.Failure(4, '중단 신호를 받았습니다')

    prompt = build_prompt(repo_dir, args.target_tag, conflicts, fix_errors_text, args.picked_commit)
    began = time.monotonic()
    text = None
    for attempt in range(1, MAX_ATTEMPTS + 1):
        try:
            text, denied = run_agy(agy, repo_dir, prompt, args, cancelled)
        except agy.Failure as exc:
            print(f'resolve-merge-with-agy: {exc}', file=sys.stderr)
            return exc.code
        except (OSError, subprocess.TimeoutExpired) as exc:
            print(f'resolve-merge-with-agy: agy 실행 실패 또는 시간 초과: {exc}', file=sys.stderr)
            return 4
        if not denied:
            break
        if fix_errors_text is None and conflicts_resolved(repo_dir, conflicts):
            break
        print(f'resolve-merge-with-agy: 도구 거부로 중단됨 ({attempt}/{MAX_ATTEMPTS})', file=sys.stderr)
        if attempt == 1:
            prompt += DENIED_HINT.format(repo_dir=repo_dir)
    else:
        if fix_errors_text is None:
            print('resolve-merge-with-agy: 도구 거부가 반복되어 충돌을 끝까지 풀지 못했습니다', file=sys.stderr)
            return 4
        # Edits so far are on disk; the caller re-verifies them.

    print(
        f'resolve-merge-with-agy: {args.model} (--effort {EFFORT}) 완료 ({time.monotonic() - began:.0f}초)',
        file=sys.stderr,
    )
    if text:
        print(text)
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
