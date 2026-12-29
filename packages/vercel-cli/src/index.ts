/**
 * Library entrypoint. Exposes `buildProgram()` for in-process wrappers like
 * `@mirage-cli/vercel`, plus the read-only API client and query helpers.
 */
export { buildProgram, getClient, parseProjectRef, VERSION } from "./cli.ts";
export {
  ApiError,
  BASE_URL,
  VercelClient,
  type ClientOptions,
  type FetchFn,
  type MetricDescriptor,
  type MetricSpec,
  type MetricsQuery,
  type MetricsResult,
  type Project,
  type ResultRow,
  type Row,
  type Team,
} from "./client.ts";
export { parseFormat, render, type Format } from "./format.ts";
export { timeRange, toRows } from "./query.ts";
