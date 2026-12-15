export function resourceRoutes({ pathname }: URL) {
  return {
    resource: pathname,
    issue: pathname.replace(/\/$/, '') + '/tokens',
    resourceMetadata: '/.well-known/oauth-protected-resource' + (pathname === '/' ? '' : pathname),
  };
}
