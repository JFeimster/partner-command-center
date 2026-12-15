"use server";
import {redirect} from "next/navigation";
import {fundingOperatorContext} from "@/lib/funding-operator-context";
import {approveFunding,reconcileFunding,loadCanonicalFundingRequest,evidenceHash,invokeApprovedDispatch} from "@/lib/funding-crm-operator";
export async function fundingOperatorAction(form:FormData){
 const {session,db}=await fundingOperatorContext();
 const id=String(form.get("request_id")||"");
 if(!/^tally:(w4R2Ad|dWvEqN):[A-Za-z0-9_-]{1,128}$/.test(id))redirect("/operator/funding?result=invalid");
 const r=await loadCanonicalFundingRequest(id,session.organizationId);
 let result="blocked";
 if(r && form.get("evidence_hash")===evidenceHash(r)){
   if(form.get("operation")==="dispatch" && form.get("confirm")==="on")result=await invokeApprovedDispatch(db,r);
   if(form.get("operation")==="approve" && form.get("confirm")==="on")result=await approveFunding(db,r,session.userId,/^\d+$/.test(String(form.get("approval_revision")??""))?Number(form.get("approval_revision")):NaN);
   if(form.get("operation")==="reconcile" && form.get("confirm")==="on")result=await reconcileFunding(db,r,String(form.get("deal_id")||""));
 }
 redirect("/operator/funding?request_id="+encodeURIComponent(id)+"&result="+encodeURIComponent(result));
}
