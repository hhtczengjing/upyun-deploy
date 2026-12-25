import * as core from '@actions/core'
import { getInputs } from './input-helper'
import { uploadArtifact, UploadError, UploadResult } from './upyun-helper'

interface StepResult extends UploadResult {
  srcPath: string
  destPath: string
}

export async function run(): Promise<void> {
  const { inputs, invalidLines } = getInputs()

  // 1. 解析失败的行要显式报出来，不能继续跑
  for (const line of invalidLines) {
    core.error(`invalid path mapping (expected "src->destPath"): ${line}`)
  }

  // 2. 一条都没解析出来时，直接失败：无论是笔误还是漏填，
  //    “什么都没上传却显示成功”都是最危险的静默失败
  if (inputs.length === 0) {
    core.setOutput('result', JSON.stringify([]))
    core.setFailed(
      invalidLines.length > 0
        ? `no valid path mapping found; ${invalidLines.length} line(s) could not be parsed`
        : 'no artifacts specified in the "path" input'
    )
    return
  }

  const results: StepResult[] = []
  for (const input of inputs) {
    let result: UploadResult
    try {
      result = await uploadArtifact(input.srcPath, input.destPath)
    } catch (error) {
      // 网络/鉴权等异常同样要算作失败，而不是让整个步骤带着数组正常结束
      const annotated = error as UploadError
      result = {
        ok: false,
        kind: 'exception',
        stage: annotated.stage,
        uuid: annotated.uuid,
        remotePath: annotated.remotePath,
        error: (error as Error).message
      }
    }
    results.push({ ...result, ...input })
    if (result.ok) {
      core.info(`uploaded: ${input.srcPath} -> ${result.remotePath}`)
    } else {
      core.error(
        `failed: ${input.srcPath} -> ${input.destPath}: ${result.error}`
      )
      // 单独一行打印排障上下文：multipart 问题几乎都要靠 uuid + 阶段定位
      const context = [
        `stage=${result.stage ?? 'unknown'}`,
        `kind=${result.kind ?? 'unknown'}`,
        result.remotePath ? `remotePath=${result.remotePath}` : undefined,
        result.uuid ? `uuid=${result.uuid}` : undefined
      ].filter(Boolean)
      core.error(`  ↳ ${context.join(', ')}`)

      if (result.kind === 'silent-drop') {
        core.warning(
          'The upload API reported success but the object on the bucket does ' +
            'not match the local file. This is NOT a transient network error: ' +
            'check the remote object manually before retrying.'
        )
      }
    }
  }

  // 3. 无论如何都先写出 output，保证下游“检查上传结果”的步骤仍有数据可看
  core.setOutput('result', JSON.stringify(results))

  const failures = results.filter(r => !r.ok)
  if (failures.length > 0) {
    const details = failures
      .map(f => `${f.srcPath} (${f.error ?? 'unknown error'})`)
      .join('; ')
    core.setFailed(
      `${failures.length}/${results.length} artifact(s) failed to upload: ${details}`
    )
  }
}
