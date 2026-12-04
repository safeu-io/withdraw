import type { PageSettings } from './src/page/settings.js';

/** Builds the page for `settings` and returns it as one HTML text. */
export function buildPage(settings: PageSettings): Promise<string>;
/** The settings of a release, from the deployment records in this repository. */
export function settingsFromRecords(
  environment: PageSettings['environment'],
  release: string,
  solanaNode?: string,
): Promise<PageSettings>;
