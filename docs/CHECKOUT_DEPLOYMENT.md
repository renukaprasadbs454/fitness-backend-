# FitNerve checkout and consultation setup

## Configure production providers

Add these variables to the existing VPS backend environment file. Keep the API keys, webhook secret, and consultation hash secret on the server.

| Variable | Value |
| --- | --- |
| `RAZORPAY_KEY_ID` | Razorpay API key ID for the selected environment |
| `RAZORPAY_KEY_SECRET` | Matching Razorpay API key secret |
| `RAZORPAY_WEBHOOK_SECRET` | Secret set on the Razorpay webhook |
| `TWILIO_VERIFY_SERVICE_SID` | SMS Verify service SID |
| `TWILIO_API_KEY_SID` | Twilio API key SID with Verify access |
| `TWILIO_API_KEY_SECRET` | Matching Twilio API key secret |
| `CONSULTATION_PHONE_HASH_SECRET` | Persistent random secret of at least 32 characters, generated with `openssl rand -hex 32` |

Use a stable consultation hash secret with a protected backup. The one-consultation rule is keyed by a hash of the verified number. Replacing that secret would prevent new requests from matching previous claims.

Register the HTTPS webhook `https://api-fitnerve.kwiko.org/api/v1/commerce/razorpay/webhook` in the matching Razorpay environment. Subscribe to `payment_link.paid`, `payment_link.expired`, `payment_link.cancelled`, and `refund.processed`. The API verifies signatures against the original request body. Enable automatic capture and confirm the payment methods enabled for Standard Payment Links in the merchant account. Configure Twilio Verify SMS for the destination countries used by FitNerve. Keep `ENABLE_CRON=true` for periodic reconciliation of expired pending checkouts.

## Configure the catalog in Admin

Open **Memberships → Promo codes and session packs**. Set the prices and availability for the 12-, 24-, and 36-session packs. Create a promo code with a percentage or fixed INR discount. Set its eligible products, dates, and redemption limits as needed.

A pending hosted checkout reserves a limited promo redemption. An expired or cancelled link releases the reservation after verification with Razorpay. Memberships begin after capture. A paid plan change takes effect immediately and adds the purchased duration after the remaining paid time. A full refund revokes the membership created by that payment or makes its remaining session credits unavailable. A cancelled credit booking returns its credit if the purchase is still paid. A consultation counts once a booking succeeds, including if it is later cancelled.

## Expo checkout channels

Expo web uses Razorpay when the backend is configured. Native builds expose the following purchase buttons only for products and storefronts approved for the corresponding checkout route:

- `EXPO_PUBLIC_RAZORPAY_IOS_MEMBERSHIP=true`
- `EXPO_PUBLIC_RAZORPAY_IOS_SESSION_PACK=true`
- `EXPO_PUBLIC_RAZORPAY_ANDROID_MEMBERSHIP=true`
- `EXPO_PUBLIC_RAZORPAY_ANDROID_SESSION_PACK=true`

The settings default to disabled. Qualifying live one-to-one coaching and digital membership access have different store payment rules. Confirm the classification of each product before enabling its native flag. Products that require store billing need the corresponding store integration.

## Verify before switching to live keys

1. With Razorpay test keys and a test webhook, apply a promo, pay through the Razorpay link, and confirm that the price matches the server quote and that the membership activates once.
2. Change a plan price, then confirm that a new quote uses the new price and the earlier checkout preserves its agreed amount.
3. Buy a session pack as a member. Check the credit balance, book with one credit, and cancel to verify that credit is restored. Check a full refund and verify that remaining credits are unavailable.
4. Verify a test phone by SMS and book a consultation. Confirm that an unsuccessful slot attempt leaves the consultation available and that the same verified number is rejected after a successful booking.
5. Expire a test membership and open chat. Check that the app opens the plan screen and restores access after a confirmed renewal.
