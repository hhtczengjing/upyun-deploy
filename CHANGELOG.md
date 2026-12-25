# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Fixed

- **上传失败后步骤仍然显示成功。** 此前单个文件上传失败或 `path` 无法解析时，
  action 只往结果数组里 push 一条记录就继续执行，`completeMultipartUpload` 返回
  `false` 也被原样 `resolve`，导致日志显示成功、源站文件却没变。现在任意文件失
  败、存在无法解析的映射行、或一条映射都没有时，都会通过 `setFailed` 让步骤失
  败；失败时仍然写出 `result` output 供下游步骤断言。
- **initiate 未校验 `uuid`。** 上游 SDK 在响应头缺失时会把 `uuid` 置为
  `undefined`，随后仍会带着它去 complete，形成一次无法发现的空写入。现在
  initiate 后断言 `uuid` 存在，缺失即失败。
- **目录或不存在的路径导致挂起。** `lstatSync` 在 `new Promise` 执行器内同步抛
  错，既不会 `resolve` 也不会 `reject`，job 会卡到超时。上传链路已改为
  `async/await`， `isFile` 对目录和缺失路径返回 `false`。
- **`destPath` 为 `/` 时拼出 `//name`。** 双斜杠会使签名路径与请求路径不一致。现
  在远端路径统一规范化，桶根始终得到 `/name`。
- **上传后缺少确认。** complete 成功后会再 `HEAD` 一次，比对远端字节数与本地文件
  大小；不一致或读不到对象时单独标记为 `silent-drop` 并给出告警。
- **失败信息不足以排障。** 失败结果现在携带 `stage`（`precheck`/`initiate`/
  `upload`/`complete`/`verify`）、`kind`、`remotePath` 和 `uuid`，SDK 抛出的异常
  也会补上出错阶段。

### Added

- 单元测试（此前为 0）：覆盖路径规范化、输入解析、失败传播和各类上传失败分支。
- CI 增加两个真实运行 action 的冒烟用例，断言非法输入必须让步骤失败。

### Changed

- `result` output 的结构由 `{ srcPath, destPath, result: boolean }` 改为
  `{ srcPath, destPath, ok, remotePath, uuid, stage, kind, error }`。读取该
  output 的下游工作流需要相应调整。
- `path` 输入中无法解析的行不再被静默忽略，而是逐行报错并让步骤失败。
- `npm test` 移除 `--passWithNoTests`。
- 移除未使用的 `readFile` / `exists` / `isDirectory` 工具函数。

## [1.0.0] - 2024-08-17

### Added

- 初始版本：通过 `path` 输入的 `本地路径->远端目录` 映射，将文件上传到又拍云存
  储。
