import { existsSync, statSync } from 'node:fs'
import { canonicalizePath, defaultGitRunner, resolveRepoRoot } from '@personal/task-domain'
import { listWorkspaceRecords, type EngineStore } from '@personal/persistence'
import type {
  GitCommitEntry,
  GitFileStatusEntry,
  WorkspaceGitInspectInput,
  WorkspaceGitInspectOk,
  WorkspaceGitInspectResponse,
} from './workspace-git-contract.ts'

function parseNameStatusOutput(raw: string): GitFileStatusEntry[] {
  const result: GitFileStatusEntry[] = []
  for (const line of raw.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    const parts = trimmed.split(/\s+/u)
    if (parts.length >= 2) {
      const code = parts[0]
      const filePath = parts.slice(1).join(' ')
      let status: GitFileStatusEntry['status'] = 'modified'
      if (code.startsWith('A')) status = 'created'
      else if (code.startsWith('D')) status = 'deleted'
      result.push({ path: filePath, status, staged: true })
    }
  }
  return result
}

export function inspectWorkspaceGit(input: {
  store?: EngineStore
  workspaceId?: string
  workdir?: string
  targetCommit?: string
  compareCommit?: string
}): WorkspaceGitInspectResponse {
  let workdir = input.workdir?.trim()
  if (!workdir && input.workspaceId && input.store) {
    const workspaces = listWorkspaceRecords(input.store)
    const matched = workspaces.find((w) => w.workspaceId === input.workspaceId)
    if (matched) workdir = matched.workdir
  }
  if (!workdir) {
    workdir = process.cwd()
  }

  const absoluteWorkdir = canonicalizePath(workdir)
  if (!existsSync(absoluteWorkdir) || !statSync(absoluteWorkdir).isDirectory()) {
    return {
      ok: false,
      error: { code: 'workspace/invalid-directory', message: `工作区目录不存在：${absoluteWorkdir}` },
    }
  }

  let repoRoot: string
  try {
    repoRoot = resolveRepoRoot(absoluteWorkdir)
  } catch {
    return {
      ok: true,
      isGitRepo: false,
      workingChanges: { clean: true, files: [], patch: '' },
      commits: [],
    }
  }

  // 分支与 HEAD commit
  const branchRes = defaultGitRunner(['branch', '--show-current'], { cwd: repoRoot })
  const currentBranch = branchRes.stdout.toString('utf8').trim() || 'HEAD'
  const headRes = defaultGitRunner(['rev-parse', 'HEAD'], { cwd: repoRoot })
  const headCommit = headRes.code === 0 ? headRes.stdout.toString('utf8').trim() : undefined

  // 工作区状态 (porcelain v1)
  const statusRes = defaultGitRunner(['status', '--porcelain=v1', '-u'], { cwd: repoRoot })
  const statusRaw = statusRes.stdout.toString('utf8')
  const files: GitFileStatusEntry[] = []
  for (const rawLine of statusRaw.split('\n')) {
    const line = rawLine.trimEnd()
    if (line.length < 3) continue
    const code = line.slice(0, 2)
    const filePath = line.slice(3).trim()
    if (!filePath) continue
    let status: GitFileStatusEntry['status'] = 'modified'
    let staged = false
    if (code.startsWith('??')) {
      status = 'created'
      staged = false
    } else {
      if (code[0] === 'A' || code[1] === 'A') status = 'created'
      else if (code[0] === 'D' || code[1] === 'D') status = 'deleted'
      else status = 'modified'
      staged = code[0] !== ' ' && code[0] !== '?'
    }
    files.push({ path: filePath, status, staged })
  }

  // 未提交 diff
  let patch = ''
  if (headCommit) {
    const diffRes = defaultGitRunner(['-c', 'core.quotePath=false', 'diff', '--no-color', 'HEAD'], { cwd: repoRoot })
    if (diffRes.code === 0) patch = diffRes.stdout.toString('utf8')
  } else {
    const cachedDiff = defaultGitRunner(['-c', 'core.quotePath=false', 'diff', '--no-color', '--cached'], { cwd: repoRoot })
    if (cachedDiff.code === 0) patch = cachedDiff.stdout.toString('utf8')
  }

  // 提交历史
  const commits: GitCommitEntry[] = []
  const logRes = defaultGitRunner(['log', '-n', '30', '--pretty=format:%H\x1f%h\x1f%an\x1f%at\x1f%s'], { cwd: repoRoot })
  if (logRes.code === 0) {
    for (const line of logRes.stdout.toString('utf8').split('\n')) {
      if (!line.trim()) continue
      const parts = line.split('\x1f')
      if (parts.length >= 5) {
        commits.push({
          sha: parts[0],
          shortSha: parts[1],
          author: parts[2],
          date: Number(parts[3]) * 1000,
          message: parts[4],
        })
      }
    }
  }

  // 指定 commit diff
  let selectedDiff: WorkspaceGitInspectOk['selectedDiff']
  if (input.targetCommit) {
    const target = commits.find((c) => c.sha === input.targetCommit || c.shortSha === input.targetCommit)
    if (input.compareCommit) {
      const patchRes = defaultGitRunner(
        ['-c', 'core.quotePath=false', 'diff', '--no-color', `${input.compareCommit}..${input.targetCommit}`],
        { cwd: repoRoot },
      )
      const nameStatusRes = defaultGitRunner(
        ['diff', '--name-status', `${input.compareCommit}..${input.targetCommit}`],
        { cwd: repoRoot },
      )
      const commitPatch = patchRes.stdout.toString('utf8')
      const commitFiles = parseNameStatusOutput(nameStatusRes.stdout.toString('utf8'))
      selectedDiff = { commit: target, patch: commitPatch, files: commitFiles }
    } else {
      const patchRes = defaultGitRunner(
        ['-c', 'core.quotePath=false', 'show', '--pretty=', '--patch', input.targetCommit],
        { cwd: repoRoot },
      )
      const nameStatusRes = defaultGitRunner(
        ['show', '--name-status', '--pretty=', input.targetCommit],
        { cwd: repoRoot },
      )
      const commitPatch = patchRes.stdout.toString('utf8')
      const commitFiles = parseNameStatusOutput(nameStatusRes.stdout.toString('utf8'))
      selectedDiff = { commit: target, patch: commitPatch, files: commitFiles }
    }
  }

  return {
    ok: true,
    isGitRepo: true,
    repoRoot,
    currentBranch,
    headCommit,
    workingChanges: {
      clean: files.length === 0,
      files,
      patch,
    },
    commits,
    ...(selectedDiff ? { selectedDiff } : {}),
  }
}
