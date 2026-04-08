import type { DB } from '../db';
import { CRAWL_TARGET_SEED_REFRESH } from '../config';

// High-value developer.okta.com pages for grounded answers
const CRAWL_TARGETS = [
  // Concepts (foundational — Claude needs these most)
  'https://developer.okta.com/docs/concepts/oie-intro/',
  'https://developer.okta.com/docs/concepts/oauth-openid/',  // auth-overview redirects here
  'https://developer.okta.com/docs/concepts/oauth-openid/',
  'https://developer.okta.com/docs/concepts/api-access-management/',
  'https://developer.okta.com/docs/concepts/redirect-vs-embedded/',
  'https://developer.okta.com/docs/concepts/interaction-code/',
  'https://developer.okta.com/docs/concepts/session/',
  'https://developer.okta.com/docs/concepts/event-hooks/',
  'https://developer.okta.com/docs/concepts/inline-hooks/',
  'https://developer.okta.com/docs/concepts/brands/',
  'https://developer.okta.com/docs/concepts/policies/',
  'https://developer.okta.com/docs/concepts/role-assignment/',
  'https://developer.okta.com/docs/concepts/user-profiles/',
  'https://developer.okta.com/docs/concepts/multi-tenancy/',
  'https://developer.okta.com/docs/concepts/direct-authentication/',

  // API References
  'https://developer.okta.com/docs/reference/api/users/',
  'https://developer.okta.com/docs/reference/api/apps/',
  'https://developer.okta.com/docs/reference/api/groups/',
  'https://developer.okta.com/docs/reference/api/authn/',
  'https://developer.okta.com/docs/reference/api/sessions/',
  'https://developer.okta.com/docs/reference/api/factors/',
  'https://developer.okta.com/docs/reference/api/policy/',
  'https://developer.okta.com/docs/reference/api/system-log/',
  'https://developer.okta.com/docs/reference/api/event-hooks/',
  'https://developer.okta.com/docs/reference/api/inline-hooks/',
  'https://developer.okta.com/docs/reference/api/roles/',
  'https://developer.okta.com/docs/reference/api/schemas/',
  'https://developer.okta.com/docs/reference/api/brands/',
  'https://developer.okta.com/docs/reference/api/domains/',
  'https://developer.okta.com/docs/reference/api/features/',
  'https://developer.okta.com/docs/reference/api/asa/introduction/',
  'https://developer.okta.com/docs/reference/api/idx/',

  // Guides (high-traffic, common questions)
  'https://developer.okta.com/docs/guides/sign-into-web-app-redirect/',
  'https://developer.okta.com/docs/guides/sign-into-spa-redirect/',
  'https://developer.okta.com/docs/guides/sign-into-mobile-app-redirect/',
  'https://developer.okta.com/docs/guides/protect-your-api/',
  'https://developer.okta.com/docs/guides/configure-signon-policy/',
  'https://developer.okta.com/docs/guides/customize-tokens-returned-from-okta/',
  'https://developer.okta.com/docs/guides/add-an-external-idp/',
  'https://developer.okta.com/docs/guides/terraform-landing-page/',
  'https://developer.okta.com/docs/guides/oie-embedded-common-org-setup/',
  'https://developer.okta.com/docs/guides/oie-embedded-sdk-use-case-basic-sign-in/',
  'https://developer.okta.com/docs/guides/scim-provisioning-using-on-premises-agent/',

  // Error reference
  'https://developer.okta.com/docs/reference/error-codes/',

  // Rate limits
  'https://developer.okta.com/docs/reference/rate-limits/',
];

export function seedCrawlTargets(db: DB): void {
  // addCrawlTarget uses INSERT OR IGNORE — no need to pre-check existence
  for (const url of CRAWL_TARGETS) {
    db.addCrawlTarget(url, CRAWL_TARGET_SEED_REFRESH, 'seed');
  }
}
