"use server";

// The panel's Server Actions. Each operation checks the session itself before it does anything.
import { parseSetCookieHeader, toCookieOptions } from "better-auth/cookies";
import { revalidatePath } from "next/cache";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import type { ActionResult } from "@/src/admin/panel";
import { authConfig } from "@/src/identity/env";
import { getRuntime } from "@/src/identity/runtime";
import { adminPanel } from "./_server";

function revalidate<T>(result: ActionResult<T>) {
  if (result.status === "ok") revalidatePath("/admin", "layout");
  return result;
}

export async function createPerson(input: unknown) {
  const result = revalidate(await (await adminPanel()).createPerson(input));
  if (result.status === "ok") redirect(`/admin/members/${result.data.id}?added=1`);
  return result;
}

export async function invitePerson(input: unknown) {
  const result = revalidate(await (await adminPanel()).invitePerson(input));
  if (result.status === "ok") redirect(`/admin/members/invitations?invited=${result.data.delivery}`);
  return result;
}

export async function resendInvitation(input: unknown) {
  return revalidate(await (await adminPanel()).resendInvitation(input));
}

export async function cancelInvitation(input: unknown) {
  return revalidate(await (await adminPanel()).cancelInvitation(input));
}

export async function sendVerification(input: unknown) {
  return revalidate(await (await adminPanel()).sendVerification(input));
}

export async function updatePerson(input: unknown) {
  return revalidate(await (await adminPanel()).updatePerson(input));
}

export async function removePerson(input: unknown) {
  const result = revalidate(await (await adminPanel()).removePerson(input));
  if (result.status === "ok") redirect("/admin/members?removed=1");
  return result;
}

export async function resetSecondFactor(input: unknown) {
  return revalidate(await (await adminPanel()).resetSecondFactor(input));
}

export async function previewChange(input: unknown) {
  return (await adminPanel()).previewChange(input);
}

export async function applyChange(input: unknown) {
  return revalidate(await (await adminPanel()).applyChange(input));
}

export async function updateResource(input: unknown) {
  return revalidate(await (await adminPanel()).updateResource(input));
}

export async function renameGroup(input: unknown) {
  return revalidate(await (await adminPanel()).renameGroup(input));
}

export async function createResource(input: unknown) {
  const result = revalidate(await (await adminPanel()).createResource(input));
  if (result.status === "ok") redirect("/admin/access?saved=resource-created");
  return result;
}

export async function removeResource(input: unknown) {
  const result = revalidate(await (await adminPanel()).removeResource(input));
  if (result.status === "ok") redirect("/admin/access?saved=resource-removed");
  return result;
}

export async function createGroup(input: unknown) {
  const result = revalidate(await (await adminPanel()).createGroup(input));
  if (result.status === "ok") redirect("/admin/access?saved=group-created");
  return result;
}

export async function removeGroup(input: unknown) {
  const result = revalidate(await (await adminPanel()).removeGroup(input));
  if (result.status === "ok") redirect("/admin/access?saved=group-removed");
  return result;
}

// Signing out is for anyone with a session, including an account that may not open the panel.
export async function signOut() {
  const { baseURL } = authConfig();
  const forwarded = new Headers(await headers());
  forwarded.set("content-type", "application/json");
  forwarded.delete("content-length");
  const response = await (await getRuntime()).federation.handle(
    new Request(`${baseURL}/oauth/sign-out`, { method: "POST", headers: forwarded, body: "{}" }),
  );
  const jar = await cookies();
  for (const [name, cookie] of parseSetCookieHeader(response.headers.get("set-cookie") ?? "")) {
    jar.set(name, cookie.value, toCookieOptions(cookie));
  }
  if (!response.ok) throw new Error("Sign-out failed.");
  redirect("/sso/sign-in?return_to=%2Fadmin");
}
