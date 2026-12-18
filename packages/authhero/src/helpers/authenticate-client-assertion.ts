import { Context } from "hono";
import { decodeBase64Url } from "@authhero/adapter-interfaces";
import { Bindings, Variables } from "../types";
import { JSONHTTPException } from "../errors/json-http-exception";
import { getAuthUrl, getIssuer } from "../variables";
import { getEnrichedClient, EnrichedClient } from "./client";
import {
  verifyClientAssertion,
  ClientAssertionError,
  CLIENT_ASSERTION_TYPE,
} from "./client-assertion";
import { consumeClientAssertionJti } from "./client-assertion-replay";

/**
 * Read the client id from an assertion's unverified payload, for requests that
 * carry no explicit `client_id`. Never trust the result before
 * `authenticateClientAssertion` has verified the assertion.
 */
export function peekAssertionClientId(jwt: string): string | undefined {
  const parts = jwt.split(".");
  if (parts.length !== 3 || !parts[1]) return undefined;
  try {
    const payload = JSON.parse(
      new TextDecoder().decode(decodeBase64Url(parts[1])),
    );
    if (payload && typeof payload === "object") {
      const iss = (payload as Record<string, unknown>).iss;
      const sub = (payload as Record<string, unknown>).sub;
      if (typeof sub === "string") return sub;
      if (typeof iss === "string") return iss;
    }
  } catch {
    /* fall through — invalid JSON is caught when we verify the assertion. */
  }
  return undefined;
}

/**
 * Authenticate a client by the RFC 7523 `client_assertion` it sent. Shared by
 * the token and revocation endpoints, and deliberately run before either looks
 * at the token or grant in the request.
 *
 * Marks the request as `client_authenticated_via_assertion` and returns the
 * verified client id. Every failure throws.
 */
export async function authenticateClientAssertion(
  ctx: Context<{ Bindings: Bindings; Variables: Variables }>,
  params: {
    client_assertion: string;
    client_assertion_type?: string;
    client_id?: string;
    client_secret?: string;
  },
): Promise<string> {
  if (params.client_assertion_type !== CLIENT_ASSERTION_TYPE) {
    throw new JSONHTTPException(400, {
      error: "invalid_request",
      error_description: `client_assertion_type must be ${CLIENT_ASSERTION_TYPE}`,
    });
  }
  // RFC 6749 §2.3: a client MUST NOT use more than one auth method.
  if (params.client_secret !== undefined) {
    throw new JSONHTTPException(400, {
      error: "invalid_request",
      error_description:
        "client_secret and client_assertion are mutually exclusive",
    });
  }

  const assertionClientId =
    params.client_id ?? peekAssertionClientId(params.client_assertion);
  if (!assertionClientId) {
    throw new JSONHTTPException(400, {
      error: "invalid_request",
      error_description:
        "client_id could not be determined from client_assertion",
    });
  }

  let assertionClient: EnrichedClient;
  try {
    assertionClient = await getEnrichedClient(
      ctx.env,
      assertionClientId,
      ctx.var.tenant_id,
    );
  } catch {
    throw new JSONHTTPException(401, {
      error: "invalid_client",
      error_description: "client not found",
    });
  }

  const tokenEndpoint = `${getAuthUrl(ctx.env, ctx.var.custom_domain)}oauth/token`;
  const issuer = getIssuer(ctx.env, ctx.var.custom_domain);

  try {
    const verified = await verifyClientAssertion(
      params.client_assertion,
      assertionClient,
      {
        acceptedAudiences: [tokenEndpoint, issuer],
        leewaySeconds: ctx.env.CLIENT_ASSERTION_LEEWAY_SECONDS,
        maxLifetimeSeconds: ctx.env.CLIENT_ASSERTION_MAX_LIFETIME_SECONDS,
      },
    );
    // RFC 7521 §4.2: the assertion authentication method MUST match the
    // method the client registered. Block clients that registered with a
    // non-assertion method (or `none`) from authenticating via assertion.
    const registered = assertionClient.token_endpoint_auth_method;
    if (registered === "none") {
      throw new JSONHTTPException(401, {
        error: "invalid_client",
        error_description:
          "public clients must not authenticate with client_assertion",
      });
    }
    if (
      (registered === "client_secret_jwt" ||
        registered === "private_key_jwt") &&
      registered !== verified.method
    ) {
      throw new JSONHTTPException(401, {
        error: "invalid_client",
        error_description: `client_assertion method ${verified.method} does not match registered token_endpoint_auth_method ${registered}`,
      });
    }
    // RFC 7523 §3: the assertion's `jti` makes it single use. Spend it
    // after the signature and method checks and before the client counts
    // as authenticated, so a captured assertion cannot be replayed for the
    // rest of its lifetime.
    const jtiConsumed = await consumeClientAssertionJti(
      ctx,
      ctx.var.tenant_id,
      {
        clientId: verified.clientId,
        jti: verified.jti,
        exp: verified.exp,
      },
    );
    if (!jtiConsumed) {
      throw new JSONHTTPException(401, {
        error: "invalid_client",
        error_description: "client_assertion has already been used",
      });
    }

    ctx.set("client_authenticated_via_assertion", true);
    return verified.clientId;
  } catch (e) {
    if (e instanceof ClientAssertionError) {
      // RFC 6749 §5.2 enumerates the valid `error` values for the token
      // endpoint. Translate internal assertion error codes to those.
      const error =
        e.code === "unsupported_alg" ? "invalid_request" : "invalid_client";
      throw new JSONHTTPException(401, {
        error,
        error_description: e.message,
      });
    }
    throw e;
  }
}
