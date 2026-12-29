export interface CornerLink {
  label: string;
  href: string;
}

export interface SiteConfig {
  /** Domain wordmark rendered over the calm water reflection */
  domainLeft: string;
  domainRight: string;
  /** Optional whisper-quiet subtitle beneath uc.do (leave empty for pure silence) */
  subtitle: string;
  /** Optional quiet personal links in the bottom-right corner (leave empty to hide) */
  links: CornerLink[];
}

/**
 * Edit this file whenever you want to add an optional subtitle or 2–3 quiet corner links.
 * Example links:
 *   { label: 'GitHub', href: 'https://github.com/yourname' },
 *   { label: 'Mail', href: 'mailto:hi@uc.do' },
 */
export const SITE_CONFIG: SiteConfig = {
  domainLeft: 'uc',
  domainRight: 'do',
  subtitle: '',
  links: [],
};
