import fs from 'fs'
import os from 'os'
import path from 'path'
import * as core from '@actions/core'
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest
} from '@jest/globals'
import { getInputs } from '../src/input-helper'
import { run } from '../src/main'
import * as upyunHelper from '../src/upyun-helper'
import { isFile } from '../src/utils'

jest.mock('@actions/core')
const mockedCore = core as jest.Mocked<typeof core>

// run() 每次都会读取 inputs，因此按用例替换 getInput 的返回值
jest.mock('../src/input-helper', () => ({
  getInputs: jest.fn()
}))

const mockedGetInputs = getInputs as jest.MockedFunction<typeof getInputs>

function lastOutput(): unknown {
  const call = mockedCore.setOutput.mock.calls.at(-1)
  return call ? JSON.parse(call[1] as string) : undefined
}

beforeEach(() => {
  jest.clearAllMocks()
})

describe('run() 失败必须传播为步骤失败', () => {
  it('没有可用映射时调用 setFailed', async () => {
    mockedGetInputs.mockReturnValue({ inputs: [], invalidLines: [] })
    await run()

    expect(mockedCore.setFailed).toHaveBeenCalledTimes(1)
    expect(mockedCore.setFailed.mock.calls[0][0]).toMatch(/no artifacts/)
  })

  it('存在无法解析的行时调用 setFailed 并逐行报错', async () => {
    mockedGetInputs.mockReturnValue({
      inputs: [],
      invalidLines: ['dist->/'] // 缺少箭头，曾被静默忽略
    })
    await run()

    expect(mockedCore.error).toHaveBeenCalledWith(
      expect.stringContaining('dist->/')
    )
    expect(mockedCore.setFailed).toHaveBeenCalledTimes(1)
  })

  it('上传返回 ok:false 时调用 setFailed，同时仍然写出 output', async () => {
    mockedGetInputs.mockReturnValue({
      inputs: [{ srcPath: 'out/a.json', destPath: '/' }],
      invalidLines: []
    })
    const spy = jest
      .spyOn(upyunHelper, 'uploadArtifact')
      .mockResolvedValue({ ok: false, error: 'completeMultipartUpload ...' })

    await run()
    spy.mockRestore()

    expect(mockedCore.setFailed).toHaveBeenCalledTimes(1)
    expect(mockedCore.setFailed.mock.calls[0][0]).toMatch(/1\/1 artifact/)
    // 下游检查步骤需要能读到失败明细
    expect(lastOutput()).toEqual([
      expect.objectContaining({ srcPath: 'out/a.json', ok: false })
    ])
  })

  it('uploadArtifact 抛异常时也转为失败而不是让 job 变绿', async () => {
    mockedGetInputs.mockReturnValue({
      inputs: [{ srcPath: 'out/a.json', destPath: '/' }],
      invalidLines: []
    })
    const spy = jest
      .spyOn(upyunHelper, 'uploadArtifact')
      .mockRejectedValue(new Error('ECONNREFUSED'))

    await run()
    spy.mockRestore()

    expect(mockedCore.setFailed.mock.calls[0][0]).toMatch(/ECONNREFUSED/)
  })

  it('部分文件失败时仍上传其余文件并报告失败数', async () => {
    mockedGetInputs.mockReturnValue({
      inputs: [
        { srcPath: 'out/ok.json', destPath: '/' },
        { srcPath: 'out/bad.json', destPath: '/' }
      ],
      invalidLines: []
    })
    const spy = jest
      .spyOn(upyunHelper, 'uploadArtifact')
      .mockImplementation(async srcPath =>
        srcPath.endsWith('bad.json')
          ? { ok: false, error: 'boom' }
          : { ok: true, remotePath: '/ok.json', uuid: 'u-1' }
      )

    await run()

    // 断言必须在 mockRestore 之前，否则调用记录会被一起清掉
    expect(spy).toHaveBeenCalledTimes(2)
    expect(mockedCore.setFailed.mock.calls[0][0]).toMatch(/1\/2 artifact/)
    expect(lastOutput()).toHaveLength(2)
    spy.mockRestore()
  })

  it('全部成功时不调用 setFailed', async () => {
    mockedGetInputs.mockReturnValue({
      inputs: [{ srcPath: 'out/a.json', destPath: 'dist' }],
      invalidLines: []
    })
    const spy = jest
      .spyOn(upyunHelper, 'uploadArtifact')
      .mockResolvedValue({ ok: true, remotePath: '/dist/a.json', uuid: 'u-1' })

    await run()
    spy.mockRestore()

    expect(mockedCore.setFailed).not.toHaveBeenCalled()
    expect(lastOutput()).toEqual([
      expect.objectContaining({ ok: true, remotePath: '/dist/a.json' })
    ])
  })
})

describe('isFile 对目录不再抛异常', () => {
  let dir = ''

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'upyun-action-'))
  })
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('目录返回 false 而不是抛出', async () => {
    expect(() => isFile(dir)).not.toThrow()
    expect(isFile(dir)).toBe(false)
  })

  it('不存在的路径返回 false', async () => {
    expect(isFile(path.join(dir, 'missing.json'))).toBe(false)
  })

  it('普通文件返回 true', async () => {
    const file = path.join(dir, 'a.json')
    fs.writeFileSync(file, '{}')
    expect(isFile(file)).toBe(true)
  })
})
