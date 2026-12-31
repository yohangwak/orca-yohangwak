// Usage: check-app-features.mjs <app bundle>
// The bundler drops code no screen reaches, so a feature's own text missing here means it is unplugged.
import { spawnSync } from 'node:child_process'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { brotliDecompressSync } from 'node:zlib'

const DESKTOP = {
  '지금 보는 채팅 (#64859)': 'resolveActiveAgent',
  '탭 순서 (#64861)': 'readWorkspaceTabRows',
  'Setup 탭 자동 닫기 (#64857)': 'settings.general.autoCloseSetupTerminal.title',
  '프로젝트 순서 파일 (#60402)': 'Cannot atomically replace project order file across mount points',
  '작업 폴더 삭제 단축키 (#62609)': 'workspace.deleteActive',
  '커스텀 업데이트 버튼': '--use-prepared'
}
const PHONE = {
  '폰 최근 프로젝트 (#47695)': 'components.newWorktreeModalDrawers.recentProjects',
  '폰 빠른 프롬프트': 'native-chat-quick-prompts-bar',
  '폰 빠른 프롬프트 불러오기': 'settings.getQuickPrompts'
}

const resources = join(process.argv[2], 'Contents/Resources')
const unpacked = join(resources, 'app.asar.unpacked/out')

function readScripts(dir) {
  return readdirSync(dir)
    .filter((name) => /\.js(\.br)?$/.test(name))
    .map((name) => {
      const raw = readFileSync(join(dir, name))
      return name.endsWith('.br') ? brotliDecompressSync(raw) : raw
    })
}

const phoneScripts = readScripts(join(unpacked, 'mobile-web/assets'))
const phone = Buffer.concat(phoneScripts)
const desktop = Buffer.concat([
  readFileSync(join(resources, 'app.asar')),
  ...readScripts(join(unpacked, 'renderer/assets'))
])
const missing = [
  ...Object.entries(DESKTOP).filter(([, text]) => !desktop.includes(text)),
  ...Object.entries(PHONE).filter(([, text]) => !phone.includes(text))
]
  // Gone from the source too: removed on purpose, not dropped by the bundler.
  .filter(
    ([, text]) =>
      spawnSync('git', ['grep', '-qF', '-e', text, '--', 'src', 'mobile/src']).status !== 1
  )
  .map(([feature]) => feature)
if (missing.length > 0) {
  console.error(`ERROR: 완성된 앱에 빠진 기능: ${missing.join(', ')}`)
  process.exit(1)
}
console.log(phoneScripts.length)
