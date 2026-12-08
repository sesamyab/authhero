import { describe, expect, it, vi, beforeEach } from "vitest";
import { OpenAPIHono } from "@hono/zod-openapi";
import { HTTPException } from "hono/http-exception";
import { createAuthMiddleware } from "../../src/middlewares/authentication";
import { createToken, getCertificate } from "../helpers/token";
import { MANAGEMENT_API_AUDIENCE } from "../../src/middlewares/authentication";
import { Bindings, Variables } from "../../src/types";

describe("createAuthMiddleware", () => {
  let app: OpenAPIHono<{ Bindings: Bindings; Variables: Variables }>;
  let mockCtx: any;
  let mockNext: any;
  let authMiddleware: any;
  let mockEnv: Bindings;

  beforeEach(async () => {
    vi.clearAllMocks();

    app = new OpenAPIHono<{ Bindings: Bindings; Variables: Variables }>();
    authMiddleware = createAuthMiddleware(app);

    mockNext = vi.fn().mockResolvedValue("next-response");

    // Seed the verification path with the same control-plane signing key the
    // test tokens are minted from. With no tenant_id on ctx.var, validateJwt
    // takes the control-plane branch (`-_exists_:tenant_id`); the mock returns
    // the same record regardless of the query, which is fine for these tests.
    const signingKey = await getCertificate();
    mockEnv = {
      ISSUER: "http://localhost:3000/",
      data: {
        keys: {
          list: async () => ({
            signingKeys: [signingKey],
            length: 1,
            start: 0,
            limit: 100,
          }),
        },
      },
    } as any;

    mockCtx = {
      req: {
        method: "GET",
        matchedRoutes: [
          {
            method: "GET",
            path: "/api/users",
          },
        ],
        header: vi.fn(),
      },
      env: mockEnv,
      set: vi.fn(),
      var: {},
    };
  });

  describe("when route has no security requirements", () => {
    beforeEach(() => {
      // Register a route without security requirements
      app.openapi(
        {
          method: "get",
          path: "/api/users",
          responses: {
            200: {
              description: "Success",
            },
          },
        },
        async (c) => c.json({ message: "success" }),
      );
    });

    it("should allow access without authentication", async () => {
      mockCtx.req.header.mockReturnValue(undefined);

      const result = await authMiddleware(mockCtx, mockNext);

      expect(mockNext).toHaveBeenCalled();
      expect(result).toBe("next-response");
    });
  });

  describe("when route requires Bearer authentication", () => {
    beforeEach(() => {
      // Register a route with Bearer security requirement
      app.openapi(
        {
          method: "get",
          path: "/api/users",
          security: [{ Bearer: ["read:users"] }],
          responses: {
            200: {
              description: "Success",
            },
          },
        },
        async (c) => c.json({ message: "success" }),
      );
    });

    it("should reject request without authorization header", async () => {
      mockCtx.req.header.mockReturnValue(undefined);

      await expect(authMiddleware(mockCtx, mockNext)).rejects.toThrow(
        HTTPException,
      );
      await expect(authMiddleware(mockCtx, mockNext)).rejects.toThrow(
        "Missing authentication",
      );
      expect(mockNext).not.toHaveBeenCalled();
    });

    it("should reject request with invalid authorization header format", async () => {
      mockCtx.req.header.mockReturnValue("InvalidFormat");

      await expect(authMiddleware(mockCtx, mockNext)).rejects.toThrow(
        HTTPException,
      );
      await expect(authMiddleware(mockCtx, mockNext)).rejects.toThrow(
        "Missing authentication",
      );
      expect(mockNext).not.toHaveBeenCalled();
    });

    it("should reject request with non-bearer token", async () => {
      mockCtx.req.header.mockReturnValue("Basic dGVzdDp0ZXN0");

      await expect(authMiddleware(mockCtx, mockNext)).rejects.toThrow(
        HTTPException,
      );
      await expect(authMiddleware(mockCtx, mockNext)).rejects.toThrow(
        "Missing authentication",
      );
      expect(mockNext).not.toHaveBeenCalled();
    });

    it("should reject request when user lacks required permissions", async () => {
      const token = await createToken({
        user_id: "user123",
        permissions: ["read:posts"], // Different permission than required
        scope: "openid email",
      });

      mockCtx.req.header.mockReturnValue(`Bearer ${token}`);

      await expect(authMiddleware(mockCtx, mockNext)).rejects.toThrow(
        HTTPException,
      );
      await expect(authMiddleware(mockCtx, mockNext)).rejects.toThrow(
        "Insufficient scope, expected any of: read:users",
      );
      expect(mockNext).not.toHaveBeenCalled();
    });

    it("should reject request when user lacks required scopes", async () => {
      const token = await createToken({
        user_id: "user123",
        permissions: [],
        scope: "openid email", // Missing read:users scope
      });

      mockCtx.req.header.mockReturnValue(`Bearer ${token}`);

      await expect(authMiddleware(mockCtx, mockNext)).rejects.toThrow(
        HTTPException,
      );
      await expect(authMiddleware(mockCtx, mockNext)).rejects.toThrow(
        "Insufficient scope, expected any of: read:users",
      );
      expect(mockNext).not.toHaveBeenCalled();
    });

    it("should allow request when user has required permissions", async () => {
      const token = await createToken({
        user_id: "user123",
        permissions: ["read:users"], // Matching required permission
        scope: "openid email",
      });

      mockCtx.req.header.mockReturnValue(`Bearer ${token}`);

      const result = await authMiddleware(mockCtx, mockNext);

      expect(mockNext).toHaveBeenCalled();
      expect(mockCtx.set).toHaveBeenCalledWith("user_id", "user123");
      expect(mockCtx.set).toHaveBeenCalledWith(
        "user",
        expect.objectContaining({
          sub: "user123",
          permissions: ["read:users"],
        }),
      );
      expect(result).toBe("next-response");
    });

    it("should allow request when user has required scopes", async () => {
      const token = await createToken({
        user_id: "user123",
        permissions: [],
        scope: "openid email read:users", // Including required scope
      });

      mockCtx.req.header.mockReturnValue(`Bearer ${token}`);

      const result = await authMiddleware(mockCtx, mockNext);

      expect(mockNext).toHaveBeenCalled();
      expect(mockCtx.set).toHaveBeenCalledWith("user_id", "user123");
      expect(mockCtx.set).toHaveBeenCalledWith(
        "user",
        expect.objectContaining({
          sub: "user123",
          scope: "openid email read:users",
        }),
      );
      expect(result).toBe("next-response");
    });

    it("should allow request when token uses reversed scope form", async () => {
      const token = await createToken({
        user_id: "user123",
        permissions: ["users:read"],
        scope: "openid email",
      });

      mockCtx.req.header.mockReturnValue(`Bearer ${token}`);

      const result = await authMiddleware(mockCtx, mockNext);

      expect(mockNext).toHaveBeenCalled();
      expect(result).toBe("next-response");
    });

    it("should allow request when token scope claim uses reversed form", async () => {
      const token = await createToken({
        user_id: "user123",
        permissions: [],
        scope: "openid email users:read",
      });

      mockCtx.req.header.mockReturnValue(`Bearer ${token}`);

      const result = await authMiddleware(mockCtx, mockNext);

      expect(mockNext).toHaveBeenCalled();
      expect(result).toBe("next-response");
    });

    it("should allow request when user has additional permissions", async () => {
      const token = await createToken({
        user_id: "user123",
        permissions: ["read:users", "write:users", "admin"], // More than required
        scope: "openid email",
      });

      mockCtx.req.header.mockReturnValue(`Bearer ${token}`);

      const result = await authMiddleware(mockCtx, mockNext);

      expect(mockNext).toHaveBeenCalled();
      expect(mockCtx.set).toHaveBeenCalledWith("user_id", "user123");
      expect(result).toBe("next-response");
    });
  });

  describe("when route requires multiple permissions", () => {
    beforeEach(() => {
      // Register a route with multiple required permissions
      app.openapi(
        {
          method: "post",
          path: "/api/users",
          security: [{ Bearer: ["read:users", "write:users"] }],
          responses: {
            200: {
              description: "Success",
            },
          },
        },
        async (c) => c.json({ message: "success" }),
      );

      mockCtx.req.method = "POST";
      mockCtx.req.matchedRoutes = [
        {
          method: "POST",
          path: "/api/users",
        },
      ];
    });

    it("should allow when user has any one of the required permissions", async () => {
      // Note: The current implementation uses `some()` which means ANY of the permissions is sufficient
      const token = await createToken({
        user_id: "user123",
        permissions: ["write:users"], // Has one of the required permissions
        scope: "openid email",
      });

      mockCtx.req.header.mockReturnValue(`Bearer ${token}`);

      const result = await authMiddleware(mockCtx, mockNext);

      expect(mockNext).toHaveBeenCalled();
      expect(result).toBe("next-response");
    });
  });

  describe("HEAD requests", () => {
    beforeEach(() => {
      app.openapi(
        {
          method: "get",
          path: "/api/users",
          security: [{ Bearer: ["read:users"] }],
          responses: {
            200: {
              description: "Success",
            },
          },
        },
        async (c) => c.json({ message: "success" }),
      );
      // Hono matches a HEAD request against the GET routes.
      mockCtx.req.method = "HEAD";
    });

    it("should apply the GET route's security requirements", async () => {
      mockCtx.req.header.mockReturnValue(undefined);

      await expect(authMiddleware(mockCtx, mockNext)).rejects.toThrow(
        "Missing authentication",
      );
      expect(mockNext).not.toHaveBeenCalled();
    });

    it("should allow access with a valid token and the required permission", async () => {
      const token = await createToken({ permissions: ["read:users"] });
      mockCtx.req.header.mockReturnValue(`Bearer ${token}`);

      const result = await authMiddleware(mockCtx, mockNext);

      expect(mockNext).toHaveBeenCalled();
      expect(result).toBe("next-response");
    });

    it("should reject a token without the required permission", async () => {
      const token = await createToken({ permissions: ["read:clients"] });
      mockCtx.req.header.mockReturnValue(`Bearer ${token}`);

      await expect(authMiddleware(mockCtx, mockNext)).rejects.toThrow(
        HTTPException,
      );
      expect(mockNext).not.toHaveBeenCalled();
    });
  });

  describe("when no matched route is found", () => {
    beforeEach(() => {
      mockCtx.req.matchedRoutes = [];
    });

    it("should allow access without authentication", async () => {
      const result = await authMiddleware(mockCtx, mockNext);

      expect(mockNext).toHaveBeenCalled();
      expect(result).toBe("next-response");
    });
  });

  describe("when route is not in OpenAPI registry", () => {
    beforeEach(() => {
      // Don't register any routes, so the middleware can't find the definition
      mockCtx.req.matchedRoutes = [
        {
          method: "GET",
          path: "/api/unknown",
        },
      ];
    });

    it("should allow access without authentication", async () => {
      const result = await authMiddleware(mockCtx, mockNext);

      expect(mockNext).toHaveBeenCalled();
      expect(result).toBe("next-response");
    });
  });

  describe("JWKS lookup failures", () => {
    beforeEach(() => {
      app.openapi(
        {
          method: "get",
          path: "/api/users",
          security: [{ Bearer: ["read:users"] }],
          responses: {
            200: {
              description: "Success",
            },
          },
        },
        async (c) => c.json({ message: "success" }),
      );
    });

    it("should reject when no signing keys are available", async () => {
      mockCtx.env = {
        ...mockEnv,
        data: {
          keys: {
            list: async () => ({
              signingKeys: [],
              length: 0,
              start: 0,
              limit: 100,
            }),
          },
        },
      };

      const token = await createToken({
        user_id: "user123",
        permissions: ["read:users"],
      });

      mockCtx.req.header.mockReturnValue(`Bearer ${token}`);

      await expect(authMiddleware(mockCtx, mockNext)).rejects.toThrow(
        HTTPException,
      );
      expect(mockNext).not.toHaveBeenCalled();
    });

    it("should reject when the keys adapter throws", async () => {
      mockCtx.env = {
        ...mockEnv,
        data: {
          keys: {
            list: async () => {
              throw new Error("Database unavailable");
            },
          },
        },
      };

      const token = await createToken({
        user_id: "user123",
        permissions: ["read:users"],
      });

      mockCtx.req.header.mockReturnValue(`Bearer ${token}`);

      await expect(authMiddleware(mockCtx, mockNext)).rejects.toThrow(
        HTTPException,
      );
      expect(mockNext).not.toHaveBeenCalled();
    });
  });

  // The management-audience check is opt-in via
  // `requireManagementAudience: true`. The default must remain off so that
  // auth-api routes like /userinfo accept normal user access tokens. These
  // tests pin both directions of the option.
  describe("requireManagementAudience option", () => {
    beforeEach(() => {
      app.openapi(
        {
          method: "get",
          path: "/api/users",
          security: [{ Bearer: ["read:users"] }],
          responses: {
            200: {
              description: "Success",
            },
          },
        },
        async (c) => c.json({ message: "success" }),
      );
    });

    it("accepts a non-management audience by default", async () => {
      const token = await createToken({
        user_id: "user123",
        permissions: ["read:users"],
        aud: "https://example.com/api",
      });

      mockCtx.req.header.mockReturnValue(`Bearer ${token}`);

      const result = await authMiddleware(mockCtx, mockNext);

      expect(mockNext).toHaveBeenCalled();
      expect(result).toBe("next-response");
    });

    it("rejects a non-management audience when requireManagementAudience is true", async () => {
      const strictMiddleware = createAuthMiddleware(app, {
        requireManagementAudience: true,
      });

      const token = await createToken({
        user_id: "user123",
        permissions: ["read:users"],
        aud: "https://example.com/api",
      });

      mockCtx.req.header.mockReturnValue(`Bearer ${token}`);

      await expect(strictMiddleware(mockCtx, mockNext)).rejects.toThrow(
        "Invalid audience",
      );
      expect(mockNext).not.toHaveBeenCalled();
    });

    it("accepts the management audience when requireManagementAudience is true", async () => {
      const strictMiddleware = createAuthMiddleware(app, {
        requireManagementAudience: true,
      });

      const token = await createToken({
        user_id: "user123",
        permissions: ["read:users"],
        aud: MANAGEMENT_API_AUDIENCE,
      });

      mockCtx.req.header.mockReturnValue(`Bearer ${token}`);

      const result = await strictMiddleware(mockCtx, mockNext);

      expect(mockNext).toHaveBeenCalled();
      expect(result).toBe("next-response");
    });

    it("accepts an additional management audience returned by the resolver", async () => {
      const middleware = createAuthMiddleware(app, {
        requireManagementAudience: true,
        additionalManagementAudiences: () => ["https://example.com/api"],
      });

      const token = await createToken({
        user_id: "user123",
        permissions: ["read:users"],
        aud: "https://example.com/api",
      });

      mockCtx.req.header.mockReturnValue(`Bearer ${token}`);

      const result = await middleware(mockCtx, mockNext);

      expect(mockNext).toHaveBeenCalled();
      expect(result).toBe("next-response");
    });

    it("still rejects audiences not returned by the resolver", async () => {
      const middleware = createAuthMiddleware(app, {
        requireManagementAudience: true,
        additionalManagementAudiences: () => ["https://example.com/api"],
      });

      const token = await createToken({
        user_id: "user123",
        permissions: ["read:users"],
        aud: "https://other.example.com/api",
      });

      mockCtx.req.header.mockReturnValue(`Bearer ${token}`);

      await expect(middleware(mockCtx, mockNext)).rejects.toThrow(
        "Invalid audience",
      );
      expect(mockNext).not.toHaveBeenCalled();
    });

    it("still accepts the default management audience when a resolver is set", async () => {
      const middleware = createAuthMiddleware(app, {
        requireManagementAudience: true,
        additionalManagementAudiences: () => ["https://example.com/api"],
      });

      const token = await createToken({
        user_id: "user123",
        permissions: ["read:users"],
        aud: MANAGEMENT_API_AUDIENCE,
      });

      mockCtx.req.header.mockReturnValue(`Bearer ${token}`);

      const result = await middleware(mockCtx, mockNext);

      expect(mockNext).toHaveBeenCalled();
      expect(result).toBe("next-response");
    });

    it("passes the token's tenant_id to the resolver for per-tenant audiences", async () => {
      const resolver = vi.fn(({ tenant_id }: { tenant_id?: string }) => [
        "https://token.example.com/v2/api/",
        `https://${tenant_id}.token.example.com/v2/api/`,
      ]);
      const middleware = createAuthMiddleware(app, {
        requireManagementAudience: true,
        additionalManagementAudiences: resolver,
      });

      const token = await createToken({
        user_id: "user123",
        permissions: ["read:users"],
        aud: "https://tenant-a.token.example.com/v2/api/",
        tenant_id: "tenant-a",
      });

      mockCtx.req.header.mockReturnValue(`Bearer ${token}`);

      const result = await middleware(mockCtx, mockNext);

      expect(resolver).toHaveBeenCalledWith({ tenant_id: "tenant-a" });
      expect(mockNext).toHaveBeenCalled();
      expect(result).toBe("next-response");
    });

    it("supports an async resolver", async () => {
      const middleware = createAuthMiddleware(app, {
        requireManagementAudience: true,
        additionalManagementAudiences: async () => ["https://example.com/api"],
      });

      const token = await createToken({
        user_id: "user123",
        permissions: ["read:users"],
        aud: "https://example.com/api",
      });

      mockCtx.req.header.mockReturnValue(`Bearer ${token}`);

      const result = await middleware(mockCtx, mockNext);

      expect(mockNext).toHaveBeenCalled();
      expect(result).toBe("next-response");
    });

    it("accepts a non-management audience when relaxManagementAudience is true and warns", async () => {
      const relaxedMiddleware = createAuthMiddleware(app, {
        requireManagementAudience: true,
        relaxManagementAudience: true,
      });

      const token = await createToken({
        user_id: "user123",
        permissions: ["read:users"],
        aud: "https://example.com/api",
      });

      mockCtx.req.header.mockReturnValue(`Bearer ${token}`);

      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      try {
        const result = await relaxedMiddleware(mockCtx, mockNext);

        expect(mockNext).toHaveBeenCalled();
        expect(result).toBe("next-response");
        expect(warnSpy).toHaveBeenCalledTimes(1);
        expect(warnSpy.mock.calls[0][0]).toContain(
          "relaxManagementAudience=true",
        );
      } finally {
        warnSpy.mockRestore();
      }
    });

    it("rejects a token whose issuer does not match by default", async () => {
      // The deployment's issuer differs from the token's `iss`
      // ("http://localhost:3000/"), and no additionalIssuers resolver is
      // configured, so the strict single-issuer check must reject it.
      mockCtx.env.ISSUER = "https://tenant.token.example.com/";
      const middleware = createAuthMiddleware(app);

      const token = await createToken({
        user_id: "user123",
        permissions: ["read:users"],
      });

      mockCtx.req.header.mockReturnValue(`Bearer ${token}`);

      await expect(middleware(mockCtx, mockNext)).rejects.toThrow(
        "Invalid issuer",
      );
      expect(mockNext).not.toHaveBeenCalled();
    });

    it("accepts a token whose issuer is in the additionalIssuers list", async () => {
      mockCtx.env.ISSUER = "https://tenant.token.example.com/";
      const middleware = createAuthMiddleware(app, {
        additionalIssuers: () => ["http://localhost:3000/"],
      });

      const token = await createToken({
        user_id: "user123",
        permissions: ["read:users"],
      });

      mockCtx.req.header.mockReturnValue(`Bearer ${token}`);

      const result = await middleware(mockCtx, mockNext);

      expect(mockNext).toHaveBeenCalled();
      expect(result).toBe("next-response");
    });

    it("passes the token's tenant_id to the additionalIssuers resolver", async () => {
      mockCtx.env.ISSUER = "https://tenant.token.example.com/";
      const resolver = vi.fn(() => ["http://localhost:3000/"]);
      const middleware = createAuthMiddleware(app, {
        additionalIssuers: resolver,
      });

      const token = await createToken({
        user_id: "user123",
        permissions: ["read:users"],
        tenant_id: "tenant-a",
      });

      mockCtx.req.header.mockReturnValue(`Bearer ${token}`);

      const result = await middleware(mockCtx, mockNext);

      expect(resolver).toHaveBeenCalledWith({ tenant_id: "tenant-a" });
      expect(mockNext).toHaveBeenCalled();
      expect(result).toBe("next-response");
    });

    it("still rejects when the additionalIssuers resolver returns an empty list", async () => {
      mockCtx.env.ISSUER = "https://tenant.token.example.com/";
      const middleware = createAuthMiddleware(app, {
        additionalIssuers: () => [],
      });

      const token = await createToken({
        user_id: "user123",
        permissions: ["read:users"],
        tenant_id: "tenant-a",
      });

      mockCtx.req.header.mockReturnValue(`Bearer ${token}`);

      await expect(middleware(mockCtx, mockNext)).rejects.toThrow(
        "Invalid issuer",
      );
      expect(mockNext).not.toHaveBeenCalled();
    });

    it("supports an async additionalIssuers resolver", async () => {
      mockCtx.env.ISSUER = "https://tenant.token.example.com/";
      const middleware = createAuthMiddleware(app, {
        additionalIssuers: async () => ["http://localhost:3000/"],
      });

      const token = await createToken({
        user_id: "user123",
        permissions: ["read:users"],
      });

      mockCtx.req.header.mockReturnValue(`Bearer ${token}`);

      const result = await middleware(mockCtx, mockNext);

      expect(mockNext).toHaveBeenCalled();
      expect(result).toBe("next-response");
    });
  });

  // Cross-tenant access via `tenant-id` header: the management API resolves
  // tenant from the header (tenantMiddleware runs first). Without this guard
  // any admin token from any tenant could be used to manage any other tenant
  // by setting `tenant-id`. The auth middleware enforces that mismatched
  // request/token tenant_ids are only allowed when the token comes from the
  // configured control-plane tenant.
  describe("cross-tenant management guard", () => {
    beforeEach(() => {
      app.openapi(
        {
          method: "get",
          path: "/users",
          security: [{ Bearer: ["read:users"] }],
          responses: { 200: { description: "Success" } },
        },
        async (c) => c.json({ message: "success" }),
      );
      mockCtx.req.matchedRoutes = [{ method: "GET", path: "/api/v2/users" }];
    });

    it("rejects when the token's tenant_id does not match the request tenant_id (no control plane configured)", async () => {
      const strictMiddleware = createAuthMiddleware(app, {
        requireManagementAudience: true,
      });

      const token = await createToken({
        user_id: "user123",
        permissions: ["read:users"],
        aud: MANAGEMENT_API_AUDIENCE,
        tenant_id: "tenantA",
      });

      mockCtx.req.header.mockReturnValue(`Bearer ${token}`);
      // Simulate tenantMiddleware having already set tenant_id from the
      // request header.
      mockCtx.var.tenant_id = "tenantB";

      await expect(strictMiddleware(mockCtx, mockNext)).rejects.toThrow(
        /Cross-tenant management/i,
      );
      expect(mockNext).not.toHaveBeenCalled();
    });

    it("allows the same tenant in token and request", async () => {
      const strictMiddleware = createAuthMiddleware(app, {
        requireManagementAudience: true,
      });

      const token = await createToken({
        user_id: "user123",
        permissions: ["read:users"],
        aud: MANAGEMENT_API_AUDIENCE,
        tenant_id: "tenantA",
      });

      mockCtx.req.header.mockReturnValue(`Bearer ${token}`);
      mockCtx.var.tenant_id = "tenantA";

      const result = await strictMiddleware(mockCtx, mockNext);

      expect(mockNext).toHaveBeenCalled();
      expect(result).toBe("next-response");
    });

    it("allows cross-tenant when the token is from the configured control plane", async () => {
      const strictMiddleware = createAuthMiddleware(app, {
        requireManagementAudience: true,
      });

      const token = await createToken({
        user_id: "user123",
        permissions: ["read:users"],
        aud: MANAGEMENT_API_AUDIENCE,
        tenant_id: "controlPlane",
      });

      // Wire the control-plane tenant id into the mock env.
      mockCtx.env = {
        ...mockEnv,
        data: {
          ...mockEnv.data,
          multiTenancyConfig: { controlPlaneTenantId: "controlPlane" },
        },
      };
      mockCtx.req.header.mockReturnValue(`Bearer ${token}`);
      mockCtx.var.tenant_id = "tenantB";
      mockCtx.var.data = {
        tenants: { get: vi.fn().mockResolvedValue({ id: "tenantB" }) },
      };

      const result = await strictMiddleware(mockCtx, mockNext);

      expect(mockNext).toHaveBeenCalled();
      expect(result).toBe("next-response");
    });

    it("surfaces a failing tenant lookup as a 500, not invalid_token", async () => {
      const strictMiddleware = createAuthMiddleware(app, {
        requireManagementAudience: true,
      });

      const token = await createToken({
        user_id: "user123",
        permissions: ["read:users"],
        aud: MANAGEMENT_API_AUDIENCE,
        tenant_id: "controlPlane",
      });

      mockCtx.env = {
        ...mockEnv,
        data: {
          ...mockEnv.data,
          multiTenancyConfig: { controlPlaneTenantId: "controlPlane" },
        },
      };
      mockCtx.req.header.mockReturnValue(`Bearer ${token}`);
      mockCtx.var.tenant_id = "tenantB";
      mockCtx.var.data = {
        tenants: { get: vi.fn().mockRejectedValue(new Error("db down")) },
      };

      const error = await strictMiddleware(mockCtx, mockNext).catch(
        (e: unknown) => e,
      );
      expect(error).toBeInstanceOf(HTTPException);
      if (!(error instanceof HTTPException)) return;
      expect(error.status).toBe(500);
      expect(mockNext).not.toHaveBeenCalled();
    });

    it("returns inexistent_tenant when a control-plane token targets a tenant that doesn't exist", async () => {
      const strictMiddleware = createAuthMiddleware(app, {
        requireManagementAudience: true,
      });

      const token = await createToken({
        user_id: "user123",
        permissions: ["read:users"],
        aud: MANAGEMENT_API_AUDIENCE,
        tenant_id: "controlPlane",
      });

      mockCtx.env = {
        ...mockEnv,
        data: {
          ...mockEnv.data,
          multiTenancyConfig: { controlPlaneTenantId: "controlPlane" },
        },
      };
      mockCtx.req.header.mockReturnValue(`Bearer ${token}`);
      mockCtx.var.tenant_id = "typo-tenant";
      mockCtx.var.data = {
        tenants: { get: vi.fn().mockResolvedValue(null) },
      };

      const error = await strictMiddleware(mockCtx, mockNext).catch(
        (e: unknown) => e,
      );
      expect(error).toBeInstanceOf(HTTPException);
      if (!(error instanceof HTTPException)) return;
      expect(error.status).toBe(404);
      expect(await error.getResponse().json()).toEqual({
        statusCode: 404,
        error: "Not Found",
        message: "The tenant does not exist.",
        errorCode: "inexistent_tenant",
      });
      expect(mockNext).not.toHaveBeenCalled();
    });

    it("rejects when token tenant differs from request tenant and is not the control plane", async () => {
      const strictMiddleware = createAuthMiddleware(app, {
        requireManagementAudience: true,
      });

      const token = await createToken({
        user_id: "user123",
        permissions: ["read:users"],
        aud: MANAGEMENT_API_AUDIENCE,
        tenant_id: "tenantA",
      });

      mockCtx.env = {
        ...mockEnv,
        data: {
          ...mockEnv.data,
          multiTenancyConfig: { controlPlaneTenantId: "controlPlane" },
        },
      };
      mockCtx.req.header.mockReturnValue(`Bearer ${token}`);
      mockCtx.var.tenant_id = "tenantB";

      await expect(strictMiddleware(mockCtx, mockNext)).rejects.toThrow(
        /Cross-tenant management/i,
      );
      expect(mockNext).not.toHaveBeenCalled();
    });

    it("does not enforce the cross-tenant rule when the token has no tenant_id claim", async () => {
      const strictMiddleware = createAuthMiddleware(app, {
        requireManagementAudience: true,
      });

      const token = await createToken({
        user_id: "user123",
        permissions: ["read:users"],
        aud: MANAGEMENT_API_AUDIENCE,
        // no tenantId — token is not tenant-scoped (e.g. legacy)
      });

      mockCtx.req.header.mockReturnValue(`Bearer ${token}`);
      mockCtx.var.tenant_id = "tenantB";

      const result = await strictMiddleware(mockCtx, mockNext);
      expect(mockNext).toHaveBeenCalled();
      expect(result).toBe("next-response");
    });
  });

  // The previous `AUDIENCE_EXEMPT_PREFIXES` carve-out for `/api/v2/users*`
  // and `/api/v2/users-by-email*` was a temporary migration aid for external
  // callers issuing tokens with the legacy audience. It has been removed —
  // all management-API routes now require `urn:authhero:management` in `aud`.
  // Note: middleware strips /api/v2 before looking up the route in the
  // OpenAPI registry, so we register routes here with their relative paths
  // (e.g. /users) while matchedRoutes carries the full /api/v2/... path.
  // An organization-scoped control-plane token carries the permissions of its
  // organization's roles. On the control plane an organization is a tenant, so
  // the token may act on that tenant only, not on the control plane or on
  // another tenant by naming it in `tenant-id`.
  describe("organization binding of control-plane tokens", () => {
    const route = (
      method: "get" | "patch" | "post" | "delete",
      path: string,
    ) => {
      app.openapi(
        {
          method,
          path,
          security: [{ Bearer: ["read:users"] }],
          responses: { 200: { description: "Success" } },
        },
        async (c) => c.json({ message: "success" }),
      );
      mockCtx.req.method = method.toUpperCase();
      mockCtx.req.matchedRoutes = [
        { method: method.toUpperCase(), path: `/api/v2${path}` },
      ];
    };

    const call = async (
      requestTenant: string,
      claims: { org_name?: string; org_id?: string },
      organizations: Record<string, string> = {},
    ) => {
      const middleware = createAuthMiddleware(app, {
        requireManagementAudience: true,
      });
      const token = await createToken({
        user_id: "owner",
        permissions: ["read:users"],
        aud: MANAGEMENT_API_AUDIENCE,
        tenant_id: "controlPlane",
        ...claims,
      });
      mockCtx.env = {
        ...mockEnv,
        data: {
          ...mockEnv.data,
          multiTenancyConfig: { controlPlaneTenantId: "controlPlane" },
          organizations: {
            get: vi.fn(async (_tenant: string, id: string) =>
              organizations[id] ? { id, name: organizations[id] } : null,
            ),
          },
        },
      };
      mockCtx.req.header.mockReturnValue(`Bearer ${token}`);
      mockCtx.var.tenant_id = requestTenant;
      mockCtx.var.data = {
        tenants: { get: vi.fn().mockResolvedValue({ id: requestTenant }) },
      };
      return middleware(mockCtx, mockNext).then(
        () => "allowed",
        (error: unknown) =>
          error instanceof HTTPException ? `${error.status}` : "error",
      );
    };

    it("lets an organization token act on the tenant its organization names", async () => {
      route("get", "/users");
      expect(await call("acme", { org_name: "acme" })).toBe("allowed");
      // The name is compared without regard to case, like the tenant id match
      // elsewhere.
      expect(await call("acme", { org_name: "ACME" })).toBe("allowed");
      // With only the organization id, the name comes from the organization.
      expect(
        await call("acme", { org_id: "org_acme" }, { org_acme: "acme" }),
      ).toBe("allowed");
    });

    it("refuses an organization token on another tenant", async () => {
      route("get", "/users");
      expect(await call("globex", { org_name: "acme" })).toBe("403");
      expect(
        await call("globex", { org_id: "org_acme" }, { org_acme: "acme" }),
      ).toBe("403");
    });

    it("refuses an organization token on the control plane itself", async () => {
      route("get", "/users");
      expect(await call("controlPlane", { org_name: "acme" })).toBe("403");
      expect(
        await call(
          "controlPlane",
          { org_id: "org_acme" },
          { org_acme: "acme" },
        ),
      ).toBe("403");
      expect(mockNext).not.toHaveBeenCalled();
    });

    it("refuses an organization id that names no organization", async () => {
      route("get", "/users");
      expect(await call("acme", { org_id: "org_missing" })).toBe("403");
    });

    it("refuses an unresolvable organization id on the tenants router too", async () => {
      route("get", "/tenants");
      expect(await call("controlPlane", { org_id: "org_missing" })).toBe("403");
    });

    it("surfaces a failing organization lookup as a 500", async () => {
      route("get", "/users");
      const middleware = createAuthMiddleware(app, {
        requireManagementAudience: true,
      });
      const token = await createToken({
        user_id: "owner",
        permissions: ["read:users"],
        aud: MANAGEMENT_API_AUDIENCE,
        tenant_id: "controlPlane",
        org_id: "org_acme",
      });
      mockCtx.env = {
        ...mockEnv,
        data: {
          ...mockEnv.data,
          multiTenancyConfig: { controlPlaneTenantId: "controlPlane" },
          organizations: {
            get: vi.fn().mockRejectedValue(new Error("db down")),
          },
        },
      };
      mockCtx.req.header.mockReturnValue(`Bearer ${token}`);
      mockCtx.var.tenant_id = "acme";
      mockCtx.var.data = {
        tenants: { get: vi.fn().mockResolvedValue({ id: "acme" }) },
      };
      const error = await middleware(mockCtx, mockNext).catch(
        (e: unknown) => e,
      );
      expect(error).toBeInstanceOf(HTTPException);
      expect((error as HTTPException).status).toBe(500);
    });

    it("lets an organization token reach the tenants router in the control plane's context", async () => {
      for (const [method, path] of [
        ["get", "/tenants"],
        ["post", "/tenants"],
        ["get", "/tenants/{id}"],
      ] as const) {
        app = new OpenAPIHono<{ Bindings: Bindings; Variables: Variables }>();
        route(method, path);
        expect(await call("controlPlane", { org_name: "acme" })).toBe(
          "allowed",
        );
      }
    });

    it("hands the tenants router the organization's name when the token only has its id", async () => {
      route("delete", "/tenants/{id}");
      expect(
        await call(
          "controlPlane",
          { org_id: "org_acme" },
          { org_acme: "acme" },
        ),
      ).toBe("allowed");
      expect(mockCtx.set).toHaveBeenCalledWith("org_name", "acme");
    });

    it("does not exempt the tenant sub-routes that do no per-organization check", async () => {
      for (const path of [
        "/tenants/{id}/operations",
        "/tenants/{id}/config-sync",
        "/tenants/{id}/config-sync/verify",
      ]) {
        app = new OpenAPIHono<{ Bindings: Bindings; Variables: Variables }>();
        route("get", path);
        expect(await call("controlPlane", { org_name: "acme" })).toBe("403");
      }
    });

    it("does not extend the exemption to /tenants/settings, which acts on the request's own tenant", async () => {
      for (const method of ["get", "patch"] as const) {
        app = new OpenAPIHono<{ Bindings: Bindings; Variables: Variables }>();
        route(method, "/tenants/settings");
        expect(await call("controlPlane", { org_name: "acme" })).toBe("403");
      }
    });

    it("does not exempt the tenants router for another tenant's context", async () => {
      route("get", "/tenants");
      expect(await call("globex", { org_name: "acme" })).toBe("403");
    });

    it("leaves a token without an organization claim alone", async () => {
      route("get", "/users");
      expect(await call("globex", {})).toBe("allowed");
      expect(await call("controlPlane", {})).toBe("allowed");
    });

    it("does not apply to tokens that are not from the control plane", async () => {
      route("get", "/users");
      const middleware = createAuthMiddleware(app, {
        requireManagementAudience: true,
      });
      const token = await createToken({
        user_id: "owner",
        permissions: ["read:users"],
        aud: MANAGEMENT_API_AUDIENCE,
        tenant_id: "acme",
        org_name: "acme",
      });
      mockCtx.env = {
        ...mockEnv,
        data: {
          ...mockEnv.data,
          multiTenancyConfig: { controlPlaneTenantId: "controlPlane" },
        },
      };
      mockCtx.req.header.mockReturnValue(`Bearer ${token}`);
      mockCtx.var.tenant_id = "acme";
      expect(await middleware(mockCtx, mockNext)).toBe("next-response");
    });
  });

  describe("audience enforcement on /api/v2/users* paths (no exemption)", () => {
    const userPaths: Array<{ full: string; relative: string }> = [
      { full: "/api/v2/users", relative: "/users" },
      { full: "/api/v2/users/", relative: "/users/" },
      { full: "/api/v2/users/{user_id}", relative: "/users/{user_id}" },
      {
        full: "/api/v2/users/{user_id}/identities",
        relative: "/users/{user_id}/identities",
      },
      { full: "/api/v2/users-by-email", relative: "/users-by-email" },
      { full: "/api/v2/users-by-email/", relative: "/users-by-email/" },
    ];

    for (const { full, relative } of userPaths) {
      it(`rejects a non-management audience on ${full}`, async () => {
        app.openapi(
          {
            method: "get",
            path: relative,
            security: [{ Bearer: ["read:users"] }],
            responses: { 200: { description: "Success" } },
          },
          async (c) => c.json({ message: "success" }),
        );

        const strictMiddleware = createAuthMiddleware(app, {
          requireManagementAudience: true,
        });

        const token = await createToken({
          user_id: "user123",
          permissions: ["read:users"],
          aud: "https://example.com/api",
        });

        mockCtx.req.matchedRoutes = [{ method: "GET", path: full }];
        mockCtx.req.header.mockReturnValue(`Bearer ${token}`);

        await expect(strictMiddleware(mockCtx, mockNext)).rejects.toThrow(
          "Invalid audience",
        );
        expect(mockNext).not.toHaveBeenCalled();
      });
    }

    it("accepts the management audience on /api/v2/users", async () => {
      app.openapi(
        {
          method: "get",
          path: "/users",
          security: [{ Bearer: ["read:users"] }],
          responses: { 200: { description: "Success" } },
        },
        async (c) => c.json({ message: "success" }),
      );

      const strictMiddleware = createAuthMiddleware(app, {
        requireManagementAudience: true,
      });

      const token = await createToken({
        user_id: "user123",
        permissions: ["read:users"],
        aud: MANAGEMENT_API_AUDIENCE,
      });

      mockCtx.req.matchedRoutes = [{ method: "GET", path: "/api/v2/users" }];
      mockCtx.req.header.mockReturnValue(`Bearer ${token}`);

      const result = await strictMiddleware(mockCtx, mockNext);

      expect(mockNext).toHaveBeenCalled();
      expect(result).toBe("next-response");
    });

    it("does not exempt sibling paths like /api/v2/userinfo", async () => {
      app.openapi(
        {
          method: "get",
          path: "/userinfo",
          security: [{ Bearer: ["read:users"] }],
          responses: { 200: { description: "Success" } },
        },
        async (c) => c.json({ message: "success" }),
      );

      const strictMiddleware = createAuthMiddleware(app, {
        requireManagementAudience: true,
      });

      const token = await createToken({
        user_id: "user123",
        permissions: ["read:users"],
        aud: "https://example.com/api",
      });

      mockCtx.req.matchedRoutes = [{ method: "GET", path: "/api/v2/userinfo" }];
      mockCtx.req.header.mockReturnValue(`Bearer ${token}`);

      await expect(strictMiddleware(mockCtx, mockNext)).rejects.toThrow(
        "Invalid audience",
      );
      expect(mockNext).not.toHaveBeenCalled();
    });
  });
});
