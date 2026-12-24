import assert from "node:assert/strict";
import { test } from "node:test";
import { confirmLabel, impactOf } from "../src/admin/impact";
import { communityName, navigation } from "../src/admin/navigation";
import { signInPath } from "../src/admin/session";
import { describeEvent } from "../src/admin/events";
import { grantReasons, membersHref, parseMemberFilters, unlockText } from "../src/admin/members";

test("grant reasons name the group or the manual grant", () => {
  assert.deepEqual(grantReasons([
    { type: "direct", grantId: "1" },
    { type: "member_group", grantId: "2", memberGroup: { id: "g", name: "Oficina" } },
  ]), ["Concessão manual", "Grupo Oficina"]);
});

test("a blocked resource says what would unlock it", () => {
  assert.equal(unlockText([]), "Requer uma concessão manual");
  assert.equal(unlockText(["Oficina"]), "Requer o grupo Oficina ou uma concessão manual");
  assert.equal(unlockText(["A", "B", "C"]), "Requer o grupo A, B ou C, ou uma concessão manual");
});

test("filters come from the URL and unusable values are ignored", () => {
  assert.deepEqual(parseMemberFilters({
    q: "  ana ", group: "member", memberGroupId: "g1", resourceId: "r1", cursor: "c1", extra: "x",
  }), { q: "ana", group: "member", memberGroupId: "g1", resourceId: "r1", cursor: "c1" });
  assert.deepEqual(parseMemberFilters({
    q: "   ", group: "root", memberGroupId: ["a", "b"], resourceId: "x".repeat(129), cursor: "",
  }), {});
});

test("the filters for accounts without access and for manual grants come from the URL", () => {
  assert.deepEqual(parseMemberFilters({ access: "none", directResourceId: "r1" }), { access: "none", directResourceId: "r1" });
  assert.deepEqual(parseMemberFilters({ access: "all", directResourceId: "" }), {});
  assert.equal(membersHref({ access: "none" }), "/admin/members?access=none");
});

test("list links keep the filters", () => {
  assert.equal(membersHref({}), "/admin/members");
  assert.equal(membersHref({ q: "ana lima", group: "member", cursor: "abc" }),
    "/admin/members?q=ana+lima&group=member&cursor=abc");
});

const event = (type: string, extra: Record<string, unknown> = {}) => ({
  type, outcome: "success", account: { id: "a", name: "Ana Lima" }, actor: null, client: null, target: null, ...extra,
});

test("events are described in words", () => {
  const actor = { id: "m", name: "Marina Prado" };
  assert.equal(describeEvent(event("federated_sign_in", { client: { id: "c", name: "Laboratório de Git" } })),
    "Ana Lima entrou em Laboratório de Git");
  assert.equal(describeEvent(event("porto_sign_in", { outcome: "failure" })), "Tentativa de entrar como Ana Lima falhou");
  assert.equal(describeEvent(event("access_granted", { actor, target: { type: "resource", id: "r", name: "Fórum" } })),
    "Marina Prado deu acesso manual a Fórum para Ana Lima");
  assert.equal(describeEvent(event("member_group_left", { actor, target: { type: "member_group", id: "g", name: "Oficina" } })),
    "Marina Prado removeu Ana Lima do grupo Oficina");
  assert.equal(describeEvent(event("client_sign_out", { outcome: "failure", client: { id: "c", name: "Fórum" } })),
    "Fórum não confirmou o encerramento da sessão de Ana Lima");
});

test("event descriptions cover deleted and hidden names", () => {
  assert.equal(describeEvent(event("member_group_joined", {
    account: { id: "a", name: null }, target: { type: "member_group", id: "g", name: null },
  })), "Um administrador adicionou Conta excluída ao grupo que foi excluído");
  assert.equal(describeEvent(event("federated_sign_in", { client: { id: "c", name: null } })),
    "Ana Lima entrou em um aplicativo excluído");
  assert.equal(describeEvent(event("something_new")), "Evento de segurança na conta de Ana Lima");
});

const preview = (gained: [string, string][], lost: [string, string][], totals: Partial<{ gainedTotal: number; lostTotal: number; otherAccounts: number }> = {}) => ({
  gained: gained.map(([userId, resourceId]) => ({ userId, resourceId })),
  lost: lost.map(([userId, resourceId]) => ({ userId, resourceId })),
  gainedTotal: gained.length, lostTotal: lost.length, otherAccounts: 0, ...totals,
});
const people = new Map([["a", "Ana Lima"], ["b", "Bia"]]);
const resources = new Map([["r1", "Fórum"], ["r2", "Laboratório"]]);

test("an impact counts people once and names their resources", () => {
  const impact = impactOf(preview([["a", "r1"], ["a", "r2"], ["b", "r1"]], []), people, resources);
  assert.equal(impact.gained.count, 2);
  assert.deepEqual(impact.gained.people, [
    { id: "a", name: "Ana Lima", resources: ["Fórum", "Laboratório"] },
    { id: "b", name: "Bia", resources: ["Fórum"] },
  ]);
  assert.equal(impact.lost.count, 0);
  assert.equal(impact.unlisted, 0);
});

test("a truncated impact keeps the real total", () => {
  const impact = impactOf(preview([["a", "r1"]], [], { gainedTotal: 240, otherAccounts: 1 }), people, resources);
  assert.equal(impact.gained.count, 240);
  assert.equal(impact.gained.listed, false);
  assert.equal(impact.otherAccounts, 1);
});

test("the confirm button states the action", () => {
  const of = (gained: [string, string][], lost: [string, string][]) => impactOf(preview(gained, lost), people, resources);
  assert.equal(confirmLabel("grant", of([["a", "r1"], ["b", "r1"]], [])), "Dar acesso a 2 pessoas");
  assert.equal(confirmLabel("revoke", of([], [["a", "r1"]])), "Remover acesso de Ana Lima");
  assert.equal(confirmLabel("join", of([], [])), "Adicionar ao grupo");
  assert.equal(confirmLabel("leave", of([], [])), "Remover do grupo");
  assert.equal(confirmLabel("grant", of([], [])), "Salvar concessão");
  assert.equal(confirmLabel("revoke", of([], [])), "Remover concessão");
});

test("each session state leads to the right place and returns to the same page", () => {
  const path = "/admin/members?q=ana";
  const signIn = "/sso/sign-in?return_to=%2Fadmin%2Fmembers%3Fq%3Dana";
  assert.equal(signInPath("signed_out", path), signIn);
  assert.equal(signInPath("expired", path), signIn);
  assert.equal(signInPath("mfa_required", path), signIn);
  assert.equal(signInPath("mfa_setup", path), "/sso/mfa/setup?return_to=%2Fadmin%2Fmembers%3Fq%3Dana");
  assert.equal(signInPath("forbidden", path), null);
});

test("navigation lists only the pages that exist", () => {
  assert.deepEqual(navigation().map((item) => item.href), ["/admin", "/admin/members", "/admin/access", "/admin/apps", "/admin/history"]);
});

test("the community name comes from the environment, with a neutral fallback", () => {
  assert.equal(communityName({ PORTO_COMMUNITY_NAME: "  Casa do Código Aberto " }), "Casa do Código Aberto");
  assert.equal(communityName({ PORTO_COMMUNITY_NAME: "  " }), "Sua comunidade");
});
