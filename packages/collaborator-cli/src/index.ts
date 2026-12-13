/**
 * Library entrypoint. Exposes `buildProgram()` for in-process wrappers like
 * `@mirage-cli/collaborator`, plus the API client, the catalog filter table
 * and the renderer.
 */
export { buildProgram, getClient, ROUTES, VERSION } from "./cli.ts";
export {
  ApiError,
  CollaboratorClient,
  DEFAULT_BASE_URL,
  formatMoney,
  toApiError,
  type ClientOptions,
  type FetchFn,
  type Method,
  type Money,
  type Page,
  type Pagination,
  type Query,
  type RequestOptions,
  type Row,
} from "./client.ts";
export { CREATOR_FILTERS, CREATOR_SORTS, creatorQuery, flagName, type CreatorFilter } from "./filters.ts";
export { parseFormat, render, type Format } from "./format.ts";
