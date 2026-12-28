import { ipcRenderer } from 'electron'
import type {
  ProjectOrderFileState,
  RecordProjectOrderFileResult
} from '../../../shared/project-order-file/canonical-project-order'

export const reposProjectOrderApi = {
  getProjectOrderFile: (): Promise<ProjectOrderFileState> =>
    ipcRenderer.invoke('repos:getProjectOrderFile'),

  recordProjectOrderFile: (args: {
    orderedKeys: string[]
  }): Promise<RecordProjectOrderFileResult> =>
    ipcRenderer.invoke('repos:recordProjectOrderFile', args),

  onProjectOrderFileChanged: (callback: (state: ProjectOrderFileState) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, state: ProjectOrderFileState) =>
      callback(state)
    ipcRenderer.on('repos:projectOrderFileChanged', listener)
    return () => ipcRenderer.removeListener('repos:projectOrderFileChanged', listener)
  }
}
