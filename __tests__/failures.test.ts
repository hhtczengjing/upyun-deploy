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

jest.mock('@actions/core')
const mockedCore = core as jest.Mocked<typeof core>

type InitResult = { fileSize: number; partCount: number; uuid?: string }
type HeadResult = { size: number }

// 用可控的假 Client 驱动 uploadArtifact 的每一个失败分支
const mockClient = {
  initMultipartUpload: jest.fn<() => Promise<InitResult | false>>(),
  multipartUpload: jest.fn<() => Promise<boolean>>(),
  completeMultipartUpload: jest.fn<() => Promise<boolean>>(),
  headFile: jest.fn<() => Promise<HeadResult | false>>()
}
const MockClient = jest.fn(() => mockClient)

jest.mock('upyun', () => ({
  Client: MockClient,
  // Service 只需是一个可构造的类，uploadArtifact 不会读取它的字段
  Service: function FakeService(name: string): { serviceName: string } {
    return { serviceName: name }
  }
}))

/* eslint-disable import/first -- jest.mock 必须位于 import 之前才会被提升生效 */
import { uploadArtifact } from '../src/upyun-helper'
import { run } from '../src/main'
import { getInputs } from '../src/input-helper'
/* eslint-enable import/first */

jest.mock('../src/input-helper', () => ({ getInputs: jest.fn() }))
const mockedGetInputs = getInputs as jest.MockedFunction<typeof getInputs>

let workDir = ''
let file = ''
const savedEnv = { ...process.env }

beforeEach(() => {
  jest.clearAllMocks()
  workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'upyun-fail-'))
  file = path.join(workDir, 'index.extended.json')
  fs.writeFileSync(file, 'x'.repeat(300 * 1024))
  process.env.UPYUN_SERVICE_NAME = 'demo'
  process.env.UPYUN_OPERATOR = 'op'
  process.env.UPYUN_PASSWORD = 'pw'
})

afterEach(() => {
  fs.rmSync(workDir, { recursive: true, force: true })
  process.env = { ...savedEnv }
})

function uploadErrorLine(): string {
  const call = mockedCore.error.mock.calls.find(c =>
    String(c[0]).includes('failed:')
  )
  return call ? String(call[0]) : ''
}

describe('uploadArtifact 各失败分支都必须带上可读原因', () => {
  it('initiate 被拒', async () => {
    mockClient.initMultipartUpload.mockResolvedValue(false)
    const r = await uploadArtifact(file, '/')
    expect(r.ok).toBe(false)
    expect(r.error).toMatch(/initMultipartUpload was rejected/)
  })

  it('initiate 没返回 uuid', async () => {
    mockClient.initMultipartUpload.mockResolvedValue({
      fileSize: 10,
      partCount: 1,
      uuid: undefined
    })
    const r = await uploadArtifact(file, '/')
    expect(r.ok).toBe(false)
    expect(r.error).toMatch(/no x-upyun-multi-uuid/)
    // 绝不能继续 complete
    expect(mockClient.completeMultipartUpload).not.toHaveBeenCalled()
  })

  it('某个分片被拒', async () => {
    mockClient.initMultipartUpload.mockResolvedValue({
      fileSize: 2048,
      partCount: 2,
      uuid: 'u-1'
    })
    mockClient.multipartUpload
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false)
    const r = await uploadArtifact(file, '/')
    expect(r.ok).toBe(false)
    expect(r.error).toMatch(/part 1\/2/)
    expect(mockClient.completeMultipartUpload).not.toHaveBeenCalled()
  })

  it('complete 被拒', async () => {
    mockClient.initMultipartUpload.mockResolvedValue({
      fileSize: 10,
      partCount: 1,
      uuid: 'u-1'
    })
    mockClient.multipartUpload.mockResolvedValue(true)
    mockClient.completeMultipartUpload.mockResolvedValue(false)
    const r = await uploadArtifact(file, '/')
    expect(r.ok).toBe(false)
    expect(r.error).toMatch(/completeMultipartUpload was rejected/)
  })

  it('complete 成功但回读不到文件', async () => {
    mockClient.initMultipartUpload.mockResolvedValue({
      fileSize: 10,
      partCount: 1,
      uuid: 'u-1'
    })
    mockClient.multipartUpload.mockResolvedValue(true)
    mockClient.completeMultipartUpload.mockResolvedValue(true)
    mockClient.headFile.mockResolvedValue(false)
    const r = await uploadArtifact(file, '/')
    expect(r.ok).toBe(false)
    expect(r.error).toMatch(/not visible via headFile/)
  })

  it('回读得到的字节数不一致', async () => {
    mockClient.initMultipartUpload.mockResolvedValue({
      fileSize: 10,
      partCount: 1,
      uuid: 'u-1'
    })
    mockClient.multipartUpload.mockResolvedValue(true)
    mockClient.completeMultipartUpload.mockResolvedValue(true)
    mockClient.headFile.mockResolvedValue({ size: 4 })
    const r = await uploadArtifact(file, '/')
    expect(r.ok).toBe(false)
    expect(r.error).toMatch(/size mismatch.*remote=4, local=10/)
  })

  it('SDK 抛异常（如网络错误）时原样抛给调用方，由 run 兜底', async () => {
    mockClient.initMultipartUpload.mockRejectedValue(
      new Error('upyun - response error: Request failed with status code 403')
    )
    await expect(uploadArtifact(file, '/')).rejects.toThrow(/403/)
  })

  it('全部成功时 ok 为 true', async () => {
    mockClient.initMultipartUpload.mockResolvedValue({
      fileSize: 10,
      partCount: 1,
      uuid: 'u-1'
    })
    mockClient.multipartUpload.mockResolvedValue(true)
    mockClient.completeMultipartUpload.mockResolvedValue(true)
    mockClient.headFile.mockResolvedValue({ size: 10 })
    const r = await uploadArtifact(file, '/')
    expect(r).toEqual({
      ok: true,
      remotePath: '/index.extended.json',
      uuid: 'u-1'
    })
  })
})

describe('端到端：失败必须出现在日志里且步骤失败', () => {
  it('complete 被拒时打印原因、写出 output 并 setFailed', async () => {
    mockedGetInputs.mockReturnValue({
      inputs: [{ srcPath: file, destPath: '/' }],
      invalidLines: []
    })
    mockClient.initMultipartUpload.mockResolvedValue({
      fileSize: 10,
      partCount: 1,
      uuid: 'u-1'
    })
    mockClient.multipartUpload.mockResolvedValue(true)
    mockClient.completeMultipartUpload.mockResolvedValue(false)

    await run()

    expect(uploadErrorLine()).toMatch(/completeMultipartUpload was rejected/)
    expect(mockedCore.setFailed).toHaveBeenCalledTimes(1)
    expect(mockedCore.setFailed.mock.calls[0][0]).toMatch(
      /1\/1 artifact\(s\) failed/
    )
    const output = JSON.parse(
      mockedCore.setOutput.mock.calls.at(-1)![1] as string
    )
    expect(output[0]).toMatchObject({ ok: false })
    expect(output[0].error).toMatch(/completeMultipartUpload/)
  })

  it('SDK 抛异常时同样打印原因并 setFailed', async () => {
    mockedGetInputs.mockReturnValue({
      inputs: [{ srcPath: file, destPath: 'dist' }],
      invalidLines: []
    })
    mockClient.initMultipartUpload.mockRejectedValue(
      new Error('upyun - response error: Request failed with status code 403')
    )

    await run()

    expect(uploadErrorLine()).toContain('403')
    expect(mockedCore.setFailed).toHaveBeenCalledTimes(1)
  })
})

describe('失败结果的分类与排障上下文', () => {
  async function runWith(clientSetup: () => void): Promise<void> {
    mockedGetInputs.mockReturnValue({
      inputs: [{ srcPath: file, destPath: '/' }],
      invalidLines: []
    })
    clientSetup()
    await run()
  }

  it('initiate 被拒 -> kind=rejected, stage=initiate', async () => {
    mockClient.initMultipartUpload.mockResolvedValue(false)
    await runWith(() => undefined)
    const out = JSON.parse(mockedCore.setOutput.mock.calls.at(-1)![1] as string)
    expect(out[0]).toMatchObject({
      ok: false,
      kind: 'rejected',
      stage: 'initiate'
    })
  })

  it('分片失败 -> stage=upload 且带上 uuid', async () => {
    await runWith(() => {
      mockClient.initMultipartUpload.mockResolvedValue({
        fileSize: 2048,
        partCount: 2,
        uuid: 'u-42'
      })
      mockClient.multipartUpload.mockResolvedValue(false)
    })
    const out = JSON.parse(mockedCore.setOutput.mock.calls.at(-1)![1] as string)
    expect(out[0]).toMatchObject({ ok: false, stage: 'upload', uuid: 'u-42' })
    // 日志里必须能看到 uuid
    const all = mockedCore.error.mock.calls.map(c => String(c[0])).join('\n')
    expect(all).toContain('uuid=u-42')
    expect(all).toContain('stage=upload')
  })

  it('complete 成功但回读不到 -> 标记 silent-drop 并给出明确告警', async () => {
    await runWith(() => {
      mockClient.initMultipartUpload.mockResolvedValue({
        fileSize: 10,
        partCount: 1,
        uuid: 'u-7'
      })
      mockClient.multipartUpload.mockResolvedValue(true)
      mockClient.completeMultipartUpload.mockResolvedValue(true)
      mockClient.headFile.mockResolvedValue(false)
    })
    const out = JSON.parse(mockedCore.setOutput.mock.calls.at(-1)![1] as string)
    expect(out[0]).toMatchObject({
      ok: false,
      kind: 'silent-drop',
      stage: 'verify',
      uuid: 'u-7'
    })
    expect(mockedCore.warning).toHaveBeenCalledTimes(1)
    expect(mockedCore.warning.mock.calls[0][0]).toMatch(
      /NOT a transient network error/
    )
  })

  it('字节数不一致同样归为 silent-drop', async () => {
    await runWith(() => {
      mockClient.initMultipartUpload.mockResolvedValue({
        fileSize: 10,
        partCount: 1,
        uuid: 'u-8'
      })
      mockClient.multipartUpload.mockResolvedValue(true)
      mockClient.completeMultipartUpload.mockResolvedValue(true)
      mockClient.headFile.mockResolvedValue({ size: 3 })
    })
    const out = JSON.parse(mockedCore.setOutput.mock.calls.at(-1)![1] as string)
    expect(out[0]).toMatchObject({ kind: 'silent-drop', stage: 'verify' })
  })

  it('SDK 抛异常 -> kind=exception', async () => {
    await runWith(() => {
      mockClient.initMultipartUpload.mockRejectedValue(new Error('boom'))
    })
    const out = JSON.parse(mockedCore.setOutput.mock.calls.at(-1)![1] as string)
    expect(out[0]).toMatchObject({ ok: false, kind: 'exception' })
  })

  it('缺凭据 -> kind=config, stage=precheck', async () => {
    delete process.env.UPYUN_PASSWORD
    await runWith(() => undefined)
    const out = JSON.parse(mockedCore.setOutput.mock.calls.at(-1)![1] as string)
    expect(out[0]).toMatchObject({ kind: 'config', stage: 'precheck' })
  })
})

describe('SDK 抛异常时也要定位到阶段', () => {
  it('initiate 抛 401 -> stage=initiate, remotePath 可用', async () => {
    mockedGetInputs.mockReturnValue({
      inputs: [{ srcPath: file, destPath: '/' }],
      invalidLines: []
    })
    mockClient.initMultipartUpload.mockRejectedValue(
      new Error('Request failed with status code 401')
    )

    await run()

    const out = JSON.parse(mockedCore.setOutput.mock.calls.at(-1)![1] as string)
    expect(out[0]).toMatchObject({
      ok: false,
      kind: 'exception',
      stage: 'initiate',
      remotePath: '/index.extended.json'
    })
    const logged = mockedCore.error.mock.calls.map(c => String(c[0])).join('\n')
    expect(logged).toContain('stage=initiate')
  })

  it('分片阶段抛异常 -> stage=upload 且带 uuid', async () => {
    mockedGetInputs.mockReturnValue({
      inputs: [{ srcPath: file, destPath: '/' }],
      invalidLines: []
    })
    mockClient.initMultipartUpload.mockResolvedValue({
      fileSize: 2048,
      partCount: 2,
      uuid: 'u-99'
    })
    mockClient.multipartUpload.mockRejectedValue(new Error('socket hang up'))

    await run()

    const out = JSON.parse(mockedCore.setOutput.mock.calls.at(-1)![1] as string)
    expect(out[0]).toMatchObject({ stage: 'upload', uuid: 'u-99' })
  })
})
