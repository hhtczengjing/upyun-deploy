// no-shadow 对 TS enum 声明本身报误报（报在 `export enum Inputs` 这一行），
// 与下方已有的 unused-vars 豁免原因相同，故一并在此文件内关闭。
/* eslint-disable no-shadow, no-unused-vars */
export enum Inputs {
  Path = 'path'
}
