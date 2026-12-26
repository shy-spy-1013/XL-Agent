
/** 一个终端上已登记的项目目录（只给展示信息，不含完整本机路径）。 */
export interface NodeMeshWorkspaceView {
  id: string
  label: string
  /** 目录名（由本机路径取末段；绝不暴露完整路径）。 */
  dirName: string
  /**
   * 是否可由网页「移出」：
   * - 启动 `--workspace` / `NODE_WORKSPACES` 传入的静态目录 = false；
   * - 网页远程浏览动态登记的目录 = true（缺省按 false 处理，旧 Worker 一律不可移出）。
   */
  removable?: boolean
  /**
   * 已登记工作区根的**稳定指纹**（路径 SHA-256 前 16 位）。
   *
   * 只用于票据 / 授权坐标绑定「同一个 workspaceId 是否仍指向同一根目录」，
   * 不是路径，也不能反推路径；同 id 重新登记到不同目录时指纹会变，旧票自然失效。
   */
  fingerprint?: string
}

/** 一个执行终端（内置云端或已登记远端）。 */
export interface NodeMeshNodeView {
  nodeId: string
  label: string
  /** `darwin` / `win32` / `linux` / 其它平台字符串（原样展示）。 */
  os: string
  /** 内置云端节点 = true。 */
  builtin: boolean
  online: boolean
  /** 最近心跳 / 消息时间（毫秒）；内置节点为 null。 */
  lastSeenAt: number | null
  /** 首个工作区目录名（只给展示，不含完整路径；兼容 v1）。 */
  workspaceName: string
  /** 该终端登记的独立项目目录（多目录时前端显示「目录」下拉）。 */
  workspaces: NodeMeshWorkspaceView[]
  /** v3-B：终端声明的能力（`git-worktree` / `delegate` / `local-tools` 等；additive）。 */
  capabilities?: string[]
  /** v3-B：在线终端携带的本地工具数（离线 / 未知恒为 0；additive）。 */
  localToolCount?: number
}

/** 远端只读列目录的单条结果（与 `packages/core-services/node-mesh/src/protocol.ts` 的帧字段同形）。 */
export interface FsListEntry {
  name: string
  kind: 'file' | 'dir'
  /** 文件字节数；目录为 null。 */
  size: number | null
  /** 敏感 / 不可读条目仍列出，但前端不得发起内容读取。 */
  readable?: boolean
}

export interface FsError {
  code:
    | 'workspace-unknown'
    | 'workspace-unavailable'
    | 'invalid-path'
    | 'outside-workspace'
    | 'sensitive-path'
    | 'not-found'
    | 'not-a-directory'
    | 'not-a-file'
    | 'unreadable'
    | 'node-offline'
    | 'node-unknown'
    | 'node-disabled'
    /** 列举 / 读取期间会话执行终端或目录被切换：本次请求已作废，避免拼出两个工作区的混合结果。 */
    | 'workspace-changed'
  message: string
}

export type FsListResult =
  | {
      ok: true
      workspaceId: string
      /** 规范化后的相对目录（无前导 `/`；根目录为空串）。 */
      path: string
      entries: FsListEntry[]
      truncated: boolean
      note?: string
    }
  | { ok: false; error: FsError }

export type FsReadResult =
  | {
      ok: true
      kind: 'text'
      path: string
      text: string
      truncated: boolean
      bytes: number
      sha256: string
      mime: string
    }
  | { ok: true; kind: 'binary'; path: string; bytes: number; sha256: string; mime: string }
  | { ok: false; error: FsError }

/** `bus/nodesList()`：节点列表 + 当前会话所选终端 / 目录。 */
export interface NodesListResponse {
  available: boolean
  reason?: string
  generatedAt: number
  nodes: NodeMeshNodeView[]
  selectedNodeId: string
  /** 当前会话所选远端项目目录 id；云端 / 未选择为 null。 */
  selectedWorkspaceId: string | null
  /**
   * 会话绑定的远端目录已不在该节点在线列表里（例如被网页「移出」）时的清晰提示；
   * 正常 / 云端为 null。前端据此提示「所选文件夹已移出，请重选」。
   */
  workspaceSelectionIssue?: string | null
}

/** `bus/sessionSetNode({nodeId, workspaceId?, sessionId?})`：切换当前会话的执行终端 / 目录。 */
export interface SessionSetNodeResponse {
  nodeId: string
  previousNodeId: string
  /** 切换后的远端项目目录 id；云端为 null。 */
  workspaceId: string | null
  previousWorkspaceId: string | null
  changed: boolean
  /** 目录是否变化（切终端自动落到首个目录也计入）。 */
  workspaceChanged: boolean
  /** 易懂中文回执：切到离线节点会明确提示命令将直接失败。 */
  note: string
}

/**
 * `bus/executionTarget({sessionId?})`：**服务端权威**执行目标（前端文件浏览路由用）。
 *
 * 只读 SQLite `session_settings.execution.node_id` / `execution.node_workspace_id`，
 * 不依赖前端轮询快照：快照未就绪 / 轮询失败时前端也必须先问这一条（失败即 fail-closed），
 * 绝不静默回落到云端同名文件。
 */
export type ExecutionTargetResponse =
  | { ok: true; nodeId: string; workspaceId: string | null }
  | { ok: false; code: 'workspace-unknown' | 'runtime-unavailable'; message: string }

// ───────────────────────── v3-A：托管常驻服务 / 文件传输 ─────────────────────────

export interface NodeServiceViewWire {
  serviceId: string
  name: string
  argv: string[]
  workspaceId: string
  cwd: string
  pid: number | null
  status: 'running' | 'exited'
  startedAt: number
  exitedAt?: number
  exitCode?: number | null
}

export type NodeServicesListResponse =
  | { ok: true; nodeId: string; services: NodeServiceViewWire[]; limit: number }
  | { ok: false; code: string; message: string }

export type NodeServiceStopResponse =
  | { ok: true; nodeId: string; service: NodeServiceViewWire }
  | { ok: false; code: string; message: string }

export type NodeServiceLogsResponse =
  | { ok: true; nodeId: string; serviceId: string; lines: string[]; truncated: boolean; redactions: number }
  | { ok: false; code: string; message: string }

/** `bus/nodeFsTransfer`：远端小文件经 Event-Bus 取得（base64；前端预览 / 下载复用）。 */
export type NodeFsTransferResponse =
  | { ok: true; nodeId: string; path: string; bytes: number; sha256: string; mime: string; dataBase64: string }
  | { ok: false; code: string; message: string }


/** 远端电脑文件夹浏览器的一条子目录（**不含宿主机绝对路径**）。 */
export interface NodeBrowseEntryView {
  name: string
  relativePath: string
  alreadyRegistered: boolean
  workspaceId?: string
}

export interface NodeBrowseBreadcrumbView {
  name: string
  relativePath: string
}

/**
 * `bus/nodeBrowseDirs({sessionId?, nodeId, relativePath?})`：浏览所选远端电脑的主目录树。
 *
 * 离线 / 未登记 / 能力缺失 / 越界 / 敏感目录一律结构化失败（中文原因），
 * **绝不回落到云端或当前设备目录**。
 */
export type NodeBrowseDirsResponse =
  | {
      ok: true
      nodeId: string
      rootLabel: string
      relativePath: string
      breadcrumbs: NodeBrowseBreadcrumbView[]
      entries: NodeBrowseEntryView[]
      truncated: boolean
    }
  | { ok: false; code: string; message: string }

/** `bus/nodeWorkspaceAdd({sessionId?, nodeId, relativePath, label?})`：动态登记远端文件夹。 */
export type NodeWorkspaceAddResponse =
  | {
      ok: true
      nodeId: string
      alreadyRegistered: boolean
      workspace: NodeMeshWorkspaceView
      workspaces: NodeMeshWorkspaceView[]
    }
  | { ok: false; code: string; message: string }

/** `bus/nodeWorkspaceRemove({sessionId?, nodeId, workspaceId})`：移出远端文件夹。 */
export type NodeWorkspaceRemoveResponse =
  | {
      ok: true
      nodeId: string
      workspaces: NodeMeshWorkspaceView[]
      /**
       * 附加说明（可省略）：例如「文件夹已移出，但某些托管服务无法确认终止」。
       * 前端应当如实展示，不能假装一切都清理干净。
       */
      note?: string
    }
  | { ok: false; code: string; message: string }

/**
 * `bus/cloudWorkspaceCreate({name, sessionId?})`：云端托管免路径工作区。
 *
 * 只需一个友好名称：云端在内部受管目录 `<engineHome>/workspaces/<slug>-<hash>` 建好
 * 隔离文件夹（`0700` + realpath 围栏），登记进 `workspaces` 后立即绑定当前会话。
 * 返回结构**不含宿主机绝对路径**。
 */
export type CloudWorkspaceCreateResponse =
  | {
      ok: true
      workspaceId: string
      displayName: string
      binding: {
        status: string
        workspaceId: string | null
        scenarioId: string | null
        workdir: string | null
        reason: string | null
      } | null
    }
  | { ok: false; code: string; message: string }
