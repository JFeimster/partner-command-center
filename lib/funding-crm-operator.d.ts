import type {SupabaseClient} from '@supabase/supabase-js';
export type FundingRecord={request_id:string;organization_id:string;notion_page_id:string;classification:string;consent:{status:string;granted:boolean;contact:string;privacy:string;version:string;recorded_at:string};applicant:{name:string;email:string;desired_funding_amount:string}};
export function loadCanonicalFundingRequest(id:string,organizationId:string):Promise<FundingRecord|null>;
export function eligible(r:FundingRecord):boolean;
export function evidenceHash(r:FundingRecord):string;
export function loadApproval(db:SupabaseClient,r:FundingRecord):Promise<{approved:boolean;approved_at:string}|null>;
export function approveFunding(db:SupabaseClient,r:FundingRecord,userId:string,expectedRevision:number):Promise<string>;
export function reconcileFunding(db:SupabaseClient,r:FundingRecord,dealId:string):Promise<string>;

export function invokeApprovedDispatch(db:SupabaseClient,r:FundingRecord):Promise<string>;

export function approvalState(db:SupabaseClient,r:FundingRecord):Promise<{approval:{approved:boolean;approved_at:string}|null;revision:number;stale:boolean}>;
