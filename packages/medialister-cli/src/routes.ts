// Every route of the Medialister client API and the command that calls it.
// tests/routes.test.ts compares this table with openapi/medialister.json, so
// a route added to the spec fails the tests until a command covers it.

export interface Route {
  method: "GET" | "POST" | "PATCH" | "DELETE";
  path: string;
  command: string;
}

export const ROUTES: readonly Route[] = [
  { method: "GET", path: "/api/offers", command: "offers search" },
  { method: "GET", path: "/api/offers/{id}", command: "offers get" },
  { method: "GET", path: "/api/keyword_insights", command: "keyword-insights" },
  { method: "GET", path: "/api/balances", command: "balance" },

  { method: "GET", path: "/api/default_projects", command: "projects list" },
  { method: "POST", path: "/api/default_projects", command: "projects create" },
  { method: "GET", path: "/api/default_projects/{id}", command: "projects get" },
  { method: "PATCH", path: "/api/default_projects/{id}", command: "projects update" },
  { method: "DELETE", path: "/api/default_projects/{id}", command: "projects delete" },

  { method: "GET", path: "/api/campaigns", command: "campaigns list" },
  { method: "POST", path: "/api/campaigns", command: "campaigns create" },
  { method: "GET", path: "/api/campaigns/{id}", command: "campaigns get" },
  { method: "PATCH", path: "/api/campaigns/{id}", command: "campaigns update" },
  { method: "DELETE", path: "/api/campaigns/{id}", command: "campaigns delete" },

  { method: "POST", path: "/api/carts", command: "cart create" },
  { method: "GET", path: "/api/carts/{id}", command: "cart get" },
  { method: "GET", path: "/api/carts/{cartId}/cart_items", command: "cart items" },
  { method: "POST", path: "/api/carts/{cartId}/cart_items", command: "cart add" },
  { method: "POST", path: "/api/carts/{cartId}/cart_items/batch_create", command: "cart add-batch" },
  { method: "POST", path: "/api/carts/{cartId}/change-product-quantity", command: "cart set-quantity" },
  { method: "PATCH", path: "/api/cart_items/{id}", command: "cart update-item" },
  { method: "PATCH", path: "/api/cart_items/batch", command: "cart update-items" },
  { method: "DELETE", path: "/api/cart_items/{id}", command: "cart remove-item" },
  { method: "POST", path: "/api/carts/{cartId}/checkout", command: "cart checkout" },
  { method: "POST", path: "/api/carts/{cartId}/external_checkout", command: "cart external-checkout" },

  { method: "GET", path: "/api/orders", command: "orders list" },
  { method: "GET", path: "/api/orders/{id}", command: "orders get" },
  { method: "PATCH", path: "/api/orders/{id}/update-content", command: "orders update-content" },
  { method: "PATCH", path: "/api/orders/{id}/send-to-review", command: "orders send-to-review" },
  { method: "PATCH", path: "/api/orders/{id}/accept-conditions", command: "orders accept-conditions" },
  { method: "PATCH", path: "/api/orders/{id}/approve-link-placement", command: "orders approve-link" },
  { method: "PATCH", path: "/api/orders/{id}/reject-link-placement", command: "orders reject-link" },
  { method: "POST", path: "/api/orders/{id}/cancel", command: "orders cancel" },
  { method: "POST", path: "/api/orders/{id}/cancellation-request", command: "orders cancellation-request" },

  { method: "GET", path: "/api/orders/{id}/messages", command: "chat list" },
  { method: "GET", path: "/api/orders/{id}/external_messages", command: "chat list --external-customer" },
  { method: "POST", path: "/api/chat_messages", command: "chat send" },
  { method: "POST", path: "/api/external_chat_messages", command: "chat send --external-customer" },
  { method: "PATCH", path: "/api/chat_messages/read-all", command: "chat read-all" },
  { method: "PATCH", path: "/api/external_chat_messages/read-all", command: "chat read-all --external-customer" },
  { method: "PATCH", path: "/api/chat_messages/{id}/read", command: "chat read" },

  { method: "POST", path: "/api/media_objects", command: "media upload" },
  { method: "GET", path: "/api/media_objects/{id}", command: "media download" },

  { method: "GET", path: "/api/webhook_endpoints", command: "webhooks list" },
  { method: "POST", path: "/api/webhook_endpoints", command: "webhooks create" },
  { method: "GET", path: "/api/webhook_endpoints/{id}", command: "webhooks get" },
  { method: "PATCH", path: "/api/webhook_endpoints/{id}", command: "webhooks update" },
  { method: "POST", path: "/api/webhook_endpoints/{id}/ping", command: "webhooks ping" },
  { method: "POST", path: "/api/webhook_endpoints/{id}/rotate-secret", command: "webhooks rotate-secret" },
  { method: "GET", path: "/api/webhook_endpoints/{endpointId}/events", command: "webhooks events" },
];

/**
 * Commands that spend money or cannot be undone. They refuse to run without
 * `--yes`; hosts wrapping this CLI should gate them behind a human approval.
 */
export const GATED_COMMANDS = [
  "cart checkout",
  "cart external-checkout",
  "cart remove-item",
  "orders approve-link",
  "orders accept-conditions",
  "orders cancel",
  "projects delete",
  "campaigns delete",
  "webhooks rotate-secret",
  "api (any method but GET)",
] as const;
