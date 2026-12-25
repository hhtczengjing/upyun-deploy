import fs from 'fs'

/**
 * 把用户在 `path` 输入里写的目录规范化成桶内相对目录：
 * `/`、`''`、`//`、`/dist/` 分别得到 `''`、`''`、`''`、`dist`。
 *
 * 这一步是必须的：SDK 用 `url.resolve('/', remotePath)` 处理远端路径，
 * 如果直接拼出 `//index.json`，`//` 会被当成协议相对 URL，主机名会被替换成
 * `index.json`，请求会打到完全无关的主机上。
 */
export function normalizeRemoteDir(destPath: string): string {
  return destPath
    .trim()
    .replace(/\\/g, '/') // Windows 风格分隔符统一成 `/`
    .replace(/^\/+/, '')
    .replace(/\/+$/, '')
}

/** 是否为普通文件；先判断存在性，避免 lstatSync 在目录/不存在时直接抛异常 */
export function isFile(srcPath: string): boolean {
  if (!fs.existsSync(srcPath)) {
    return false
  }
  return fs.statSync(srcPath).isFile()
}
