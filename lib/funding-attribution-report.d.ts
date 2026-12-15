export type FundingReportGroup={category:string;partnerId:string|null;campaign:string|null;requests:number;quotes:number;applications:number;crmBound:number;funded:number};
export type FundingReport={totals:{requests:number;quotes:number;applications:number;verified:number;unverified:number;unmatchedVerified:number;crmBound:number;funded:number;duplicateRequests:number;invalidPages:number};groups:FundingReportGroup[];redirectRequests:null};
export function summarizeFundingAttribution(pages:unknown[],links:unknown[],bindings:unknown[],databaseId:string):FundingReport;
