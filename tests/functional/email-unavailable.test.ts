// Spec 005 criterion 8 over HTTP: a Porto without email settings, and one whose provider fails.
import assert from "node:assert/strict";
import { test } from "node:test";
import { startPorto } from "./server";

for (const mode of ["unconfigured", "failing"] as const) {
  test(`with email ${mode}, sign-in works and an invitation stays with a failed delivery`, async (t) => {
    const porto = await startPorto({ email: mode });
    t.after(porto.stop);
    const env = porto.testEnvironment;
    const request = async (method: string, path: string, token?: string, body?: unknown) => {
      const response = await fetch(`${env.PORTO_TEST_ORIGIN}${path}`, {
        method, signal: AbortSignal.timeout(90_000),
        headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const text = await response.text();
      return { status: response.status, retryAfter: response.headers.get("retry-after"), body: text ? JSON.parse(text) : undefined };
    };
    // mfa-support.ts reads which database and secret to use from the environment.
    Object.assign(process.env, env);
    const { createFactors } = await import("../../src/mfa/factors");
    const { totp } = await import("../../src/mfa/totp");
    const { withDatabase } = await import("./mfa-support");
    const { accountAttempt, user } = await import("../../src/identity/schema");
    const { eq } = await import("drizzle-orm");
    const { secret, ownerId } = await withDatabase(async (db) => {
      const { id } = (await db.select({ id: user.id }).from(user).where(eq(user.email, env.PORTO_TEST_OWNER_EMAIL)).get())!;
      return { ownerId: id, secret: (await createFactors(db, env.PORTO_TEST_AUTH_SECRET).enroll(id)).secret };
    });
    const login = await request("POST", "/api/admin/auth/login", undefined,
      { email: env.PORTO_TEST_OWNER_EMAIL, password: env.PORTO_TEST_OWNER_PASSWORD, totp: await totp(secret) });
    assert.equal(login.status, 200);
    const token = login.body.accessToken as string;

    const created = await request("POST", "/api/admin/invitations", token, { email: "invitee@example.test" });
    assert.equal(created.status, 201);
    assert.equal(created.body.invitation.delivery, "failed");
    const resent = await request("POST", `/api/admin/invitations/${created.body.invitation.id}/deliveries`, token);
    assert.deepEqual([resent.status, resent.body.invitation.delivery], [201, "failed"]);
    const listed = await request("GET", "/api/admin/invitations", token);
    assert.equal(listed.body.invitations[0].delivery, "failed");
    const verification = await request("POST", `/api/admin/users/${ownerId}/email-verifications`, token);
    assert.deepEqual([verification.status, verification.body.emailVerification.delivery], [201, "failed"]);

    // The installation's limit of 100 invitation emails an hour. Two are counted above.
    await withDatabase((db) => db.insert(accountAttempt).values(Array.from({ length: 98 }, (_, index) =>
      ({ id: `seeded-${index}`, kind: "invitation_email" as const, subject: "installation", occurredAt: new Date() }))));
    const limited = await request("POST", "/api/admin/invitations", token, { email: "another@example.test" });
    assert.deepEqual([limited.status, limited.body.error.code], [429, "invitation_limit"]);
    assert.ok(Number(limited.retryAfter) > 0);
  });
}
