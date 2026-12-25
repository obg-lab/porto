/**
 * Whether an error comes from the script that `next dev` adds to reload pages. Leaving a page before that script
 * has loaded raises one. It is not part of a build, so it says nothing about Porto.
 */
export const fromDevServer = (message: string) =>
  /^Failed to load chunk \/_next\/static\/chunks\/%5Bturbopack%5D_browser_dev_hmr-client/.test(message);
