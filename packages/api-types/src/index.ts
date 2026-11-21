/**
 * GENERATED FILE — DO NOT EDIT BY HAND.
 *
 * Managed by `node scripts/generate-api-types.mjs`, which reads /openapi.json
 * from the running Jamio Music API and replaces this entire file with types for
 * every request body, parameter set and declared response body in that document.
 *
 * This checked-in copy is the MINIMAL FALLBACK: it keeps the workspace
 * typechecking when no API is running and has not yet been regenerated. Run the
 * generator (see packages/api-types/README.md) to get the complete, live set.
 */

/** POST /api/v1/auth/register — request body. */
export interface PostApiV1AuthRegisterRequestBody {
  email: string;
  password: string;
  displayName: string;
}

/** POST /api/v1/auth/login — request body. */
export interface PostApiV1AuthLoginRequestBody {
  email: string;
  password: string;
}

/** GET /api/v1/tracks — query parameters. */
export interface GetApiV1TracksQuery {
  q?: string;
  ids?: string;
  limit?: number;
  offset?: number;
}

/** GET /api/v1/tracks/{id} — path parameters. */
export interface GetApiV1TracksIdPathParams {
  id: string;
}

/** GET /api/v1/health — response body. */
export interface GetApiV1HealthResponse {
  ok: boolean;
  version: string;
  uptimeSeconds: number;
  streams: unknown;
}

/** Common error envelope returned on 4xx/5xx responses. */
export interface ApiErrorResponse {
  error: string;
  statusCode?: number;
  message?: string;
}
