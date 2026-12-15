export type FundingAttributionReadResult =
  | { verified: false; reason: string }
  | { verified: true; link_slug: string; tracking_link_id: string; partner_id: string;
      partner_code: string | null; destination_id: string; verification: "active_studio_link"; click_verified: false };

export function authorizeFundingAttributionRead(
  authorization: string | null,
  secret: string | undefined
): { ok: boolean; status: number };

export function validStudioSlug(slug: unknown): boolean;

export function isApprovedCurrentStudioDestination(
  revision: Record<string, any> | null | undefined,
  destinationId: string | undefined
): boolean;

export function projectFundingAttribution(input: {
  organization: Record<string, any> | null;
  link: Record<string, any> | null;
  partner: Record<string, any> | null;
  activeAccounts: Array<Record<string, any>>;
  revision: Record<string, any> | null;
  claimedPartnerId?: string;
}): FundingAttributionReadResult;
