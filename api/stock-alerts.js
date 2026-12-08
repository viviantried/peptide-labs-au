const store=require('../lib/tracker');
const alerts=require('../lib/low-stock-alerts');
module.exports=async(req,res)=>{
  res.setHeader('Cache-Control','no-store');
  if (!alerts.cronAuthorized(req) && !store.authorized(req)) return res.status(401).json({error:'Unauthorized'});
  if (!['GET','POST'].includes(req.method)) return res.status(405).json({error:'Method not allowed'});
  const result=await alerts.safelyCheck();
  return res.status(result.status==='failed'?503:200).json(result);
};
