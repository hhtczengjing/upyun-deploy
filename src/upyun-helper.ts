/* eslint-disable no-shadow */
// eslint-disable-next-line import/no-unresolved -- 运行时导出已确认包含 Client/Service，属 import/named 误报
// eslint-disable-next-line import/named
import { Client, Service } from 'upyun'
import * as core from '@actions/core'
import path from 'path'
import { normalizeRemoteDir, isFile } from './utils'

/**
 * 失败分类，便于下游按类别处理：
 * - `config`    配置错误（缺凭据、源路径非法），重试无意义
 * - `rejected`  又拍云明确返回失败状态码
 * - `silent-drop` complete 返回成功，但回读拿不到文件/内容不符
 * - `exception` 未预期的异常（网络错误等）
 */
export type UploadErrorKind =
  | 'config'
  | 'rejected'
  | 'silent-drop'
  | 'exception'

/** 上传结果：成功时 `ok` 为 true，失败时带上可直接进 job summary 的原因 */
export interface UploadResult {
  ok: boolean
  remotePath?: string
  uuid?: string
  /** 失败分类，成功时缺省 */
  kind?: UploadErrorKind
  /** 失败所处的阶段：precheck/initiate/upload/complete/verify */
  stage?: string
  error?: string
}

/** 统一构造失败结果，保证每个出口都带上阶段信息 */
function fail(
  remotePath: string,
  stage: string,
  kind: UploadErrorKind,
  error: string,
  uuid?: string
): UploadResult {
  return { ok: false, remotePath, uuid, stage, kind, error }
}

function buildService(): Service {
  // 环境变量缺失属于配置错误，应该在真正发请求前就失败
  const missing = [
    'UPYUN_SERVICE_NAME',
    'UPYUN_OPERATOR',
    'UPYUN_PASSWORD'
  ].filter(name => !process.env[name])
  if (missing.length > 0) {
    throw new Error(`missing environment variable(s): ${missing.join(', ')}`)
  }
  return new Service(
    process.env.UPYUN_SERVICE_NAME as string,
    process.env.UPYUN_OPERATOR,
    process.env.UPYUN_PASSWORD
  )
}

/** 抛出异常时携带阶段与 uuid，供 run() 打印排障上下文 */
export interface UploadError extends Error {
  stage?: string
  uuid?: string
  remotePath?: string
}

/** 给 SDK 抛出的异常补上阶段信息，然后重新抛出（不吞掉原始错误） */
function annotate(
  error: unknown,
  stage: string,
  remotePath: string,
  uuid?: string
): never {
  const err = (
    error instanceof Error ? error : new Error(String(error))
  ) as UploadError
  err.stage = stage
  err.remotePath = remotePath
  if (uuid) {
    err.uuid = uuid
  }
  throw err
}

/** 由桶内目录和本地文件拼出远端完整路径，保证结果始终以单个 `/` 开头 */
export function buildRemotePath(destPath: string, srcPath: string): string {
  const dir = normalizeRemoteDir(destPath)
  const base = path.parse(srcPath).base
  if (!base) {
    throw new Error(`cannot derive a file name from srcPath: ${srcPath}`)
  }
  return dir === '' ? `/${base}` : `/${dir}/${base}`
}

/**
 * 上传单个文件。
 *
 * 约定：上传链路上的任何失败（凭据缺失、某个分片失败、complete 被拒、回读校验不过）
 * 都以返回 `{ ok: false }` 的形式表达，保证调用方一定能拿到结构化的失败原因；
 * 未预期的异常（网络错误等）原样抛出，由 `run()` 捕获后并入同一份结果。
 * 这里绝不再静默 resolve，否则就会出现“日志绿色但文件没写”。
 */
export async function uploadArtifact(
  srcPath: string,
  destPath: string
): Promise<UploadResult> {
  const remotePath = buildRemotePath(destPath, srcPath)
  core.info(`uploading: ${srcPath} -> ${remotePath}`)

  if (!isFile(srcPath)) {
    return fail(
      remotePath,
      'precheck',
      'config',
      `srcPath is not a regular file: ${srcPath}`
    )
  }

  let client: Client
  try {
    client = new Client(buildService())
  } catch (error) {
    // 凭据缺失是可预期的配置错误，同样以结构化结果返回
    return fail(remotePath, 'precheck', 'config', (error as Error).message)
  }

  // 1. initiate 阶段：必须同时拿到 2xx 与 uuid，否则后续所有请求都会带着空的
  //    x-upyun-multi-uuid 发出，又拍云可能返回 204 却没真正写入。
  let init
  try {
    init = await client.initMultipartUpload(remotePath, srcPath)
  } catch (error) {
    annotate(error, 'initiate', remotePath)
  }
  if (init === false) {
    return fail(
      remotePath,
      'initiate',
      'rejected',
      'initMultipartUpload was rejected by upyun'
    )
  }
  const { fileSize, partCount, uuid } = init
  if (!uuid) {
    // SDK 在响应头缺失时会把 uuid 置为 undefined，此时必须直接失败，
    // 而不是继续拿 undefined 去 complete（会变成一次无法发现的空写入）。
    return fail(
      remotePath,
      'initiate',
      'rejected',
      'initMultipartUpload returned no x-upyun-multi-uuid; aborting'
    )
  }
  core.info(
    `multipart session started: remotePath=${remotePath}, uuid=${uuid}, ` +
      `fileSize=${fileSize}, partCount=${partCount}`
  )

  // 2. 逐个分片上传，任何一片失败都要立即中止，不留半成品
  for (let partId = 0; partId < partCount; partId++) {
    let uploaded
    try {
      uploaded = await client.multipartUpload(remotePath, srcPath, uuid, partId)
    } catch (error) {
      annotate(error, 'upload', remotePath, uuid)
    }
    if (!uploaded) {
      return fail(
        remotePath,
        'upload',
        'rejected',
        `part ${partId}/${partCount} upload was rejected by upyun`,
        uuid
      )
    }
  }

  // 3. complete：SDK 只把 201/204 视为成功，这里再断言一次
  core.info(`completeMultipartUpload: remotePath=${remotePath}, uuid=${uuid}`)
  let completed
  try {
    completed = await client.completeMultipartUpload(remotePath, uuid)
  } catch (error) {
    annotate(error, 'complete', remotePath, uuid)
  }
  if (!completed) {
    return fail(
      remotePath,
      'complete',
      'rejected',
      'completeMultipartUpload was rejected by upyun',
      uuid
    )
  }

  // 4. 回读确认：HEAD 拿到的字节数必须与本地一致，避免“接口成功但内容没落地”
  let remote
  try {
    remote = await client.headFile(remotePath)
  } catch (error) {
    annotate(error, 'verify', remotePath, uuid)
  }
  if (remote === false || remote === null) {
    // complete 返回成功却读不到文件：这是又拍云端“接受但丢弃”的典型特征，
    // 单独归类，避免被当成普通网络失败处理
    return fail(
      remotePath,
      'verify',
      'silent-drop',
      'completeMultipartUpload reported success but the file is not visible ' +
        'via headFile (possible silent drop on the upyun side); verify the ' +
        'source object manually before retrying',
      uuid
    )
  }
  if (Number(remote.size) !== fileSize) {
    return fail(
      remotePath,
      'verify',
      'silent-drop',
      `size mismatch after upload: remote=${remote.size}, local=${fileSize}`,
      uuid
    )
  }

  return { ok: true, remotePath, uuid }
}
