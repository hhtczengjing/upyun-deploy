/* eslint-disable no-shadow */
import * as core from '@actions/core'
import { run } from './main'

// eslint-disable-next-line github/no-then -- 顶层没有 async 上下文，这里只能用 .catch 兜底
run().catch((error: unknown) => {
  core.setFailed(error instanceof Error ? error.message : String(error))
})
