import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterEach, describe, expect, it } from '@jest/globals'
import { normalizeRemoteDir } from '../src/utils'
import { buildRemotePath, uploadArtifact } from '../src/upyun-helper'

describe('normalizeRemoteDir', () => {
  const cases: [string, string][] = [
    ['/', ''],
    ['', ''],
    ['//', ''],
    ['///', ''],
    ['dist', 'dist'],
    ['/dist', 'dist'],
    ['dist/', 'dist'],
    ['/dist/', 'dist'],
    ['versions/v1', 'versions/v1'],
    ['  /versions/  ', 'versions'],
    ['\\dist\\', 'dist']
  ]

  it.each(cases)('normalizes %p to %p', (input: string, expected: string) => {
    expect(normalizeRemoteDir(input)).toBe(expected)
  })
})

describe('buildRemotePath', () => {
  it('keeps the bucket root path free of a double slash', () => {
    // 这是回归用例：`destPath="/"` 曾拼出 `//name`，SDK 会把它当作协议相对
    // URL，主机名被替换成文件名，请求打到了错误的主机上。
    expect(buildRemotePath('/', 'out/index.extended.json')).toBe(
      '/index.extended.json'
    )
  })

  const combos: [string, string, string][] = [
    ['/', '/a.json', '/a.json'],
    ['', '/a.json', '/a.json'],
    ['dist', '/dist/a.json', '/dist/a.json'],
    ['/dist/', '/dist/a.json', '/dist/a.json'],
    ['dist/', '/dist/a.json', '/dist/a.json'],
    ['//', '/a.json', '/a.json']
  ]

  it.each(combos)(
    'destPath %p + src %p -> %p',
    (dest: string, src: string, expected: string) => {
      const remote = buildRemotePath(dest, src)
      expect(remote).toBe(expected)
      // 任何结果都不能以 `//` 开头，否则 url.resolve 会改写主机
      expect(remote.startsWith('//')).toBe(false)
    }
  )

  it('uses the basename of the source path', () => {
    const src = path.join('build', 'nested', 'file.tgz')
    expect(buildRemotePath('artifacts', src)).toBe('/artifacts/file.tgz')
  })

  it('rejects a srcPath without a file name', () => {
    // 注意 `build/` 在 POSIX 下 base 为 `build`，真正取不到文件名的是空串
    expect(() => buildRemotePath('dist', '')).toThrow(/file name/)
  })
})

describe('uploadArtifact 的前置校验（不发起真实请求）', () => {
  const savedEnv = { ...process.env }

  afterEach(() => {
    process.env = { ...savedEnv }
  })

  it('源文件是目录时返回 ok:false，而不是抛异常或挂起', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'upyun-dir-'))
    try {
      const result = await uploadArtifact(dir, '/')
      expect(result.ok).toBe(false)
      expect(result.error).toMatch(/not a regular file/)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('缺少凭据时返回 ok:false 并列出缺失的变量', async () => {
    delete process.env.UPYUN_SERVICE_NAME
    delete process.env.UPYUN_OPERATOR
    delete process.env.UPYUN_PASSWORD

    const file = path.join(os.tmpdir(), `upyun-${Date.now()}.json`)
    fs.writeFileSync(file, '{}')
    try {
      const result = await uploadArtifact(file, 'dist')
      expect(result.ok).toBe(false)
      expect(result.remotePath).toBe(`/dist/${path.basename(file)}`)
      expect(result.error).toMatch(/UPYUN_SERVICE_NAME/)
    } finally {
      fs.rmSync(file, { force: true })
    }
  })
})
