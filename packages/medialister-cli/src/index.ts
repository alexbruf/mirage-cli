/**
 * Library entrypoint. Exposes `buildProgram()` for in-process wrappers like
 * `@mirage-cli/medialister`, plus the client, the route table and the
 * renderer so consumers can build on the same pieces.
 */
export {
  buildProgram,
  getClient,
  kebab,
  offerQuery,
  resolveOrderId,
  resolveOrganization,
  OFFER_FILTERS,
  VERSION,
  type OfferFilter,
} from "./cli.ts";
export {
  ApiError,
  DEFAULT_BASE_URL,
  MedialisterClient,
  idOf,
  iri,
  retryAfterMs,
  toPage,
  type ClientOptions,
  type Page,
  type Query,
  type QueryValue,
  type RequestOptions,
  type Row,
} from "./client.ts";
export { GATED_COMMANDS, ROUTES, type Route } from "./routes.ts";
export { parseFormat, render, type Format } from "./format.ts";
