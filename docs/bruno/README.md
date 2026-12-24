# Porto API — Bruno collection

Start Porto using the [local setup instructions](../../README.md#run-the-admin-api-locally). In Bruno, choose **Open Collection** and select `docs/bruno`.

1. Select the **Local** environment. Set `adminEmail` and the secret `adminPassword` to the credentials of a local `owner` or `community_admin`. Set the secret `testUserPassword` to a password of 12–128 characters. The account needs a second factor, set up in the browser; before each login, set the secret `adminMfaCode` to the current six-digit code of the authenticator app, or to an unused recovery code.
2. Run **Admin login**. It captures the bearer token in a runtime variable for subsequent requests. Run it again if the token expires.
3. Run **List users**, then **Create test member**. The create request generates a fresh test email and captures the new user's ID. Use **Get test member** and **Update test member**.

The access requests (10–26) follow in order: create a resource and a member group, add the test member, grant the resource, read the member's effective access, then remove everything. **List users** accepts `q`, `group`, `memberGroupId`, `resourceId`, `limit`, and `cursor` query parameters. **Reset test member second factor** (27) returns 204 even when the member has none. **Send test member email verification** (28) emails a link, or reports `delivery: failed` when email is not configured. Finish with **Delete test member** (29), which removes the account created by the collection.
4. **OIDC discovery** and **OIDC signing keys** do not require login. To use **Register OIDC client**, first add the exact `backchannelLogoutUri` from the **Local** environment (`https://app.example.com/oidc/backchannel-logout`) to `PORTO_OIDC_BACKCHANNEL_LOGOUT_URLS` in `.env` and restart Porto. The default receiver is a placeholder, not a working logout endpoint. Each successful registration leaves a client in the database and shows its secret only in the creation response. Use a disposable local database for repeated runs.

The invitation requests (31–34) create an invitation for a fresh address, list, resend, and cancel it. Each send counts toward 100 invitation emails per hour.

After registering, run the client requests (40–44): list, read, update, replace the secret, and delete the client.

The collection does not automate browser SSO. See [Spec 002](../specs/002-federated-sign-in.md) for the browser flow and federated logout behavior.

If Porto is running on a different port, change `baseUrl` in **Local** so all requests use the same server. Keep credentials in the environment's secret fields, not in a request's **Vars** tab, which saves them in the `.bru` file. Request-level login overrides take precedence over the environment. A `400 invalid_input` means Porto rejected the JSON before checking credentials; a `401 invalid_credentials` means it checked them and did not authenticate the account. `401 mfa_required` or `invalid_mfa_code` means the password was accepted and `adminMfaCode` is missing, expired, or already used; `403 mfa_setup_required` means the account has no second factor yet; `429 mfa_locked` means too many wrong codes, so wait for `Retry-After` seconds. For client registration, the common `400` causes are an unlisted `backchannelLogoutUri` and an HTTP redirect URI (production accepts HTTPS only). Copy the response's `X-Request-Id` and look it up in the server logs to see the rejected field.

With the Bruno CLI installed, run the collection from `docs/bruno`. This example skips client registration:

```sh
bru run --env Local --bail --exclude-tags oidc-registration \
  --env-var "adminPassword=$PORTO_OWNER_PASSWORD" \
  --env-var "adminMfaCode=$PORTO_VERIFY_OWNER_CODE" \
  --env-var "testUserPassword=$PORTO_TEST_USER_PASSWORD"
```

Set both shell variables before running the command; the CLI does not load secrets stored in the desktop app. Override `adminEmail` with `--env-var` if your local account uses a different address. Do not commit passwords, tokens, client secrets, or exported responses.
