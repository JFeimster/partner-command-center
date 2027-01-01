'use strict';
const {getHeader,constantTimeEqual}=require('../lib/action-auth');
const {runDue,enabled}=require('../lib/funding-giggle-recovery');
module.exports=async(req,res)=>{
 res.setHeader('Cache-Control','no-store');
 res.setHeader('Content-Type','application/json; charset=utf-8');
 if(req.method!=='GET')return res.status(405).json({ok:false});
 const secret=process.env.CRON_SECRET||'';
 if(!secret||!constantTimeEqual(secret,getHeader(req,'authorization').replace(/^Bearer\s+/i,'')))return res.status(401).json({ok:false});
 if(!enabled())return res.status(503).json({ok:false,code:'not_configured'});
 try{return res.status(200).json({ok:true,summary:await runDue()})}
 catch{console.error('[giggle-recovery] dispatch unavailable');return res.status(503).json({ok:false,code:'dispatch_unavailable'})}
};
