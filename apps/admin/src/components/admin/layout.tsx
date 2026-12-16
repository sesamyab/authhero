import type { ErrorInfo } from "react";
import { Suspense, useState } from "react";
import { cn } from "@/lib/utils";
import type { CoreLayoutProps } from "ra-core";
import { ErrorBoundary } from "react-error-boundary";
import { Link } from "react-router-dom";
import { SidebarProvider, SidebarTrigger } from "@/components/ui/sidebar";
import { UserMenu } from "@/components/admin/user-menu";
import { ThemeModeToggle } from "@/components/admin/theme-mode-toggle";
import { Notification } from "@/components/admin/notification";
import { AppSidebar } from "@/components/admin/app-sidebar";
import { RefreshButton } from "@/components/admin/refresh-button";
import { LocalesMenuButton } from "@/components/admin/locales-menu-button";
import { Error } from "@/components/admin/error";
import { Loading } from "@/components/admin/loading";
import { TenantSwitcher } from "@/components/admin/tenant-switcher";
import { useHasReadyTenant } from "@/hooks/useHasReadyTenant";
import { useTenantId } from "@/TenantContext";
import { GlobalSearch } from "@/components/admin/global-search";
import {
  DEFAULT_APP_NAME,
  getAppName,
  getConfigValue,
} from "@/utils/runtimeConfig";
import { BrandMark } from "@/components/BrandMark";
import { TOASTER_PROPS } from "@/components/toasterStyle";

/**
 * AuthHero admin layout.
 *
 * Full-width top bar across both columns; sidebar + main row sits below.
 * Brand (AuthHero) lives in the top bar next to the tenant switcher so
 * the sidebar can be purely navigation. The breadcrumb portal target
 * (`<div id="breadcrumb" />`) is preserved — `<Breadcrumb>` from
 * @/components/admin still works unchanged.
 */
export const Layout = (props: CoreLayoutProps) => {
  const [errorInfo, setErrorInfo] = useState<ErrorInfo | undefined>(undefined);
  const handleError = (_: unknown, info: ErrorInfo) => {
    setErrorInfo(info);
  };
  const appName = getAppName();
  const logoUrl = getConfigValue("logoUrl");
  // The AuthHero mark is only for the unbranded admin; a deployment that sets
  // its own appName gets a neutral initials badge instead.
  const showBrandMark = appName === DEFAULT_APP_NAME;
  const initials = appName
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0])
    .join("")
    .toUpperCase();
  // Outside a tenant, a user with no tenant they can open is onboarding: they
  // create one, wait for it to be set up, or ask for access. Navigation,
  // search and the switcher would lead nowhere, so they are left out until a
  // tenant is ready.
  const tenantId = useTenantId();
  const hasReadyTenant = useHasReadyTenant(tenantId);
  const showNavigation = hasReadyTenant === true;
  return (
    <SidebarProvider>
      <div className="flex h-svh w-full flex-col">
        {/* ============= TOP BAR (full-width) ============= */}
        <header className="relative z-20 flex h-14 shrink-0 items-center gap-2 border-b bg-background px-3 sm:px-4">
          {/* Hamburger: opens the sidebar as a slide-out sheet on mobile.
              Hidden on md+ where the sidebar is always present. Without this
              there's no way to reach the nav on a phone — Cmd/Ctrl+B is the
              only other trigger and that doesn't exist on touch devices. */}
          {showNavigation && <SidebarTrigger className="md:hidden -ml-1" />}

          {/* Brand: configured logo if provided, otherwise wordmark/glyph. */}
          <Link
            to="/"
            className="flex items-center gap-2 px-1 hover:opacity-80 transition-opacity"
            aria-label={`${appName} — Dashboard`}
          >
            {logoUrl ? (
              <img
                src={logoUrl}
                alt={appName}
                className="h-7 w-auto max-w-[160px] object-contain"
              />
            ) : (
              <>
                {showBrandMark ? (
                  <BrandMark className="size-7" />
                ) : (
                  <span className="flex size-7 items-center justify-center rounded-md bg-brand text-brand-foreground text-[11px] font-bold tracking-tight sm:hidden">
                    {initials || "AH"}
                  </span>
                )}
                <span className="hidden sm:inline text-lg font-bold tracking-[-0.03em]">
                  {appName}
                </span>
              </>
            )}
          </Link>

          {showNavigation && (
            <>
              <span
                aria-hidden="true"
                className="text-border text-lg font-light select-none"
              >
                /
              </span>

              <TenantSwitcher hasReadyTenant={hasReadyTenant} />
            </>
          )}

          {/* Breadcrumb portal — sits next to the tenant switcher as part
              of the navigation context. flex-1 pushes utilities right. */}
          <div
            className="flex-1 flex items-center min-w-0 gap-2 overflow-hidden [&_ol]:flex-nowrap [&_ol]:whitespace-nowrap [&_ol]:min-w-0 [&_li]:min-w-0 [&_li]:truncate [&_li:last-child]:shrink-0 [&_li[role=presentation]]:shrink-0"
            id="breadcrumb"
          />

          {/* Right side utilities */}
          <div className="flex shrink-0 items-center gap-1.5">
            {showNavigation && <GlobalSearch />}
            <LocalesMenuButton />
            <ThemeModeToggle />
            {showNavigation && <RefreshButton />}
            <UserMenu />
          </div>
        </header>

        {/* ============= SIDEBAR + MAIN ROW ============= */}
        <div className="flex flex-1 min-h-0">
          {showNavigation && <AppSidebar />}
          <main
            className={cn(
              "ml-auto w-full max-w-full",
              "peer-data-[state=collapsed]:w-[calc(100%-var(--sidebar-width-icon)-1rem)]",
              "peer-data-[state=expanded]:w-[calc(100%-var(--sidebar-width))]",
              "sm:transition-[width] sm:duration-200 sm:ease-linear",
              "flex flex-col",
              "overflow-auto bg-canvas",
            )}
          >
            <ErrorBoundary
              onError={handleError}
              fallbackRender={({ error, resetErrorBoundary }) => (
                <Error
                  error={error}
                  errorInfo={errorInfo}
                  resetErrorBoundary={resetErrorBoundary}
                />
              )}
            >
              <Suspense fallback={<Loading />}>
                <div className="flex flex-1 flex-col px-4 py-4 sm:px-6 lg:px-8 lg:py-6">
                  {props.children}
                </div>
              </Suspense>
            </ErrorBoundary>
          </main>
        </div>
      </div>
      <Notification {...TOASTER_PROPS} />
    </SidebarProvider>
  );
};
