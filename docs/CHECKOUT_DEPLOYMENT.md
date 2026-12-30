# FitNerve checkout and consultation setup

## Configure production providers

Add these variables to the existing VPS backend environment file. Keep the API keys, webhook secret, and consultation hash secret on the server.

| Variable | Value |
| --- | --- |
| `RAZORPAY_KEY_ID` | Razorpay API key ID for the selected environment |
| `RAZORPAY_KEY_SECRET` | Matching Razorpay API key secret |
| `RAZORPAY_WEBHOOK_SECRET` | Secret set on the Razorpay webhook |
| `CONSULTATION_PHONE_HASH_SECRET` | Persistent random secret of at least 32 characters, generated with `openssl rand -hex 32` |

Use a stable consultation hash secret with a protected backup. The one-consultation rule uses the same phone hash in both modes. Replacing that secret would prevent new requests from matching previous claims.

Register the HTTPS webhook `https://api-fitnerve.kwiko.org/api/v1/commerce/razorpay/webhook` in the matching Razorpay environment. Subscribe to `payment_link.paid`, `payment_link.expired`, `payment_link.cancelled`, and `refund.processed`. The API verifies signatures against the original request body. Enable automatic capture and confirm the payment methods enabled for Standard Payment Links in the merchant account. Keep `ENABLE_CRON=true` for periodic reconciliation of expired pending checkouts.

## Optional SMS verification

To require SMS verification, set `TWILIO_VERIFY_SERVICE_SID`, `TWILIO_API_KEY_SID`, and `TWILIO_API_KEY_SECRET` together. Configure Twilio Verify SMS for FitNerve's destination countries.

With those variables unset, a client with a verified account email books using the valid phone number already saved on the account. A client without one can save a number during their first consultation booking. This mode prevents reuse of the same normalized number and relies on the client to supply a number they own.

## Configure the catalog in Admin

In **Memberships**, set each plan's validity and **Number of 1:1 sessions**. Leave the number blank for no limit; existing plans stay unlimited until you set one. A booking uses one session, whether the client or the coach makes it, and it must take place before the plan ends. Cancelling before the start time gives the session back. Changing a plan affects new purchases only. The **Plan color** is the exception: clients see a new color the next time the app loads their plans.

Plan names, descriptions and highlights must describe coaching sessions, not app features such as workouts or nutrition, or the app stores may ask for their own billing.

**Feature access** on a plan covers coaching sessions and chat with the coach. When a client's plan has ended, or doesn't include chat, opening chat sends them to the plans page. Clients who never had a plan can still chat, for example after a free consultation. Apple's rule for paying outside the App Store covers live one-to-one services and doesn't mention chat, so a reviewer could object. If that happens, set `CHAT_REQUIRES_PLAN=false` and restart the server; chat is then open to everyone without an app update.

The membership list labels each purchase as new, renewed, upgraded, downgraded or changed, by comparing prices before promo codes. Purchases made before this was added have no label.

Open **Memberships → Promo codes and session packs**. Set the prices and availability for the 12-, 24-, and 36-session packs. Create a promo code with a percentage or fixed INR discount. Set its eligible products, dates, and redemption limits as needed.

A pending hosted checkout reserves a limited promo redemption. An expired or cancelled link releases the reservation after verification with Razorpay. Memberships begin after capture. A paid plan change takes effect immediately and adds the purchased duration after the remaining paid time. A full refund revokes the membership created by that payment or makes its remaining session credits unavailable. After a successful payment the client gets an in-app notification and an emailed receipt, sent once per payment. The email needs the `SMTP_*` settings. A cancelled credit booking returns its credit if the purchase is still paid. A consultation counts once a booking succeeds, including if it is later cancelled.

## Expo checkout channels

Expo web uses Razorpay when the backend is configured. Native builds expose the following purchase buttons only for products and storefronts approved for the corresponding checkout route:

- `EXPO_PUBLIC_RAZORPAY_IOS_MEMBERSHIP=true`
- `EXPO_PUBLIC_RAZORPAY_IOS_SESSION_PACK=true`
- `EXPO_PUBLIC_RAZORPAY_ANDROID_MEMBERSHIP=true`
- `EXPO_PUBLIC_RAZORPAY_ANDROID_SESSION_PACK=true`

The settings default to disabled. Plans and session packs may use Razorpay on phones only while they sell live one-to-one coaching: Apple and Google require their own billing for plans that unlock app features, and Apple also for live group sessions. That is why workouts and nutrition are not tied to a plan. Set a flag only for products that fit these rules. The app's `eas.json` turns all four on for preview and production builds.

## Verify before switching to live keys

1. With Razorpay test keys and a test webhook, apply a promo, pay through the Razorpay link, and confirm that the price matches the server quote that the membership activates once, and that one receipt email arrives.
2. Change a plan price, then confirm that a new quote uses the new price and the earlier checkout preserves its agreed amount.
3. Buy a session pack as a member. Check the credit balance, book with one credit, and cancel to verify that credit is restored. Check a full refund and verify that remaining credits are unavailable.
4. Book a consultation with the configured phone mode. Confirm that a failed slot attempt leaves the consultation available and that the same number is rejected after a successful booking. With SMS enabled, also test a wrong code and a missing code.
5. Expire a test membership. Check that workouts and nutrition still open, and that chat and booking a coaching session ask for a plan and work again after a confirmed renewal.
