// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Repo } from '../../../../shared/repository/repo-types'

type RpcFake = {
  calls: { method: string; params: unknown }[]
  replies: Record<string, (params: unknown) => unknown>
}
const rpc = vi.hoisted((): RpcFake => ({ calls: [], replies: {} }))
vi.mock('../../runtime/rpc/calls/runtime-rpc-call', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  callRuntimeRpc: async (_target: unknown, method: string, params: unknown) => {
    const reply = rpc.replies[method]
    if (!reply) {
      throw new Error(`no reply for ${method}`)
    }
    rpc.calls.push({ method, params })
    return reply(params)
  }
}))

const webList = vi.hoisted((): { result: object } => ({ result: {} }))
vi.mock('../../web/runtime/client/web-runtime-calls', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  callRuntimeResultWithOwner: async () => ({
    result: webList.result,
    hostId: 'runtime:web-env'
  })
}))

import { useAppStore } from '@/store'
import { createReposApi } from '../../web/preload-api/workspaces/web-repositories-api'
import { getRepoRowIdentity } from './repo-host-identity'

const repo = (id: string, extra: Partial<Repo> = {}): Repo => ({
  id,
  path: `/p/${id}`,
  displayName: id,
  badgeColor: '#000',
  addedAt: 0,
  kind: 'folder',
  ...extra
})
const onHost = (id: string, environmentId: string): Repo =>
  repo(id, { executionHostId: `runtime:${environmentId}` })
const order = (revision: number, ...names: string[]) => ({
  status: 'ok' as const,
  exists: true,
  projects: names.map((name) => `folder:${name}`),
  revision
})
const noOrder = (revision: number) => ({
  status: 'missing' as const,
  exists: false,
  projects: [],
  revision
})

const ids = (): string[] => useAppStore.getState().repos.map((r) => r.id)
const baseIds = (): string[] =>
  useAppStore
    .getState()
    .baseRepoOrderIdentities.map((identity) => JSON.parse(identity)[0].split('\0')[1])
const drag = (orderedIds: string[], visible?: Repo[]): Promise<void> =>
  useAppStore
    .getState()
    .reorderRepos(
      orderedIds,
      visible ? { visibleRepoRowIdentities: visible.map(getRepoRowIdentity) } : undefined
    )

const fakeRepos: Record<string, ReturnType<typeof vi.fn>> = {}
const api = {
  repos: fakeRepos,
  ui: { set: vi.fn(async () => undefined) },
  runtimeEnvironments: { list: vi.fn(async (): Promise<{ id: string }[]> => []) },
  projects: { list: vi.fn(async () => []), listHostSetups: vi.fn(async () => []) }
}
const resync = vi.fn(async () => undefined)
const realFetchAll = useAppStore.getState().fetchReposForAllHosts

beforeEach(() => {
  rpc.calls.length = 0
  rpc.replies = {}
  resync.mockClear()
  api.ui.set.mockClear()
  api.runtimeEnvironments.list.mockResolvedValue([])
  api.repos = {
    list: vi.fn(async () => []),
    reorderForHost: vi.fn(async () => ({ status: 'applied' })),
    recordProjectOrderFile: vi.fn(async ({ orderedKeys }) => ({
      status: 'ok',
      exists: true,
      projects: orderedKeys,
      revision: 100,
      written: true
    }))
  }
  Object.assign(window, { api, __ORCA_WEB_CLIENT__: false })
  useAppStore.setState({
    repos: [],
    manualRepoOrder: [],
    baseRepoOrderIdentities: [],
    canonicalProjectOrder: [],
    canonicalProjectOrderActive: false,
    canonicalProjectOrderRevision: -1,
    removedRuntimeEnvironmentIds: new Set(),
    fetchReposForAllHosts: resync
  })
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
})

describe('applying the project order file', () => {
  it('sorts listed projects first, keeps missing ones, and restores on removal', () => {
    useAppStore.setState({ repos: [repo('a'), repo('b'), repo('c')] })
    useAppStore.getState().applyCanonicalProjectOrderState(order(2, 'c', 'b'))
    expect(ids()).toEqual(['c', 'b', 'a'])
    expect(baseIds()).toEqual(['a', 'b', 'c'])
    expect(useAppStore.getState().canonicalProjectOrderActive).toBe(true)

    useAppStore.getState().applyCanonicalProjectOrderState(order(1, 'a'))
    expect(ids()).toEqual(['c', 'b', 'a'])

    useAppStore.getState().applyCanonicalProjectOrderState(noOrder(3))
    expect(ids()).toEqual(['a', 'b', 'c'])
    expect(useAppStore.getState().canonicalProjectOrderActive).toBe(false)
    expect(useAppStore.getState().canonicalProjectOrder).toEqual([])
    expect(useAppStore.getState().canonicalProjectOrderRevision).toBe(3)
  })

  it('keeps the repo array when nothing moves', () => {
    useAppStore.setState({ repos: [repo('a'), repo('b')] })
    const before = useAppStore.getState().repos
    useAppStore.getState().applyCanonicalProjectOrderState(noOrder(1))
    expect(useAppStore.getState().repos).toBe(before)
  })
})

describe('dragging projects', () => {
  it('without an order file persists the drag and writes no file', async () => {
    useAppStore.setState({ repos: [repo('a'), repo('b')] })
    await drag(['b', 'a'])
    expect(ids()).toEqual(['b', 'a'])
    expect(baseIds()).toEqual(['b', 'a'])
    expect(api.repos.reorderForHost.mock.calls).toEqual([
      [{ hostId: 'local', orderedIds: ['b', 'a'] }]
    ])
    expect(api.ui.set).toHaveBeenCalledWith({
      manualRepoOrder: [
        { hostId: 'local', repoId: 'b' },
        { hostId: 'local', repoId: 'a' }
      ]
    })
    expect(api.repos.recordProjectOrderFile).not.toHaveBeenCalled()
    expect(resync).not.toHaveBeenCalled()
  })

  it('refuses a non-permutation', async () => {
    useAppStore.setState({ repos: [repo('a'), repo('b')] })
    await drag(['b'])
    expect(ids()).toEqual(['a', 'b'])
    expect(api.ui.set).not.toHaveBeenCalled()
  })

  it('with an order file records the visible projects after hosts accept', async () => {
    const [a, b, c] = [repo('a'), repo('b'), repo('c')]
    useAppStore.setState({ repos: [a, b, c] })
    useAppStore.getState().applyCanonicalProjectOrderState(order(1, 'a', 'b', 'c'))
    await drag(['c', 'b', 'a'], [c, a])
    expect(api.repos.recordProjectOrderFile.mock.calls).toEqual([
      [{ orderedKeys: ['folder:c', 'folder:a'] }]
    ])
    expect(useAppStore.getState().canonicalProjectOrder).toEqual(['folder:c', 'folder:a'])
    expect(useAppStore.getState().canonicalProjectOrderRevision).toBe(100)
    expect(ids()).toEqual(['c', 'a', 'b'])
  })

  it('only contacts hosts whose own order changed', async () => {
    const ssh = repo('s', { connectionId: 'box' })
    useAppStore.setState({
      repos: [repo('a'), ssh, onHost('r1', 'env-1'), onHost('r2', 'env-1')]
    })
    rpc.replies['repo.reorder'] = () => ({ status: 'applied' })
    await drag(['a', 's', 'r2', 'r1'])
    expect(rpc.calls).toEqual([{ method: 'repo.reorder', params: { orderedIds: ['r2', 'r1'] } }])
    expect(api.repos.reorderForHost).not.toHaveBeenCalled()

    rpc.calls.length = 0
    await drag(['r2', 'r1', 'a', 's'])
    expect(rpc.calls).toEqual([])
    expect(api.repos.reorderForHost).not.toHaveBeenCalled()
    expect(api.ui.set).toHaveBeenCalledTimes(2)
  })

  it('resyncs and writes no file when a host rejects or fails', async () => {
    useAppStore.setState({ repos: [repo('a'), repo('b')] })
    useAppStore.getState().applyCanonicalProjectOrderState(order(1, 'a', 'b'))
    api.repos.reorderForHost.mockResolvedValueOnce({ status: 'rejected' })
    await drag(['b', 'a'])
    expect(resync).toHaveBeenCalledTimes(1)

    api.repos.reorderForHost.mockRejectedValueOnce(new Error('offline'))
    await drag(['a', 'b'])
    expect(resync).toHaveBeenCalledTimes(2)
    expect(console.error).toHaveBeenCalledWith('Failed to reorder repos:', expect.any(Error))
    expect(api.repos.recordProjectOrderFile).not.toHaveBeenCalled()
  })

  it('tolerates an unreachable host where only a hidden twin moved', async () => {
    const [x, twin, z] = [repo('x'), onHost('x', 'env-2'), onHost('z', 'env-2')]
    useAppStore.setState({ repos: [x, twin, z] })
    useAppStore.getState().applyCanonicalProjectOrderState(order(1, 'x', 'z'))
    rpc.replies['repo.reorder'] = () => {
      throw new Error('offline')
    }
    await drag(['x', 'z', 'x'], [x, z])
    expect(resync).not.toHaveBeenCalled()
    expect(api.repos.recordProjectOrderFile).toHaveBeenCalledWith({
      orderedKeys: ['folder:x', 'folder:z']
    })
  })

  it('lets only the newest drag resync or write the file', async () => {
    useAppStore.setState({ repos: [repo('a'), repo('b'), repo('c')] })
    useAppStore.getState().applyCanonicalProjectOrderState(order(1, 'a', 'b', 'c'))
    const replies: ((value: { status: string }) => void)[] = []
    api.repos.reorderForHost.mockImplementation(
      () => new Promise((resolve) => replies.push(resolve))
    )

    const stale = drag(['b', 'a', 'c'])
    const newer = drag(['c', 'a', 'b'])
    replies[0]!({ status: 'rejected' })
    await stale
    expect(resync).not.toHaveBeenCalled()
    replies[1]!({ status: 'applied' })
    await newer

    const older = drag(['a', 'b', 'c'])
    const newest = drag(['b', 'c', 'a'])
    replies[3]!({ status: 'applied' })
    await newest
    replies[2]!({ status: 'applied' })
    await older
    expect(api.repos.recordProjectOrderFile.mock.calls).toEqual([
      [{ orderedKeys: ['folder:c', 'folder:a', 'folder:b'] }],
      [{ orderedKeys: ['folder:b', 'folder:c', 'folder:a'] }]
    ])
  })

  it('sends the order keys over RPC from a web client', async () => {
    Object.assign(window, { __ORCA_WEB_CLIENT__: true })
    delete api.repos.recordProjectOrderFile
    useAppStore.setState({ repos: [onHost('a', 'env-w'), onHost('b', 'env-w')] })
    useAppStore.getState().applyCanonicalProjectOrderState(order(1, 'a', 'b'))
    rpc.replies['repo.reorder'] = () => ({ status: 'applied' })
    await drag(['b', 'a'])
    expect(rpc.calls).toEqual([
      {
        method: 'repo.reorder',
        params: { orderedIds: ['b', 'a'], canonicalOrderedKeys: ['folder:b', 'folder:a'] }
      }
    ])
  })
})

describe('local catalog changes', () => {
  const list = (): void => {
    api.repos.list.mockResolvedValue([repo('a'), repo('b'), repo('c')])
    useAppStore.setState({ manualRepoOrder: [{ hostId: 'local', repoId: 'c' }] })
  }

  it.each([
    ['fetchRepos', () => useAppStore.getState().fetchRepos({ runtimeEnvironmentId: null })],
    ['fetchReposForAllHosts', () => realFetchAll()]
  ])('%s applies manual order alone, then the file order on top', async (_name, fetch) => {
    list()
    await fetch()
    expect(ids()).toEqual(['c', 'a', 'b'])
    expect(baseIds()).toEqual(['a', 'b', 'c'])

    useAppStore.getState().applyCanonicalProjectOrderState(order(1, 'b'))
    await fetch()
    expect(ids()).toEqual(['b', 'c', 'a'])
    expect(baseIds()).toEqual(['a', 'b', 'c'])

    useAppStore.getState().applyCanonicalProjectOrderState(noOrder(2))
    expect(ids()).toEqual(['c', 'a', 'b'])
  })

  it('places an added project by the file order and appends it to the base order', async () => {
    useAppStore.setState({ repos: [repo('a'), repo('b')] })
    useAppStore.getState().applyCanonicalProjectOrderState(order(1, 'd'))
    api.repos.add = vi.fn(async () => ({ repo: repo('d') }))
    await useAppStore.getState().addRepoPath('/p/d', 'folder', { runtimeEnvironmentId: null })
    expect(ids()).toEqual(['d', 'a', 'b'])
    expect(baseIds()).toEqual(['a', 'b', 'd'])
  })

  it('re-sorts after a rename changes a project key', async () => {
    useAppStore.setState({ repos: [repo('a'), repo('b')] })
    useAppStore.getState().applyCanonicalProjectOrderState(order(1, 'zz'))
    api.repos.update = vi.fn(async () => repo('b', { displayName: 'zz' }))
    await useAppStore.getState().updateRepo('b', { displayName: 'zz' })
    expect(ids()).toEqual(['b', 'a'])
    expect(baseIds()).toEqual(['a', 'b'])
  })

  it('orders saved host rows by the file order', async () => {
    useAppStore.setState({ repos: [repo('a')] })
    useAppStore.getState().applyCanonicalProjectOrderState(order(1, 'z'))
    api.repos.listHostCatalogSnapshots = vi.fn(async () => ({
      'env-seed': { repos: [repo('z')] }
    }))
    await useAppStore.getState().seedReposFromHostCatalogSnapshots()
    expect(ids()).toEqual(['z', 'a'])
    expect(baseIds()).toEqual(['a', 'z'])
  })
})

describe('server catalog on a runtime host', () => {
  const fetchers: [string, (environmentId: string) => Promise<unknown>][] = [
    [
      'fetchRepos',
      (environmentId) => useAppStore.getState().fetchRepos({ runtimeEnvironmentId: environmentId })
    ],
    [
      'fetchRuntimeEnvironmentRepos',
      (environmentId) => useAppStore.getState().fetchRuntimeEnvironmentRepos(environmentId)
    ],
    [
      'fetchReposForAllHosts',
      (environmentId) => {
        api.runtimeEnvironments.list.mockResolvedValue([{ id: environmentId }])
        return realFetchAll()
      }
    ]
  ]

  describe.each(fetchers)('%s', (name, fetch) => {
    const serve = (canonicalProjectOrder?: string[]): string => {
      const environmentId = `env-${name}`
      rpc.replies['repo.list'] = () => ({
        repos: [repo('a'), repo('b'), repo('c')],
        ...(canonicalProjectOrder ? { canonicalProjectOrder } : {})
      })
      useAppStore.setState({
        repos: [onHost('b', environmentId), onHost('a', environmentId), onHost('c', environmentId)]
      })
      return environmentId
    }

    it('keeps the current order on desktop', async () => {
      await fetch(serve(['folder:c']))
      expect(ids()).toEqual(['b', 'a', 'c'])
      expect(useAppStore.getState().canonicalProjectOrder).toEqual([])
    })

    it('takes the server base order on web without a file order', async () => {
      Object.assign(window, { __ORCA_WEB_CLIENT__: true })
      await fetch(serve())
      expect(ids()).toEqual(['a', 'b', 'c'])
      expect(baseIds()).toEqual(['a', 'b', 'c'])
    })

    it('adopts the server file order on web', async () => {
      Object.assign(window, { __ORCA_WEB_CLIENT__: true })
      await fetch(serve(['folder:c']))
      expect(ids()).toEqual(['c', 'b', 'a'])
      expect(baseIds()).toEqual(['b', 'a', 'c'])
      expect(useAppStore.getState().canonicalProjectOrder).toEqual(['folder:c'])
      expect(useAppStore.getState().canonicalProjectOrderActive).toBe(true)
    })
  })
})

describe('web repos api', () => {
  it('publishes the listed file order to subscribers', async () => {
    const repos = createReposApi()
    const seen: unknown[] = []
    const unsubscribe = repos.onProjectOrderFileChanged!((state) => seen.push(state))
    webList.result = { repos: [] }
    await repos.list!()
    webList.result = { repos: [], canonicalProjectOrder: ['folder:a'] }
    await repos.list!()
    webList.result = { repos: [], canonicalProjectOrder: [] }
    await repos.list!()
    webList.result = { repos: [], canonicalProjectOrder: [], canonicalProjectOrderActive: true }
    await repos.list!()
    unsubscribe()
    await repos.list!()
    expect(seen).toEqual([
      { status: 'ok', exists: true, projects: ['folder:a'], revision: 1 },
      { status: 'missing', exists: false, projects: [], revision: 2 },
      { status: 'ok', exists: true, projects: [], revision: 3 }
    ])
  })
})
