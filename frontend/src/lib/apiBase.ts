/**
 * 统一解析 API 基地址：
 * - 默认返回空字符串（走同源相对路径 `/api/...`），适用于 FastAPI 单端口托管与 Vite 开发代理；
 * - 如需独立跨域部署，可显式设置 `VITE_API_BASE`（兼容旧环境变量 `VITE_API_BASE_URL`）。
 */
const rawApiBase = (
  import.meta.env?.VITE_API_BASE ||
  import.meta.env?.VITE_API_BASE_URL ||
  ''
).trim()

export const API_BASE_URL = rawApiBase.replace(/\/+$/, '')
