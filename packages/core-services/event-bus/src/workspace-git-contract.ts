/**
 * 「工作区 Git 审阅与版本浏览」数据面的 wire 契约。
 *
 * 供服务端读实现（`workspace-git.ts`）与前端视图（`workspace-git-store.ts`）共享。
 * 零 Node 依赖，web 打包可安全引用。
 */

export interface GitCommitEntry {
  sha: string
  shortSha: string
  message: string
  author: string
  date: number
}

export interface GitFileStatusEntry {
  path: string
  status: 'modified' | 'created' | 'deleted'
  staged: boolean
}

export interface WorkspaceGitInspectInput {
  workspaceId?: string
  workdir?: string
  targetCommit?: string
  compareCommit?: string
}

export interface WorkspaceGitInspectOk {
  ok: true
  isGitRepo: boolean
  repoRoot?: string
  currentBranch?: string
  headCommit?: string
  workingChanges: {
    clean: boolean
    files: GitFileStatusEntry[]
    patch: string
  }
  commits: GitCommitEntry[]
  selectedDiff?: {
    commit?: GitCommitEntry
    patch: string
    files: GitFileStatusEntry[]
  }
}

export interface WorkspaceGitInspectFailure {
  ok: false
  error: { code: string; message: string }
}

export type WorkspaceGitInspectResponse = WorkspaceGitInspectOk | WorkspaceGitInspectFailure
