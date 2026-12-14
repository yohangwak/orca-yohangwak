import { describe, expect, it } from 'vitest'
import {
  isAllowedCustomAssetUrl,
  resolveCustomAppBundlePath,
  resolveCustomWindowsInstallDir,
  selectPlatformReleaseAsset
} from './custom-build-release-check'

describe('custom-build-release-check security & path boundaries', () => {
  it('allows only HTTPS yohangwak/orca-yohangwak release asset URLs', () => {
    expect(
      isAllowedCustomAssetUrl(
        'https://github.com/yohangwak/orca-yohangwak/releases/download/v1.4.309-custom.abc123/orca-yohangwak-mac-arm64.zip'
      )
    ).toBe(true)
    expect(
      isAllowedCustomAssetUrl(
        'https://objects.githubusercontent.com/github-production-release-asset-2e65be/12345'
      )
    ).toBe(true)
    expect(
      isAllowedCustomAssetUrl(
        'http://github.com/yohangwak/orca-yohangwak/releases/download/v1.4.309/orca.zip'
      )
    ).toBe(false)
    expect(
      isAllowedCustomAssetUrl(
        'https://github.com/evil/orca-yohangwak/releases/download/v1.4.309/orca.zip'
      )
    ).toBe(false)
    expect(isAllowedCustomAssetUrl('https://evil.example/payload.zip')).toBe(false)
  })

  it('resolves custom macOS bundle path and refuses Official Orca.app', () => {
    expect(
      resolveCustomAppBundlePath('/Applications/Orca Custom.app/Contents/MacOS/Orca', 'darwin')
    ).toBe('/Applications/Orca Custom.app')
    expect(resolveCustomAppBundlePath('/Applications/Orca.app/Contents/MacOS/Orca', 'darwin')).toBe(
      null
    )
    expect(
      resolveCustomAppBundlePath('/Applications/Orca Custom.app/Contents/MacOS/Orca', 'win32')
    ).toBe(null)
  })

  it('resolves Windows custom install dir and refuses Official orca dir', () => {
    expect(
      resolveCustomWindowsInstallDir(
        'C:\\Users\\yohan\\AppData\\Local\\Programs\\orca-custom\\Orca.exe',
        'win32'
      )
    ).toBe('C:\\Users\\yohan\\AppData\\Local\\Programs\\orca-custom')
    expect(
      resolveCustomWindowsInstallDir(
        'C:\\Users\\yohan\\AppData\\Local\\Programs\\orca\\Orca.exe',
        'win32'
      )
    ).toBe(null)
  })

  it('selects platform-appropriate verified assets only', () => {
    const assets = [
      {
        name: 'orca-yohangwak-mac-arm64.zip',
        browser_download_url:
          'https://github.com/yohangwak/orca-yohangwak/releases/download/v1.4.309-custom.abc/orca-yohangwak-mac-arm64.zip'
      },
      {
        name: 'orca-yohangwak-win-x64-portable.zip',
        browser_download_url:
          'https://github.com/yohangwak/orca-yohangwak/releases/download/v1.4.309-custom.abc/orca-yohangwak-win-x64-portable.zip'
      },
      {
        name: 'orca-yohangwak-win-x64-setup.exe',
        browser_download_url: 'https://evil.example/tampered.exe'
      }
    ]
    expect(
      selectPlatformReleaseAsset(assets, { platform: 'darwin', arch: 'arm64' })?.assetName
    ).toBe('orca-yohangwak-mac-arm64.zip')
    expect(
      selectPlatformReleaseAsset(assets, {
        platform: 'win32',
        arch: 'x64',
        useWindowsPortable: true
      })?.assetName
    ).toBe('orca-yohangwak-win-x64-portable.zip')
    expect(
      selectPlatformReleaseAsset(assets, {
        platform: 'win32',
        arch: 'x64',
        useWindowsPortable: false
      })
    ).toBe(null)
  })
})
