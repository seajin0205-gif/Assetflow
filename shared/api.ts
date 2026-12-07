/**
 * Shared code between client and server
 * Useful to share types between client and server
 * and/or small pure JS functions that can be used on both client and server
 */

/**
 * Example response type for /api/demo
 */
export interface DemoResponse {
  message: string;
}

/** RFC 7807 Problem Details. */
export interface ProblemDetails {
  type: string;
  title: string;
  status: number;
  detail: string;
  instance?: string;
}

export interface OrderResponse {
  id: string;
  accountId: string;
  symbol: string;
  side: "buy" | "sell";
  type: "market" | "limit";
  quantity: number;
  limitPrice: string | null;
  status: "open" | "filled" | "cancelled";
  filledQuantity: number;
  averagePrice: string | null;
  reservedCash: string;
}

export interface AccountPosition {
  symbol: string;
  quantity: number;
  reservedQuantity: number;
  avgCost: string;
}

export interface AccountResponse {
  accountId: string;
  cash: string;
  reservedCash: string;
  buyingPower: string;
  positions: AccountPosition[];
}

export interface PlaceOrderRequest {
  symbol: string;
  side: "buy" | "sell";
  type: "market" | "limit";
  quantity: number;
  limitPrice?: number;
}

/**
 * State-changing requests must send this header. A cross-site HTML form cannot
 * set a custom header, so the header is checked together with the Origin list.
 */
export const CSRF_HEADER_NAME = "X-Assetflow-Request";
export const CSRF_HEADER_VALUE = "1";

export interface AuthUser {
  id: string;
  email: string;
}

export interface AuthResponse {
  user: AuthUser;
  accountId: string;
}
