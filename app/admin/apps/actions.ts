"use server";

// The Aplicativos screens' Server Actions. Each operation checks the session itself before it does anything.
// Results are never logged: two of them carry a client secret.
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { ActionResult } from "@/src/admin/panel";
import { adminApps } from "./_apps";

function revalidate<T>(result: ActionResult<T>) {
  if (result.status === "ok") revalidatePath("/admin", "layout");
  return result;
}

export async function registerApp(input: unknown) {
  return revalidate(await (await adminApps()).register(input));
}

export async function editApp(input: unknown) {
  return revalidate(await (await adminApps()).edit(input));
}

export async function previewUnlink(input: unknown) {
  return (await adminApps()).previewUnlink(input);
}

export async function setAppEnabled(input: unknown) {
  return revalidate(await (await adminApps()).setEnabled(input));
}

export async function replaceAppSecret(input: unknown) {
  return revalidate(await (await adminApps()).replaceSecret(input));
}

export async function removeApp(input: unknown) {
  const result = revalidate(await (await adminApps()).remove(input));
  if (result.status === "ok") redirect("/admin/apps?removed=1");
  return result;
}
