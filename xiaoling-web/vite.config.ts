import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

const WEB_ROOT = fileURLToPath(new URL('.', import.meta.url))

interface BuildStamp {
  version: string
  commit: string
  dirty: boolean
  builtAt: string
}

function readBuildStamp(): BuildStamp {
  let version = '0.0.0'
  try {
    const pkg = JSON.parse(readFileSync(join(WEB_ROOT, 'package.json'), 'utf8')) as { version?: unknown }
    if (typeof pkg.version === 'string' && pkg.version.length > 0) version = pkg.version
  } catch {
    // 读不到回退 0.0.0
  }
  let commit = 'no-git'
  let dirty = false
  try {
    commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], {
      cwd: WEB_ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
    dirty = execFileSync('git', ['status', '--porcelain'], {
      cwd: WEB_ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim().length > 0
  } catch {
    commit = 'no-git'
    dirty = false
  }
  return { version, commit, dirty, builtAt: new Date().toISOString() }
}

function formatBuildLabel(stamp: BuildStamp): string {
  return `${stamp.version} · ${stamp.commit}${stamp.dirty ? '-dirty' : ''}`
}

export default defineConfig(() => {
  const stamp = readBuildStamp()
  return {
    base: './',
    define: {
      __APP_VERSION__: JSON.stringify(formatBuildLabel(stamp)),
      __APP_BUILD_AT__: JSON.stringify(stamp.builtAt),
    },
    plugins: [
      react(),
      tailwindcss(),
      {
        name: 'xiaoling-build-info',
        apply: 'build',
        closeBundle() {
          const info = { ...stamp, label: formatBuildLabel(stamp) }
          writeFileSync(join(WEB_ROOT, 'dist', 'build-info.json'), `${JSON.stringify(info, null, 2)}\n`, 'utf8')
        },
      },
    ],
    build: {
      outDir: 'dist',
      emptyOutDir: true,
      chunkSizeWarningLimit: 1024,
    },
  }
})
