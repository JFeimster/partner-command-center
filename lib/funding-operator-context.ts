import "server-only";
import {createClient} from "@supabase/supabase-js";
import {requireOperatorSession} from "@/lib/auth";
import {redirect} from "next/navigation";
export async function fundingOperatorContext(){
 const session=await requireOperatorSession();
 const url=process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
 const key=process.env.SUPABASE_SERVICE_ROLE_KEY;
 if(!url||!key)throw new Error("Funding operations unavailable");
 const db=createClient(url,key,{auth:{persistSession:false,autoRefreshToken:false}});
 const {data,error}=await db.from("organizations").select("id").eq("id",session.organizationId).eq("slug","moonshine-capital").eq("status","active").maybeSingle();
 if(error||!data)redirect("/auth/no-access");
 return {session,db};
}
