// Signs in an administrator in tests on a disposable database, turning the second factor on if needed.
import { eq } from "drizzle-orm";
import { openLocalDatabase } from "../src/identity/database";
import { mfaFactor, user } from "../src/identity/schema";
import { createFederation, secondFactorPage } from "../src/identity/federation";
import type { createIdentity } from "../src/identity/service";
import { createFactors } from "../src/mfa/factors";
import { totp } from "../src/mfa/totp";

type Db = Awaited<ReturnType<typeof openLocalDatabase>>;

export async function currentCode(db: Db, config: { secret: string }, email: string) {
  const factors = createFactors(db, config.secret);
  const { id } = (await db.select({ id: user.id }).from(user).where(eq(user.email, email)).get())!;
  let factor = await factors.enabled(db, id);
  if (!factor) {
    await factors.enroll(id);
    factor = (await factors.enabled(db, id))!;
  }
  // Tests sign the same account in several times within one time step.
  await db.update(mfaFactor).set({ lastUsedStep: 0 }).where(eq(mfaFactor.userId, id));
  return totp(await factors.secrets.open(id, factor.secret));
}

export async function adminLogin(
  db: Db, config: { secret: string }, identity: ReturnType<typeof createIdentity>, email: string, password: string,
) {
  return identity.login(email, password, { code: await currentCode(db, config, email) });
}

/** Answers the second step when a browser sign-in asks for it, and returns the final response. */
export async function withSecondFactor(
  db: Db, config: { baseURL: string; secret: string }, federation: ReturnType<typeof createFederation>,
  email: string, response: Response,
) {
  if (response.headers.get("location") !== secondFactorPage) return response;
  const cookie = response.headers.getSetCookie().map((value) => value.split(";")[0]).join("; ");
  const result = await federation.verifySecondFactor(
    new Request(`${config.baseURL}${secondFactorPage}`, { method: "POST", headers: { cookie, origin: config.baseURL } }),
    { code: await currentCode(db, config, email) },
  );
  if (result.status !== "ok") throw new Error(`Second factor failed: ${result.status}`);
  const headers = new Headers({ Location: result.redirectTo });
  for (const value of result.setCookie.split(/,(?=\s*[\w.-]+=)/)) headers.append("Set-Cookie", value.trim());
  return new Response(null, { status: 302, headers });
}
