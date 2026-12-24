import { GENERAL_SETTING_ANCHORS, generalSetting } from './general-setting-anchors'
import { translate } from '@/i18n/i18n'
import { searchKeywords } from '../search/settings-search-keywords'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'

export const getGeneralWorkspaceSearchDescriptors = createLocalizedCatalog(() => [
  generalSetting(GENERAL_SETTING_ANCHORS.folder, {
    title: translate('auto.components.settings.general.search.0e030ce4e3', 'Workspace directory'),
    description: translate(
      'auto.components.settings.general.search.d0bc793689',
      'Where Orca creates workspace folders.'
    ),
    keywords: searchKeywords([
      ['auto.components.settings.general.search.7baf524b04', 'workspace'],
      ['auto.components.settings.general.search.7887a2c262', 'folder'],
      ['auto.components.settings.general.search.fb4f338a3d', 'path'],
      ['auto.components.settings.general.search.df10666259', 'worktree'],
      ['auto.components.settings.appearance.search.fe192b060e', 'host'],
      ['auto.components.settings.agents.search.be59907510', 'override']
    ])
  }),
  generalSetting(GENERAL_SETTING_ANCHORS.worktrees, {
    title: translate(
      'auto.components.settings.general.search.externalWorktrees',
      'External worktrees'
    ),
    description: translate(
      'auto.components.settings.general.search.externalWorktreesDescription',
      'Choose whether worktrees created outside Orca appear by default.'
    ),
    keywords: searchKeywords([
      ['settings.general.search.keywords.source', 'source'],
      ['settings.general.search.keywords.root', 'root'],
      ['settings.general.search.keywords.custom', 'custom'],
      ['settings.general.search.keywords.location', 'location'],
      ['settings.general.search.keywords.claude', 'Claude'],
      ['settings.general.search.keywords.gsd', 'GSD'],
      ['auto.components.settings.general.search.externalKeyword', 'external'],
      ['settings.general.search.keywords.nonOrca', 'non-Orca'],
      ['auto.components.settings.general.search.visibility', 'visibility'],
      ['auto.components.settings.general.search.sidebar', 'sidebar'],
      ['auto.components.settings.agents.search.87fffe6c20', 'show'],
      ['auto.components.settings.agents.search.2e188c771c', 'hide'],
      ['auto.components.settings.general.search.df10666259', 'worktree']
    ])
  }),
  generalSetting(GENERAL_SETTING_ANCHORS.nesting, {
    title: translate('settings.general.folder.perProject', 'Folder per project'),
    description: translate(
      'auto.components.settings.general.search.b9cffd374d',
      'Create workspaces inside a repo-named subfolder.'
    ),
    keywords: searchKeywords([
      ['auto.components.settings.general.search.11003cbcbd', 'Nest workspaces'],
      ['settings.general.search.keywords.nest', 'nest'],
      ['auto.components.settings.general.search.ec5049e510', 'nested'],
      ['auto.components.settings.general.search.9bde064915', 'subfolder'],
      ['auto.components.settings.general.search.93f6ec5e70', 'directory']
    ])
  }),
  generalSetting(GENERAL_SETTING_ANCHORS.openIn, {
    title: translate('auto.components.settings.general.search.da5c42780e', 'Open in apps'),
    description: translate(
      'auto.components.settings.general.search.a916662068',
      'Choose apps for the workspace’s Open in menu.'
    ),
    keywords: searchKeywords([
      ['auto.components.settings.general.search.b8093e9a93', 'open in'],
      ['auto.components.settings.general.search.5a9df5566f', 'open menu'],
      ['auto.components.settings.general.search.e1ee631696', 'editor'],
      ['auto.components.settings.general.search.8fb00fcd05', 'launcher'],
      ['auto.components.settings.general.search.0cb3d94f00', 'cursor'],
      ['auto.components.settings.general.search.ebf8f056b5', 'zed'],
      ['settings.general.openInMenu.keyword.windsurf', 'windsurf'],
      ['settings.general.openInMenu.keyword.devin', 'devin'],
      ['settings.general.openInMenu.keyword.devinDesktop', 'devin desktop'],
      ['settings.general.openInMenu.keyword.antigravity', 'antigravity'],
      ['auto.components.settings.general.search.dbeb1f348e', 'command'],
      ['auto.components.settings.general.search.68d03d9980', 'vscode'],
      ['auto.components.settings.general.search.c9d9636f24', 'finder'],
      ['auto.components.settings.general.search.6c2ce8457c', 'file explorer']
    ])
  })
])

export const getAutoCloseSetupTerminalSearchEntry = createLocalizedCatalog(
  () =>
    generalSetting(GENERAL_SETTING_ANCHORS.autoCloseSetupTerminal, {
      title: translate(
        'settings.general.autoCloseSetupTerminal.title',
        'Close Setup tab on success'
      ),
      description: translate(
        'settings.general.autoCloseSetupTerminal.description',
        'Automatically close the Setup terminal tab after a setup script succeeds. Failed or interacted-with tabs stay open.'
      ),
      keywords: searchKeywords([
        ['settings.general.autoCloseSetupTerminal.keywordSetup', 'setup'],
        ['settings.general.autoCloseSetupTerminal.keywordClose', 'close'],
        ['settings.general.autoCloseSetupTerminal.keywordTab', 'tab'],
        ['settings.general.autoCloseSetupTerminal.keywordScript', 'script']
      ])
    }).entry
)
