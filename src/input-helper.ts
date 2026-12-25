import * as core from '@actions/core'
import { Inputs } from './constants'

export interface UploadInputs {
  srcPath: string
  destPath: string
}

/**
 * 解析 `path` 输入，格式为每行一条 `本地路径->远端目录`。
 *
 * 无法解析的行不再被静默丢弃：它们会作为 `invalidLines` 返回，由调用方决定
 * 是否让步骤失败，否则 `dist->/` 这类笔误会导致“什么都没传但显示成功”。
 */
export function getInputs(): {
  inputs: UploadInputs[]
  invalidLines: string[]
} {
  const raw = core.getInput(Inputs.Path, { required: true })
  const lines = raw
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => line.length > 0)

  const inputs: UploadInputs[] = []
  const invalidLines: string[] = []
  for (const line of lines) {
    const items = line.split('->')
    if (
      items.length === 2 &&
      items[0].trim() !== '' &&
      items[1].trim() !== ''
    ) {
      inputs.push({ srcPath: items[0].trim(), destPath: items[1].trim() })
    } else {
      invalidLines.push(line)
    }
  }
  return { inputs, invalidLines }
}
