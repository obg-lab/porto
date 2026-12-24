"use server";

import { parseSetCookieHeader, toCookieOptions } from "better-auth/cookies";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { authConfig } from "@/src/identity/env";
import { getRuntime } from "@/src/identity/runtime";
import { traceSignIn } from "@/src/logging";

export async function signIn(_: { error: string }, form: FormData) {
  let response: Response | undefined;
  try {
    response = await traceSignIn(async () => {
      const { baseURL } = authConfig();
      const request = new Request(`${baseURL}/sso/sign-in`, { method: "POST", headers: await headers() });
      return (await getRuntime()).federation.signIn(request, Object.fromEntries(form));
    });
  } catch {
    return { error: "Não foi possível entrar agora. Tente novamente em instantes." };
  }
  const destination = response?.headers.get("location");
  if (!response || !destination || response.status < 300 || response.status >= 400) {
    if (response?.status === 401) return { error: "E-mail ou senha incorretos. Verifique os dados e tente novamente." };
    if (response?.status === 429) return { error: "Muitas tentativas. Aguarde um minuto antes de tentar novamente." };
    if (response && response.status >= 500) return { error: "Não foi possível entrar agora. Tente novamente em instantes." };
    return { error: form.has("return_to")
      ? "Não foi possível continuar. Recarregue a página e tente novamente."
      : "Não foi possível continuar. Volte ao aplicativo e inicie o login novamente." };
  }
  const jar = await cookies();
  for (const [name, cookie] of parseSetCookieHeader(response.headers.get("set-cookie") ?? "")) {
    jar.set(name, cookie.value, toCookieOptions(cookie));
  }
  redirect(destination);
}
