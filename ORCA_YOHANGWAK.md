# Orca Custom (`yohangwak/orca-yohangwak`)

Curated custom build of [stablyai/orca](https://github.com/stablyai/orca) (MIT License) tracking the latest upstream release with selected community PRs and mobile improvements.

## Included PRs & Customizations

### Desktop

- `#60402` — Opt-in cross-device canonical sidebar project order sync (`~/.orca/project-order.json`)
- `#48582` — Native Chat text selection floating Copy button
- `#62609` — Opt-in Delete Active Workspace shortcut
- `#39239` — Show setup-script card only when actionable
- `#49250` — Tab-strip one-click Close button for split panes
- `#64857` — Opt-in `Close Setup tab on success` setting
- `#64859` — Expose `activeAgent` in plugin `workspace.readContext` / `workspace.changed` (local, SSH/WSL, paired remote hosts)
- `#64861` — Expose published desktop tab bar order (`tabs`) in plugin `workspace.readContext` / `workspace.changed`

### Mobile Web (served to Official App Store Mobile Orca)

- `#50850` — Project name on Feed / Agents rows
- `#47675` — Project name on session header
- `#47694` — New Workspace project/host search
- `#47695` — New Workspace recent project order
- **Quick Prompts mobile bar** — Reads `local.quick-prompts` plugin storage and renders a horizontal prompt chip bar above the Mobile Native Chat composer (silently hidden when the plugin is not installed)

### Custom Build Safety

- Official Squirrel/electron-updater overwrite is disabled so official Orca releases never wipe custom patches.
- Shares the standard Orca profile directory so you can run Official Orca and Orca Custom side-by-side (one at a time) without re-pairing Mobile Orca.

## Installation

Download from [Releases](https://github.com/yohangwak/orca-yohangwak/releases/latest):

- **macOS (Apple Silicon)**: Unzip `orca-yohangwak-mac-arm64.zip`, move `Orca Custom.app` to `/Applications/`, and clear Gatekeeper quarantine once:
  ```bash
  xattr -cr "/Applications/Orca Custom.app"
  ```
- **Windows (x64)**:
  - **Side-by-side portable (recommended)**: Extract `orca-yohangwak-win-x64-portable.zip` to `%LOCALAPPDATA%\Programs\orca-custom\` and launch `Orca.exe`. To update in one click later, run `powershell -ExecutionPolicy Bypass -File scripts/custom/update-orca-custom.ps1 -Launch`.
  - **Installer**: Run `orca-yohangwak-win-x64-setup.exe` (unsigned; SmartScreen requires one-time _More info → Run anyway_).

## License

MIT License — based on [stablyai/orca](https://github.com/stablyai/orca), Copyright (c) 2026 Lovecast Inc.
