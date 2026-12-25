# upyun-deploy

把构建产物上传到又拍云存储的 GitHub Action。

## Usage

```yaml
- name: Upload
  uses: hhtczengjing/upyun-deploy@v1
  env:
    UPYUN_SERVICE_NAME: ${{ secrets.UPYUN_SERVICE_NAME }}
    UPYUN_OPERATOR: ${{ secrets.UPYUN_OPERATOR }}
    UPYUN_PASSWORD: ${{ secrets.UPYUN_PASSWORD }}
  with:
    path: |
      version.json->/
      dist/index.tgz->artifacts/
```

## Inputs

| 名称   | 必填 | 说明                 |
| ------ | ---- | -------------------- |
| `path` | 是   | 上传映射列表，见下文 |

`path` 每行一条 `本地路径->远端目录` 映射。远端目录可以是 `/`（桶根）、
`dist`、`/dist/`，会自动规范化。**不支持含空格的文件路径**（按空白切分）。

## Environment variables

本 action 通过**环境变量**（而非 `with` 输入）读取又拍云凭据。三个变量均为必填，
缺失或为空时会在上传开始前直接失败（`kind=config`，`stage=precheck`），不会发出
任何请求。

| 名称                 | 必填 | 说明                               |
| -------------------- | ---- | ---------------------------------- |
| `UPYUN_SERVICE_NAME` | 是   | 又拍云存储服务名（即 bucket 名称） |
| `UPYUN_OPERATOR`     | 是   | 操作员名称                         |
| `UPYUN_PASSWORD`     | 是   | 操作员密码                         |

**推荐做法：** 把凭据存放在仓库 Secrets 中，再通过 `env` 传入，避免明文出现在工
作流文件里。

```yaml
- name: Upload
  uses: hhtczengjing/upyun-deploy@v1
  env:
    UPYUN_SERVICE_NAME: ${{ secrets.UPYUN_SERVICE_NAME }}
    UPYUN_OPERATOR: ${{ secrets.UPYUN_OPERATOR }}
    UPYUN_PASSWORD: ${{ secrets.UPYUN_PASSWORD }}
  with:
    path: dist/index.tgz->artifacts/
```

注意：

- 环境变量必须在**使用该 action 的那一个 step** 上声明（或声明在 job/workflow 级
  别），声明在其它 step 上不会生效；
- 凭据缺失时失败信息会列出具体缺少哪些变量，便于排查；
- 本 action 自身不会把任何凭据写入日志；但请勿在其它 step 中用 `echo` 等方式打印
  这些变量。

## Outputs

| 名称     | 说明                       |
| -------- | -------------------------- |
| `result` | 上传结果 JSON 数组，见下文 |

每个元素的结构如下：

```json
{
  "srcPath": "dist/index.tgz",
  "destPath": "artifacts/",
  "ok": true,
  "remotePath": "/artifacts/index.tgz",
  "uuid": "xxxxxxxx"
}
```

失败时 `ok` 为 `false`，并带上 `error`、`kind` 和 `stage`。详见
[CHANGELOG](./CHANGELOG.md)。

## 失败语义

- 任意文件上传失败、`path` 中有无法解析的行、或一个映射都没解析出来时，**步骤会
  失败**（`setFailed`）；
- 失败时仍会写出 `result` output，方便下游步骤做汇总；
- 单个文件成功需要同时满足：initiate 拿到 `uuid`、所有分片返回成功、complete 成
  功、并且**上传后 `HEAD` 回读的字节数与本地一致**，避免“接口返回成功但内容没落
  地”。

## Development

```bash
npm ci
npm test          # 单元测试
npm run lint
npm run all       # format + lint + test + coverage + package
```

修改 `src/` 后必须执行 `npm run package` 重新生成 `dist/`，`check-dist` 工作流会
校验两者是否一致。
