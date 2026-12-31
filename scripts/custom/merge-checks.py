#!/usr/bin/env python3
"""Merge helpers for the custom updater: pick the upstream commit, and prove our features survived.

  target <tag>            earliest upstream/main commit holding every fix shipped in <tag>
  release-only <tag>      fixes in <tag> that upstream/main does not have, oldest first (`<sha> <title>`)
  active-pick             our commit that carries such fixes now, then their shas; empty when none
  tests                   test files we added or changed, one per line
  kept <pre-merge-head> <upstream-target>   fail when the staged merge lost custom code or tests
"""
import os
import re
import subprocess
import sys

# Where each feature plugs into upstream code; a match in the file that defines it proves nothing.
FEATURE_HOOKS = {
    '선택 글 복사 버튼 (#48582)': ['<SelectionCopyButton'],
    '나눈 창 X 로 닫기 (#49250)': [r'aria-label=\{closeLabel\}'],
    '빈 설정 카드 숨김 (#39239)': [r'!isSetupScriptPromptActionable\('],
    '폰 최근 프로젝트 (#47695)': [r'= useNewWorkspaceProjectPicker\('],
    '폰 상단 프로젝트 이름 (#47675)': [r'\$\{project\} · \$\{workspace\}'],
    '지금 보는 채팅 (#64859)': [r'resolveActiveAgent: ', r"from '.*/plugin-active-agent-projection'"],
    '탭 순서 (#64861)': [r'\.onWorkspaceTabsChanged(\?\.)?\(', r'readWorkspaceTabRows: '],
    'Setup 탭 자동 닫기 (#64857)': ['<AutoCloseSetupTerminalSetting', r'new SetupTabAutoClose\(', r'\.armSetupTabAutoClose\('],
    '프로젝트 순서 파일 (#60402)': [r'await startProjectOrderFileSync\(', r'applyCanonicalProjectOrder\('],
    '작업 폴더 삭제 단축키 (#62609)': [r"id: 'workspace\.deleteActive'", r"claim\('workspace\.deleteActive'"],
    '폰 빠른 프롬프트': ['<MobileNativeChatQuickPromptsBar', '<MobileNativeChatQuickPromptsProvider', r"name: 'settings\.getQuickPrompts'"],
    '커스텀 업데이트 버튼': [r'new CustomSafeUpdaterSetup\('],
}
PR_NUMBER = re.compile(r'\(#(\d+)\)$')
TEST_FILE = re.compile(r'\.test\.(ts|tsx|mjs)$')


def git(*args: str) -> str:
    return subprocess.run(
        ['git', *args], check=True, capture_output=True, text=True, errors='replace'
    ).stdout


def match_release(tag: str, main: str = 'upstream/main') -> tuple[str, list[str]]:
    """The commit to merge, and the release fixes main does not have."""
    fork = git('merge-base', tag, main).strip()
    commits = [
        line.split(' ', 1)
        for line in git('log', '--reverse', '--first-parent', '--format=%H %s', f'{fork}..{main}').splitlines()
    ]
    # A fix pushed straight to the release branch has no PR number of its own, only the same title.
    position = {}
    for index, (_, subject) in enumerate(commits):
        if m := PR_NUMBER.search(subject):
            position.setdefault(m[0], index)
        position.setdefault(PR_NUMBER.sub('', subject).strip(), index)
    last, missing = -1, []
    for line in git('log', '--reverse', '--no-merges', '--format=%H %s', f'{fork}..{tag}').splitlines():
        subject = line.split(' ', 1)[1]
        if subject.startswith('release: '):
            continue
        number = PR_NUMBER.search(subject)
        index = position.get(number[0]) if number else None
        if index is None:
            index = position.get(PR_NUMBER.sub('', subject).strip())
        if index is None:
            missing.append(line)
        else:
            last = max(last, index)
    return (commits[last][0] if last >= 0 else fork), missing


def active_pick(main: str = 'upstream/main') -> str:
    fields = '%H%x09%(trailers:key=Release-only,valueonly,separator=%x20)%x09%(trailers:key=Release-only-dropped,valueonly)'
    dropped = set()
    for line in git('log', f'--format={fields}', f'{main}..HEAD').splitlines():
        if line.count('\t') != 2:
            continue
        commit, picked, drops = line.split('\t')
        if drops:
            dropped.add(drops.strip())
        elif picked and commit not in dropped:
            return f'{commit} {picked}'
    return ''


def our_lines(base: str, tree: str) -> dict[str, set[str]]:
    lines, path = {}, None
    for line in git('diff', '--no-renames', '-U0', base, tree, '--', 'src', 'mobile', 'config').splitlines():
        if line.startswith('+++ '):
            path = line[6:]
        elif line.startswith('+') and path:
            text = line[1:].strip()
            if len(text) >= 12 and not text.startswith(('import ', '//', '*', '/*', '} from')):
                lines.setdefault(path, set()).add(text)
    return lines


def note_rewritten_code(old_base: str, before_head: str, target: str, tree: str) -> None:
    """Never blocks: a merge that follows an upstream refactor rewrites our lines too."""
    before = our_lines(old_base, before_head)
    alive = set().union(*our_lines(target, tree).values())
    gone = sorted(path for path, lines in before.items() if len(lines & alive) < len(lines) / 2)
    lost = sum(len(lines - alive) for lines in before.values())
    print(f'note: {lost} of our {sum(map(len, before.values()))} lines were rewritten; mostly in: {", ".join(gone[:20]) or "-"}')


def unhooked_features(tree: str) -> list[str]:
    def used(pattern: str) -> bool:
        found = subprocess.run(
            ['git', 'grep', '-qE', '-e', pattern, tree, '--', 'src', 'mobile/src', ':!*.test.*'], capture_output=True, text=True
        )
        if found.returncode > 1:
            raise RuntimeError(found.stderr)
        return found.returncode == 0

    broken = []
    for feature, patterns in FEATURE_HOOKS.items():
        if missing := [pattern for pattern in patterns if not used(pattern)]:
            broken.append(f"기능 «{feature}» 연결이 끊김: {' , '.join(missing)}")
    return broken


def test_counts(base: str, tree: str) -> dict[str, int]:
    added = [
        line
        for line in git('diff', '--no-renames', '-U0', base, tree, '--', '*.test.ts', '*.test.tsx', '*.test.mjs').splitlines()
        if line.startswith('+')
    ]
    count = lambda pattern: sum(len(re.findall(pattern, line)) for line in added)
    return {
        'cases': count(r'\b(?:it|test)(?:\.\w+)?\('),
        'expects': count(r'\bexpect\('),
        'skips': count(r'\b(?:it|test|describe)\.(?:skip|only|todo)\b'),
    }


def custom_tests() -> list[str]:
    head = 'MERGE_HEAD' if os.path.exists(git('rev-parse', '--git-path', 'MERGE_HEAD').strip()) else 'upstream/main'
    base = git('merge-base', 'HEAD', head).strip() if head == 'upstream/main' else head
    names = git('diff', '--cached', '--no-renames', '--name-only', '--diff-filter=AM', base).splitlines()
    return [name for name in names if TEST_FILE.search(name)]


def lost_features(before_head: str, target: str) -> list[str]:
    old_base = git('merge-base', before_head, target).strip()
    tree = git('write-tree').strip()
    note_rewritten_code(old_base, before_head, target, tree)
    # Already gone before the merge: we removed it on purpose.
    removed = unhooked_features(before_head)
    if removed:
        print(f'note: no longer on my-orca, drop from FEATURE_HOOKS: {" / ".join(removed)}')
    problems = [problem for problem in unhooked_features(tree) if problem not in removed]
    was, now = test_counts(old_base, before_head), test_counts(target, tree)
    if now['cases'] < was['cases'] or now['expects'] < was['expects']:
        problems.append(f"커스텀 테스트 {was['cases']}개/확인 {was['expects']}개 → {now['cases']}개/{now['expects']}개")
    if now['skips'] > was['skips']:
        problems.append('건너뛰는 테스트가 새로 생김')
    return problems


def main() -> int:
    match sys.argv[1:]:
        case ['target', tag]:
            print(match_release(tag)[0])
        case ['release-only', tag]:
            print('\n'.join(match_release(tag)[1]))
        case ['active-pick']:
            print(active_pick())
        case ['tests']:
            print('\n'.join(custom_tests()))
        case ['kept', before_head, target]:
            problems = lost_features(before_head, target)
            for problem in problems:
                print(f'error: 커스텀 기능이 줄었습니다: {problem}')
            return 1 if problems else 0
        case _:
            print(__doc__, file=sys.stderr)
            return 2
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
