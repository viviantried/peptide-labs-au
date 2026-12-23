# Telegram member discount

The offer is disabled until the bot is configured. Telegram requires a user to start a bot before it can send a private message. Customers join the group, open the bot, press Start and receive a signed 10% code after membership verification. Codes expire after approximately 30 days. They are reusable and can be shared; they are not tied to a checkout identity. Existing holiday, bundle and gift exclusions still apply.

## Setup

1. Create a bot with Telegram's @BotFather. Add it to the PeptideLab group as an administrator so it can verify membership.
2. Set TELEGRAM_BOT_TOKEN and TELEGRAM_BOT_USERNAME in the Vercel production environment. Generate two independent random secrets of at least 32 characters for TELEGRAM_WEBHOOK_SECRET and TELEGRAM_DISCOUNT_SECRET. Use the Vercel dashboard for secrets. Never post them in chat or commit them.
3. To discover the group ID, load the bot token into a private local environment file and run node --env-file=.env.telegram.local scripts/telegram-setup.js --discover. If needed, send /id in the group and retry. Set TELEGRAM_GROUP_ID to the reported negative group ID in Vercel.
4. Deploy these variables, then pull the production environment securely with the Vercel CLI into .env.telegram.local. Run node --env-file=.env.telegram.local scripts/telegram-setup.js --webhook. This checks the bot's admin status and registers the webhook.
5. Set TELEGRAM_DISCOUNT_ENABLED=true in Vercel production and redeploy. The Get 10% code buttons appear on the homepage and contact page. Test with a group member and a non-member, then test checkout.

Keep the local environment file private and delete it after setup. If the group invite changes, update JOIN_URL in lib/telegram-discount.js and the storefront links. To disable the offer, set TELEGRAM_DISCOUNT_ENABLED=false and redeploy. Changing the discount secret invalidates outstanding codes.
