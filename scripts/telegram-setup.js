const {configured,telegram} = require('../lib/telegram-discount');
async function main() {
  if (!process.env.TELEGRAM_BOT_TOKEN) throw new Error('Set TELEGRAM_BOT_TOKEN first.');
  const me=await telegram('getMe',{});
  if (process.argv.includes('--discover')) {
    const updates=await telegram('getUpdates',{allowed_updates:['my_chat_member','message'],limit:100});
    const chats=new Map();
    for (const u of updates) {
      const chat=u.my_chat_member?.chat || u.message?.chat;
      if (chat && ['group','supergroup'].includes(chat.type)) chats.set(chat.id,chat.title || 'Group');
    }
    console.log('Bot username:',me.username);
    console.log('Group IDs:',Array.from(chats,([id,title])=>({id,title})));
    if (!chats.size) console.log('Add the bot as a group admin, send /id in the group, then retry.');
    return;
  }
  if (!process.argv.includes('--webhook')) throw new Error('Use --discover or --webhook.');
  if (!configured()) throw new Error('Set all Telegram environment variables first.');
  if (me.username.toLowerCase() !== process.env.TELEGRAM_BOT_USERNAME.toLowerCase()) throw new Error('Bot username does not match token.');
  const membership=await telegram('getChatMember',{chat_id:process.env.TELEGRAM_GROUP_ID,user_id:me.id});
  if (!['administrator','creator'].includes(membership.status)) throw new Error('The bot must be a group administrator.');
  const result=await telegram('setWebhook',{url:'https://aupeptidelab.com/api/telegram-webhook',secret_token:process.env.TELEGRAM_WEBHOOK_SECRET,allowed_updates:['message','callback_query']});
  if (!result) throw new Error('Webhook was not set.');
  console.log('Webhook configured. Enable TELEGRAM_DISCOUNT_ENABLED in Vercel and redeploy.');
}
main().catch(e=>{console.error(e.message);process.exitCode=1;});
