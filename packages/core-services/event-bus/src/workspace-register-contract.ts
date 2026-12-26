/**
 * 「登记项目」数据面（`bus/fsBrowseDirectories` / `bus/projectRegister`）的 wire 契约。
 *
 * 为什么单独一个文件：web 前端要直接 import 这些形状，而实现文件
 * （`workspace-register.ts`）含 `node:fs` / `node:os` —— 前端 bundle 不能把 Node 模块
 * 拖进来。契约文件与既有 `code-contract.ts` / `task-page-contract.ts` 同一分工。
 *
 * 安全口径（写死在这里，UI 文案与服务端同源）：
 * - 浏览**只返回目录名**，不返回文件、不读文件内容；
 * - 符号链接子目录不跟进、不列出；
 * - 系统目录 / 家目录私有目录 / 密钥目录一律拒绝（见实现文件的硬黑名单）。
 */

/** 一个可进入的目录（浏览结果与起点锚都复用这个形状）。 */
export interface FsBrowseEntry {
  name: string
  /** realpath 归一化后的绝对路径。 */
  path: string
}

/**
 * `bus/fsBrowseDirectories` 的成功回执。
 *
 * - `path` 省略（起点模式）：`path` 为空串、`name` 为空串、`parent` 为 null，
 *   `directories` 与 `roots` 都是起点锚定集合；
 * - 正常浏览：`directories` 只含**直接子目录**（一层），`roots` 始终回传起点集合方便前端
 *   一次请求就能画出「回到起点」入口。
 */
export interface FsBrowseDirectoriesOk {
  ok: true
  /** 省略 path 的起点模式 = 空串。 */
  path: string
  /** 有可返回的上级目录才给；根 / 上级被黑名单拦截时 null。 */
  parent: string | null
  name: string
  roots: FsBrowseEntry[]
  directories: FsBrowseEntry[]
  /** 子目录数封顶或读目录失败时如实标注（不假装全量）。 */
  truncated: boolean
  /** 截断 / 跳过符号链接的补充说明（如实展示给用户）。 */
  note?: string
}

export interface FsBrowseDirectoriesFailure {
  ok: false
  error: { code: string; message: string }
}

export type FsBrowseDirectoriesResponse = FsBrowseDirectoriesOk | FsBrowseDirectoriesFailure

/** 登记成功后的工作区事实（前端据此刷新下拉并自动选中）。 */
export interface ProjectRegistrationView {
  workspaceId: string
  scenarioId: string
  /** realpath 归一化后的绝对路径。 */
  workdir: string
  state: string
  /** false = 这个目录之前已登记（幂等返回既有工作区，不重复建行）。 */
  created: boolean
  alreadyRegistered: boolean
}

export type ProjectRegisterResponse =
  | { ok: true; result: ProjectRegistrationView }
  | { ok: false; error: { code: string; message: string } }

/** 登记新项目默认挂到内置代码场景（`ws_code`）。 */
export const DEFAULT_PROJECT_SCENARIO_ID = 'ws_code'
