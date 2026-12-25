"use server";

import { parseSetCookieHeader, toCookieOptions } from "better-auth/cookies";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { authConfig } from "@/src/identity/env";
import { secondFactorPage } from "@/src/identity/federation";
import { getRuntime } from "@/src/identity/runtime";
import { traceSignIn } from "@/src/logging";
import { secondStep, type SecondStepState } from "../_lib/steps";

export async function verifySecondFactor(_: SecondStepState, form: FormData): Promise<SecondStepState> {
  let step: Awaited<ReturnType<typeof secondStep>> | undefined;
  try {
    await traceSignIn(async () => {
      const request = new Request(`${authConfig().baseURL}${secondFactorPage}`, { method: "POST", headers: await headers() });
      step = await secondStep((await getRuntime()).federation, request, form);
      return new Response(null, { status: step.status === "ok" ? 303 : 401 });
    });
  } catch {
    step = undefined;
  }
  if (!step) return { status: "error", message: "Não foi possível entrar agora. Tente novamente em instantes." };
  if (step.status !== "ok") return step;
  const jar = await cookies();
  for (const [name, cookie] of parseSetCookieHeader(step.setCookie)) jar.set(name, cookie.value, toCookieOptions(cookie));
  redirect(step.redirectTo);
}
