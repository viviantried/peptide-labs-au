const gift = require('../lib/holiday-gift');
module.exports = function handler(req,res) {
  res.setHeader('Cache-Control','no-store');
  if (req.method === 'GET') {
    try { return res.status(200).json({token:gift.issue()}); }
    catch { return res.status(503).json({error:'Holiday gifts are temporarily unavailable.'}); }
  }
  if (req.method === 'POST') {
    try {
      const size = gift.resolve(req.body);
      if (!size) throw new Error();
      return res.status(200).json({size});
    } catch { return res.status(400).json({error:'This gift selection has expired. Please reopen the picker.'}); }
  }
  return res.status(405).json({error:'Method not allowed'});
};
