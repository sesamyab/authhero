import { OpenAPIHono, createRoute, z } from "@hono/zod-openapi";
import { HTTPException } from "hono/http-exception";
import { UNIVERSAL_AUTH_SESSION_EXPIRES_IN_SECONDS } from "../../constants";
import { X509Certificate } from "@peculiar/x509";
import { nanoid } from "nanoid";
import { Bindings, Variables } from "../../types";
import {
  AuthorizationResponseMode,
  LogTypes,
} from "@authhero/adapter-interfaces";
import { logMessage } from "../../helpers/logging";
import {
  createSamlLogoutResponse,
  createSamlMetadata,
  parseSamlLogoutRequestQuery,
} from "../../helpers/saml";
import {
  decodeSamlPostMessage,
  inflateDecompress,
  parseSamlAuthnRequest,
  SamlAuthnRequestInfo,
} from "@authhero/saml/core";
import {
  SamlRequestSignatureError,
  verifySamlRequestSignature,
} from "../../helpers/saml-request-signature";
import { clearAuthCookie, getAuthCookie } from "../../utils/cookies";
import { sendBackchannelLogout } from "../../helpers/backchannel-logout";
import { sessionImpersonationContext } from "../../helpers/impersonation";
import { ImpersonationContext } from "../../types/Variables";
import { Context } from "hono";
import { stringifyAuth0Client } from "../../utils/client-info";
import { setTenantId } from "../../helpers/set-tenant-id";
import { getEnrichedClient } from "../../helpers/client";
import { resolveLoginEntryPath } from "../../helpers/login-entry-path";
import { isValidRedirectUrl } from "../../utils/is-valid-redirect-url";
import { JSONHTTPException } from "../../errors/json-http-exception";
import { resolveSigningKeys } from "../../helpers/signing-keys";
import { defineRoute } from "../../utils/define-route";
import { createSamlSpMetadata } from "@authhero/saml/core";
import { findConnectionByName } from "../../utils/connections";
import { getSamlAcsUrls, getSamlSpEntityId } from "../../strategies/samlp";
import { getSamlIdpEntityId } from "../../helpers/saml-idp-issuer";
import { getTenantBaseUrl } from "../../helpers/tenant-base-url";

// SP metadata for an inbound `samlp` connection (Auth0's
// /samlp/metadata?connection=). The IdP admin imports it to register AuthHero.
const getSpMetadata = defineRoute({
  route: createRoute({
    tags: ["saml"],
    method: "get",
    path: "/metadata",
    request: {
      query: z.object({
        connection: z.string(),
      }),
    },
    responses: {
      200: {
        description: "SAML service provider metadata",
        content: {
          "text/xml": {
            schema: z.string(),
          },
        },
      },
      400: {
        description: "Bad Request",
      },
      404: {
        description: "Connection not found",
      },
    },
  }),
  handler: async (ctx) => {
    const { connection: connectionName } = ctx.req.valid("query");
    const tenantId = ctx.var.tenant_id;
    if (!tenantId) {
      throw new JSONHTTPException(400, {
        error: "invalid_request",
        error_description: "Tenant could not be resolved from the request",
      });
    }

    const connection = await findConnectionByName(
      ctx,
      tenantId,
      connectionName,
    );
    if (!connection || connection.strategy !== "samlp") {
      throw new JSONHTTPException(404, {
        error: "not_found",
        error_description: "SAML connection not found",
      });
    }

    // Publish the tenant's SAML certificates when AuthnRequests are signed,
    // so the IdP can verify them.
    let signingCertificates: string[] = [];
    if (connection.options?.signSAMLRequest) {
      const keys = await resolveSigningKeys(
        ctx.env.data.keys,
        tenantId,
        ctx.env.signingKeyMode,
        { purpose: "publish", type: "saml_encryption" },
      );
      signingCertificates = keys.map((key) =>
        new X509Certificate(key.cert).toString("base64"),
      );
    }

    // The ACS URLs the connection's logins send: on the tenant's own host
    // (the default, wherever the metadata is fetched from), plus the
    // request-host ones direct `/authorize?connection=` logins keep.
    const [acsUrl, ...additionalAcsUrls] = await getSamlAcsUrls(
      ctx,
      connection,
      tenantId,
    );
    if (!acsUrl) {
      throw new JSONHTTPException(500, { message: "No ACS URL" });
    }
    const metadata = createSamlSpMetadata({
      entityId: getSamlSpEntityId(tenantId, connection),
      assertionConsumerServiceUrl: acsUrl,
      additionalAssertionConsumerServiceUrls: additionalAcsUrls,
      signingCertificates,
      authnRequestsSigned: Boolean(connection.options?.signSAMLRequest),
    });

    return new Response(metadata, {
      headers: { "Content-Type": "text/xml" },
    });
  },
});
const getMetadataByClient_id = defineRoute({
  route: createRoute({
    tags: ["saml"],
    method: "get",
    path: "/metadata/{client_id}",
    request: {
      params: z.object({
        client_id: z.string(),
      }),
    },
    responses: {
      200: {
        description: "Decoded SAML Request",
        content: {
          "text/xml": {
            schema: z.string(),
          },
        },
      },
      400: {
        description: "Bad Request",
      },
    },
  }),
  handler: async (ctx) => {
    const { client_id } = ctx.req.valid("param");

    const client = await getEnrichedClient(ctx.env, client_id);

    // Publish every live SAML certificate, not just the signing one: a service
    // provider that reads this document can then accept assertions from both
    // the outgoing and incoming key for the length of a rotation's grace
    // period, which is what makes a zero-downtime rotation possible.
    const signingKeys = await resolveSigningKeys(
      ctx.env.data.keys,
      client.tenant.id,
      ctx.env.signingKeyMode,
      { purpose: "publish", type: "saml_encryption" },
    );

    if (signingKeys.length === 0) {
      throw new HTTPException(500, {
        message: "No signing key found",
      });
    }

    const certificates = signingKeys.map((signingKey) =>
      new X509Certificate(signingKey.cert).toString("base64"),
    );

    // The entity ID is what the assertions carry as their Issuer, so an SP
    // that checks Issuer against this metadata accepts them. It is pinned per
    // client (addons.samlp.issuer); the endpoints are on the tenant's own
    // host. The shared host keeps serving them too.
    const entityId = getSamlIdpEntityId(ctx.env, client);
    const { url: base } = await getTenantBaseUrl(ctx, client.tenant.id, {
      fallback: "issuer",
    });
    const metadata = createSamlMetadata({
      entityId,
      certificates,
      assertionConsumerServiceUrl: `${base}samlp/${client_id}`,
      singleLogoutServiceUrl: `${base}samlp/${client_id}/logout`,
    });

    return new Response(metadata, {
      headers: {
        "Content-Type": "text/xml",
      },
    });
  },
});

/** The raw, still URL-encoded query string: redirect signatures cover it. */
function rawQueryOf(
  ctx: Context<{ Bindings: Bindings; Variables: Variables }>,
) {
  return new URL(ctx.req.url).search.slice(1);
}

async function handleAuthnRequest(
  ctx: Context<{ Bindings: Bindings; Variables: Variables }>,
  client_id: string,
  params: {
    binding: "redirect" | "post";
    SAMLRequest: string;
    RelayState?: string;
  },
) {
  const client = await getEnrichedClient(ctx.env, client_id);
  ctx.set("client_id", client.client_id);
  setTenantId(ctx, client.tenant.id);

  // Fire-and-forget; never alters the response.
  const logRejected = (description: string) =>
    logMessage(ctx, client.tenant.id, {
      type: LogTypes.FAILED_LOGIN,
      description: `SAML: ${description}`,
      details: { client_id, reason: description },
    });

  let xml: string;
  let authnRequest: SamlAuthnRequestInfo;
  try {
    // HTTP-Redirect messages are raw-deflated; HTTP-POST ones are not.
    xml =
      params.binding === "redirect"
        ? await inflateDecompress(params.SAMLRequest)
        : decodeSamlPostMessage(params.SAMLRequest);
    authnRequest = parseSamlAuthnRequest(xml);
  } catch {
    logRejected("SAMLRequest could not be parsed");
    throw new JSONHTTPException(400, {
      error: "invalid_request",
      error_description: "SAMLRequest could not be parsed",
    });
  }

  // A client with the SP's signingCert (or require_signed_requests) only
  // accepts requests signed with that certificate.
  try {
    await verifySamlRequestSignature(
      ctx,
      client,
      params.binding === "redirect"
        ? { binding: "redirect", rawQuery: rawQueryOf(ctx) }
        : { binding: "post", xml, rootElement: "AuthnRequest" },
    );
  } catch (err) {
    if (!(err instanceof SamlRequestSignatureError)) throw err;
    logRejected(err.message);
    throw new JSONHTTPException(400, {
      error: "invalid_request",
      error_description: err.message,
    });
  }

  // Validate the AssertionConsumerServiceURL against the client's registered
  // callbacks before storing it as `redirect_uri` on the login session — the
  // SAMLResponse will eventually be POST'd to this URL. Without this check
  // an attacker can submit a forged SAMLRequest pointing at their own ACS
  // URL and harvest the issued SAMLResponse (containing the user's identity
  // assertion) after the victim completes Universal Login.
  const acsUrl = authnRequest.assertionConsumerServiceUrl;
  if (!acsUrl) {
    logRejected("AssertionConsumerServiceURL missing on SAMLRequest");
    throw new JSONHTTPException(400, {
      error: "invalid_request",
      error_description:
        "AssertionConsumerServiceURL is required on the SAMLRequest",
    });
  }
  if (
    !isValidRedirectUrl(acsUrl, client.callbacks || [], {
      allowPathWildcards: true,
      allowSubDomainWildcards: true,
    })
  ) {
    logRejected(
      `AssertionConsumerServiceURL ${acsUrl} is not in the client's allowed callbacks`,
    );
    throw new JSONHTTPException(400, {
      error: "invalid_request",
      error_description:
        "AssertionConsumerServiceURL is not in the client's allowed callbacks",
    });
  }

  const issuer = authnRequest.issuer;

  // Create a new Login session
  const loginSession = await ctx.env.data.loginSessions.create(
    ctx.var.tenant_id,
    {
      csrf_token: nanoid(),
      authParams: {
        client_id: client_id,
        state: JSON.stringify({
          requestId: authnRequest.id,
          relayState: params.RelayState,
        }),
        response_mode: AuthorizationResponseMode.SAML_POST,
        redirect_uri: acsUrl,
        audience: issuer,
      },
      expires_at: new Date(
        Date.now() + UNIVERSAL_AUTH_SESSION_EXPIRES_IN_SECONDS * 1000,
      ).toISOString(),
      ip: ctx.get("ip"),
      useragent: ctx.get("useragent"),
      auth0Client: stringifyAuth0Client(ctx.get("auth0_client")),
    },
  );

  logMessage(ctx, client.tenant.id, {
    type: LogTypes.INFORMATION,
    description: "SAML authentication request received",
    login_session_id: loginSession.id,
    details: {
      client_id,
      issuer,
      acs_url: acsUrl,
      request_id: authnRequest.id,
      binding: params.binding,
      login_session_id: loginSession.id,
    },
  });

  const loginPath = await resolveLoginEntryPath(ctx.env.data, client);
  return ctx.redirect(`${loginPath}?state=${loginSession.id}`);
}

const authnRequestResponses = {
  302: { description: "Redirect to the login page" },
  400: { description: "Bad Request" },
};

const getByClient_id = defineRoute({
  route: createRoute({
    tags: ["saml"],
    method: "get",
    path: "/{client_id}",
    request: {
      query: z.object({
        SAMLRequest: z.string(),
        RelayState: z.string().optional(),
        SigAlg: z.string().optional(),
        Signature: z.string().optional(),
      }),
      params: z.object({
        client_id: z.string(),
      }),
    },
    responses: authnRequestResponses,
  }),
  handler: async (ctx) => {
    const { client_id } = ctx.req.valid("param");
    const { SAMLRequest, RelayState } = ctx.req.valid("query");
    return handleAuthnRequest(ctx, client_id, {
      binding: "redirect",
      SAMLRequest,
      RelayState,
    });
  },
});

// HTTP-POST binding, which the IdP metadata advertises next to HTTP-Redirect.
const postByClient_id = defineRoute({
  route: createRoute({
    tags: ["saml"],
    method: "post",
    path: "/{client_id}",
    request: {
      params: z.object({
        client_id: z.string(),
      }),
      body: {
        content: {
          "application/x-www-form-urlencoded": {
            schema: z.object({
              SAMLRequest: z.string(),
              RelayState: z.string().optional(),
            }),
          },
        },
      },
    },
    responses: authnRequestResponses,
  }),
  handler: async (ctx) => {
    const { client_id } = ctx.req.valid("param");
    const { SAMLRequest, RelayState } = ctx.req.valid("form");
    return handleAuthnRequest(ctx, client_id, {
      binding: "post",
      SAMLRequest,
      RelayState,
    });
  },
});

async function handleSamlLogout(
  ctx: Context<{ Bindings: Bindings; Variables: Variables }>,
  client_id: string,
  SAMLRequest: string,
  RelayState: string | undefined,
  binding: "redirect" | "post",
) {
  const client = await getEnrichedClient(ctx.env, client_id);
  ctx.set("client_id", client.client_id);
  setTenantId(ctx, client.tenant.id);
  const tenantId = client.tenant.id;

  let requestId: string | undefined;
  let sessionIndex: string | undefined;
  let nameId: string | undefined;
  let impersonation: ImpersonationContext | undefined;

  const respond = async (
    success: boolean,
    description: string,
    extra: Record<string, unknown> = {},
  ) => {
    logMessage(ctx, tenantId, {
      type: success ? LogTypes.SUCCESS_LOGOUT : LogTypes.FAILED_LOGOUT,
      description: `SAML: ${description}`,
      userId: ctx.var.user_id,
      ...(impersonation
        ? { impersonation, connection: ctx.var.connection }
        : {}),
      details: {
        client_id,
        request_id: requestId,
        session_index: sessionIndex,
        name_id: nameId,
        ...(success ? {} : { reason: description }),
        ...extra,
      },
    });

    const callback = (
      client.addons?.samlp as { logout?: { callback?: string } } | undefined
    )?.logout?.callback;

    const headers = new Headers();
    if (success) {
      clearAuthCookie(tenantId, ctx.var.host).forEach((c) =>
        headers.append("set-cookie", c),
      );
    }

    if (!callback) {
      headers.set("content-type", "text/html; charset=utf-8");
      headers.set("cache-control", "no-store");
      return new Response(
        success ? "You have been logged out." : "Logout failed.",
        { status: success ? 200 : 400, headers },
      );
    }

    const url = new URL(callback);
    url.searchParams.set(
      "SAMLResponse",
      await createSamlLogoutResponse({
        issuer: getSamlIdpEntityId(ctx.env, client),
        destination: callback,
        inResponseTo: requestId,
        success,
        statusMessage: description,
      }),
    );
    if (RelayState) url.searchParams.set("RelayState", RelayState);
    headers.set("location", url.toString());
    return new Response("Redirecting", { status: 302, headers });
  };

  if (!client.addons?.samlp) {
    return respond(false, `SAML addon is not enabled for client ${client_id}`);
  }

  try {
    const request = (await parseSamlLogoutRequestQuery(SAMLRequest))[
      "samlp:LogoutRequest"
    ];
    requestId = request["@_ID"];
    sessionIndex = request["samlp:SessionIndex"]?.["#text"];
    nameId = request["saml:NameID"]?.["#text"];
  } catch (err) {
    return respond(
      false,
      `Invalid LogoutRequest: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  // Unauthenticated logout would let any page end the user's session.
  try {
    await verifySamlRequestSignature(
      ctx,
      client,
      binding === "redirect"
        ? { binding: "redirect", rawQuery: rawQueryOf(ctx) }
        : {
            binding: "post",
            xml: decodeSamlPostMessage(SAMLRequest),
            rootElement: "LogoutRequest",
          },
    );
  } catch (err) {
    if (!(err instanceof SamlRequestSignatureError)) throw err;
    return respond(false, err.message.replace(/^SAMLRequest/, "LogoutRequest"));
  }

  // The assertion's SessionIndex is the authhero session id; fall back to the
  // browser's session cookie when the SP did not send one.
  const cookie = ctx.req.header("cookie");
  const sessionId =
    sessionIndex || (cookie ? getAuthCookie(tenantId, cookie) : undefined);
  if (!sessionId) {
    return respond(false, "No session found for LogoutRequest");
  }

  const session = await ctx.env.data.sessions.get(tenantId, sessionId);
  if (!session) {
    return respond(false, "Session not found", { session_id: sessionId });
  }

  const user = await ctx.env.data.users.get(tenantId, session.user_id);
  if (user) {
    ctx.set("user_id", user.user_id);
    ctx.set("connection", user.connection);
  }
  impersonation = await sessionImpersonationContext(
    ctx,
    tenantId,
    session,
    client.client_id,
  );

  await ctx.env.data.sessions.update(tenantId, sessionId, {
    revoked_at: new Date().toISOString(),
  });
  sendBackchannelLogout(ctx, tenantId, session);

  return respond(true, "User successfully logged out", {
    session_id: sessionId,
    login_session_id: session.login_session_id,
  });
}

const logoutResponses = {
  200: { description: "Logged out" },
  302: { description: "Redirect to the SP with a LogoutResponse" },
  400: { description: "Bad Request" },
};

const getLogout = defineRoute({
  route: createRoute({
    tags: ["saml"],
    method: "get",
    path: "/{client_id}/logout",
    request: {
      query: z.object({
        SAMLRequest: z.string(),
        RelayState: z.string().optional(),
        SigAlg: z.string().optional(),
        Signature: z.string().optional(),
      }),
      params: z.object({ client_id: z.string() }),
    },
    responses: logoutResponses,
  }),
  handler: async (ctx) => {
    const { client_id } = ctx.req.valid("param");
    const { SAMLRequest, RelayState } = ctx.req.valid("query");
    return handleSamlLogout(
      ctx,
      client_id,
      SAMLRequest,
      RelayState,
      "redirect",
    );
  },
});

const postLogout = defineRoute({
  route: createRoute({
    tags: ["saml"],
    method: "post",
    path: "/{client_id}/logout",
    request: {
      params: z.object({ client_id: z.string() }),
      body: {
        content: {
          "application/x-www-form-urlencoded": {
            schema: z.object({
              SAMLRequest: z.string(),
              RelayState: z.string().optional(),
            }),
          },
        },
      },
    },
    responses: logoutResponses,
  }),
  handler: async (ctx) => {
    const { client_id } = ctx.req.valid("param");
    const { SAMLRequest, RelayState } = ctx.req.valid("form");
    return handleSamlLogout(ctx, client_id, SAMLRequest, RelayState, "post");
  },
});

export const samlpRoutes = new OpenAPIHono<{
  Bindings: Bindings;
  Variables: Variables;
}>().openapiRoutes([
  // Before /{client_id}, which would otherwise match /metadata.
  getSpMetadata,
  getMetadataByClient_id,
  getByClient_id,
  postByClient_id,
  getLogout,
  postLogout,
] as const);
