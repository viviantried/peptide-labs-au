# Australia Post labels

The Orders & Stock dashboard supports manual domestic labels for paid orders. Creating a shipment may incur postage charges. Enter packed dimensions and weight and confirm the service before creating it. The label is requested as an A4 PDF. Check the label to open the current signed PDF link. Tracking is saved without marking the order shipped or emailing the customer. Use the existing dispatch controls when the parcel is actually sent.

## Setup

Obtain an Australia Post Shipping and Tracking API production key and an eligible charge account. Configure these server-side environment variables in Vercel Production, then redeploy.

- AUSPOST_API_USERNAME and AUSPOST_API_PASSWORD: Shipping and Tracking API Basic Auth credentials
- AUSPOST_ACCOUNT_NUMBER: ten-digit charge account number
- AUSPOST_STANDARD_PRODUCT_ID and AUSPOST_EXPRESS_PRODUCT_ID: product IDs enabled for the account
- AUSPOST_SENDER_JSON: sender object with name, lines (array of address lines), suburb, state and postcode; phone and email are optional

Confirm the product IDs and parcel limits with Australia Post. Confirm account access with Australia Post before enabling production. This integration targets the production API and Australian domestic addresses only.

If creation times out, the order is locked against duplicate shipment creation. Check Australia Post for the order's shipment reference and reconcile the existing shipment and label before an administrator clears or repairs the saved auspostLabel state. Do not clear it blindly. Credentials and signed label URLs must not be shared publicly.
