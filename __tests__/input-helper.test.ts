import { afterEach, describe, expect, it } from '@jest/globals'
import { getInputs } from '../src/input-helper'

function setPath(value: string): void {
  // @actions/core 的 getInput 读的是 INPUT_<NAME>（空格转下划线、大写）
  process.env.INPUT_PATH = value
}

afterEach(() => {
  delete process.env.INPUT_PATH
})

describe('getInputs', () => {
  it('解析基本的 src->dest 映射', () => {
    setPath('out/a.json->/')
    expect(getInputs()).toEqual({
      inputs: [{ srcPath: 'out/a.json', destPath: '/' }],
      invalidLines: []
    })
  })

  it('支持多行、空行与多余空格', () => {
    setPath('\n  out/a.json -> /dist \n\n out/b.tgz->artifacts/ \n')
    const { inputs, invalidLines } = getInputs()
    expect(invalidLines).toEqual([])
    expect(inputs).toEqual([
      { srcPath: 'out/a.json', destPath: '/dist' },
      { srcPath: 'out/b.tgz', destPath: 'artifacts/' }
    ])
  })

  it('缺少箭头的行不再被静默丢弃', () => {
    setPath('dist->/\nindex.json')
    const { inputs, invalidLines } = getInputs()
    expect(inputs).toEqual([{ srcPath: 'dist', destPath: '/' }])
    expect(invalidLines).toEqual(['index.json'])
  })

  it('箭头一侧为空也算非法', () => {
    setPath('->/dist\na.json->')
    expect(getInputs()).toEqual({
      inputs: [],
      invalidLines: ['->/dist', 'a.json->']
    })
  })

  it('保留 Windows 路径中的内容', () => {
    setPath('C:\\build\\a.json->/')
    expect(getInputs().inputs).toEqual([
      { srcPath: 'C:\\build\\a.json', destPath: '/' }
    ])
  })
})
